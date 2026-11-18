import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import type { ActorRecord, Caps, GetNodeOptions, JournalStorePort, ListActorsOptions, ListEventsOptions, ListNodesOptions, NodeKind, NodeRecord, RunEvent, RunRecord, RunSettlementRecord, RunStatus, StoredEvent } from '@zcode/dynamic-workflow';

const encode = (value: unknown) => JSON.stringify(value);
const decode = <T>(row: unknown): T | undefined => row ? JSON.parse((row as { data: string }).data) : undefined;

export class SqliteJournal implements JournalStorePort {
  readonly db: DatabaseSync;
  /** `DatabaseSync.close()` 第二次抛 ERR_INVALID_STATE；宿主可能重复 dispose，所以这里自己收口。 */
  private closed = false;
  constructor(filename: string) {
    if (filename !== ':memory:') fs.mkdirSync(path.dirname(filename), { recursive: true });
    this.db = new DatabaseSync(filename);
    this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS schema_version(version INTEGER NOT NULL);
      INSERT INTO schema_version SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM schema_version);
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, owner TEXT, cwd TEXT, time_created INTEGER, time_updated INTEGER, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS actors(id INTEGER PRIMARY KEY AUTOINCREMENT, run TEXT NOT NULL REFERENCES runs(id), site TEXT NOT NULL, ordinal INTEGER NOT NULL, name TEXT, data TEXT NOT NULL, UNIQUE(run,site,ordinal));
      CREATE TABLE IF NOT EXISTS nodes(id INTEGER PRIMARY KEY AUTOINCREMENT, run TEXT NOT NULL REFERENCES runs(id), site TEXT NOT NULL, ordinal INTEGER NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(run,site,ordinal));
      CREATE INDEX IF NOT EXISTS nodes_kind ON nodes(run,kind,id);
      CREATE TABLE IF NOT EXISTS events(run TEXT NOT NULL REFERENCES runs(id), seq INTEGER NOT NULL, type TEXT NOT NULL, time INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(run,seq));
      CREATE INDEX IF NOT EXISTS events_type ON events(run,type,seq);
      CREATE TABLE IF NOT EXISTS metadata(run TEXT PRIMARY KEY REFERENCES runs(id), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS driver_actors(run TEXT NOT NULL REFERENCES runs(id), ref TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(run,ref));
      CREATE TABLE IF NOT EXISTS questions(id TEXT PRIMARY KEY, run TEXT NOT NULL REFERENCES runs(id), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS notices(run TEXT PRIMARY KEY REFERENCES runs(id), state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS approvals(id TEXT PRIMARY KEY, owner TEXT NOT NULL, data TEXT NOT NULL);
    `);
    this.ensureRunTimestampColumns();
    const version = this.db.prepare('SELECT version FROM schema_version').get() as { version: number };
    if (version.version !== 1) throw new Error(`Unsupported journal schema ${version.version}`);
  }
  private ensureRunTimestampColumns() {
    const columns = new Set(
      (this.db.prepare('PRAGMA table_info(runs)').all() as { name: string }[]).map(column => column.name),
    );
    const addedCreated = !columns.has('time_created');
    const addedUpdated = !columns.has('time_updated');
    if (addedCreated) this.db.exec('ALTER TABLE runs ADD COLUMN time_created INTEGER');
    if (addedUpdated) this.db.exec('ALTER TABLE runs ADD COLUMN time_updated INTEGER');
    if (addedCreated || addedUpdated) {
      const fallback = Date.now();
      this.db.prepare(`
        UPDATE runs SET
          time_created = coalesce(time_created, (SELECT min(time) FROM events WHERE run = runs.id), ?),
          time_updated = coalesce(time_updated, (SELECT max(time) FROM events WHERE run = runs.id), ?)
      `).run(fallback, fallback);
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS runs_cwd_updated ON runs(cwd, time_updated DESC)');
  }
  transaction<T>(operation: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = operation(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  createRun(record: RunRecord) {
    const now = Date.now();
    this.db.prepare('INSERT INTO runs(id,owner,cwd,time_created,time_updated,data) VALUES(?,?,?,?,?,?)').run(
      record.runId, record.parentSessionId ?? null, record.cwd ?? null, now, now, encode(record),
    );
  }
  getRun(id: string) { return decode<RunRecord>(this.db.prepare('SELECT data FROM runs WHERE id=?').get(id)); }
  listRuns(owner?: string, cwd?: string) {
    return this.db.prepare(`SELECT data FROM runs WHERE (? IS NULL OR owner=?) AND (? IS NULL OR cwd=?) ORDER BY coalesce(time_updated,0) DESC, rowid DESC`).all(owner ?? null, owner ?? null, cwd ?? null, cwd ?? null).map(row => decode<RunRecord>(row)!);
  }
  /** Authoritative run creation/update timestamps stored on `runs` (epoch ms). */
  runTimes(runId: string): { createdAt: number; updatedAt: number } | undefined {
    const row = this.db.prepare('SELECT time_created, time_updated FROM runs WHERE id=?').get(runId) as { time_created: number | null; time_updated: number | null } | undefined;
    if (!row) return undefined;
    const createdAt = row.time_created ?? this.firstEventTime(runId) ?? 0;
    const updatedAt = row.time_updated ?? this.lastEventTime(runId) ?? createdAt;
    return { createdAt, updatedAt };
  }
  /**
   * 非终态的 run（`pending` / `running`）。收敛只在 owner 自己的会话上执行，owner 缺席时
   * 是全表扫描——调用方必须显式选择要不要那种语义。
   */
  listNonTerminalRuns(owner?: string) {
    return this.db.prepare(`SELECT data FROM runs WHERE (? IS NULL OR owner=?) AND json_extract(data,'$.status') IN ('pending','running') ORDER BY rowid DESC`).all(owner ?? null, owner ?? null).map(row => decode<RunRecord>(row)!);
  }
  /** 第一条/最后一条事件的落库时刻；没有事件时 `undefined`（不是 0——0 会被读成「很久以前」）。 */
  firstEventTime(run: string): number | undefined {
    const row = this.db.prepare('SELECT min(time) AS value FROM events WHERE run=?').get(run) as { value: number | null };
    return row.value ?? undefined;
  }
  lastEventTime(run: string): number | undefined {
    const row = this.db.prepare('SELECT max(time) AS value FROM events WHERE run=?').get(run) as { value: number | null };
    return row.value ?? undefined;
  }
  /** 喂给某个预置产物的 report 条目（`kind='report' AND artifact_id=?`），按落库序。 */
  listArtifactReports(run: string, artifactId: string, options: { limit?: number } = {}): unknown[] {
    const limit = Math.max(0, options.limit ?? 2147483647);
    return this.db.prepare(`SELECT data FROM nodes WHERE run=? AND kind='report' AND json_extract(data,'$.artifactId')=? ORDER BY id LIMIT ?`).all(run, artifactId, limit).map(row => decode<NodeRecord>(row)?.result);
  }
  /** 按 qid 取一条问题记录；跨 run 的唯一键。 */
  getQuestion<T = unknown>(id: string): T | undefined {
    const row = this.db.prepare('SELECT data FROM questions WHERE id=?').get(id);
    return row ? decode<T>(row) : undefined;
  }
  private update(id: string, mutate: (record: RunRecord) => void) {
    this.transaction(() => {
      const record = this.getRun(id);
      if (!record) throw new Error(`Unknown run ${id}`);
      mutate(record);
      this.db.prepare('UPDATE runs SET time_updated=?, data=? WHERE id=?').run(Date.now(), encode(record), id);
    });
  }
  updateRunStatus(id: string, status: RunStatus, settlement?: RunSettlementRecord) {
    this.update(id, record => {
      record.status = status;
      delete record.failure; delete record.stopReason; delete record.supersededBy;
      if (status === 'pending' || status === 'running') { delete record.result; return; }
      if (settlement?.failure !== undefined) record.failure = settlement.failure;
      if (settlement?.stopReason !== undefined) record.stopReason = settlement.stopReason;
      if (settlement?.supersededBy !== undefined) record.supersededBy = settlement.supersededBy;
      if (settlement?.result !== undefined) record.result = settlement.result;
    });
  }
  updateRunUsage(id: string, spentTokens: number) { this.update(id, record => { record.spentTokens = spentTokens; }); }
  updateRunCaps(id: string, caps: Caps) { this.update(id, record => { record.caps = caps; }); }
  updateRunScript(id: string, scriptText: string, scriptHash: string) { this.update(id, record => { record.scriptText = scriptText; record.scriptHash = scriptHash; }); }
  putActor(record: ActorRecord) {
    this.db.prepare('INSERT INTO actors(run,site,ordinal,name,data) VALUES(?,?,?,?,?) ON CONFLICT(run,site,ordinal) DO UPDATE SET name=excluded.name,data=excluded.data').run(record.runId, record.siteId, record.ordinal, record.name ?? null, encode(record));
  }
  getActor(run: string, site: string, ordinal: number) { return decode<ActorRecord>(this.db.prepare('SELECT data FROM actors WHERE run=? AND site=? AND ordinal=?').get(run, site, ordinal)); }
  listActors(run: string, options: ListActorsOptions) {
    const query = options.withPersona ? 'data' : "json_remove(data,'$.persona') AS data";
    return this.db.prepare(`SELECT ${query} FROM actors WHERE run=? AND (? IS NULL OR name=?) ORDER BY id`).all(run, options.name ?? null, options.name ?? null).map(row => decode<ActorRecord>(row)!);
  }
  putNode(record: NodeRecord) { this.db.prepare('INSERT INTO nodes(run,site,ordinal,kind,data) VALUES(?,?,?,?,?) ON CONFLICT(run,site,ordinal) DO UPDATE SET kind=excluded.kind,data=excluded.data').run(record.runId, record.siteId, record.ordinal, record.kind, encode(record)); }
  getNode(run: string, site: string, ordinal: number, options?: GetNodeOptions) {
    return decode<NodeRecord>(this.db.prepare(`SELECT ${options?.withResult === false ? "json_remove(data,'$.result') AS data" : 'data'} FROM nodes WHERE run=? AND site=? AND ordinal=?`).get(run, site, ordinal));
  }
  listNodes(run: string, options: ListNodesOptions) {
    const kinds = options.kinds === 'all' ? null : encode(options.kinds);
    const fields = options.withResult ? 'data' : "json_remove(data,'$.result') AS data";
    const rows = this.db.prepare(`SELECT ${fields} FROM nodes WHERE run=? AND (? IS NULL OR kind IN (SELECT value FROM json_each(?))) ORDER BY id LIMIT ?`).iterate(run, kinds, kinds, Math.max(0, options.limit ?? 2147483647));
    const result: NodeRecord[] = []; let bytes = 0;
    for (const row of rows) {
      const node = decode<NodeRecord>(row)!;
      const size = node.result === undefined ? 0 : Buffer.byteLength(encode(node.result));
      if (options.withResult && options.maxResultBytes !== undefined && result.length && bytes + size > options.maxResultBytes) break;
      bytes += size; result.push(node);
    }
    return result;
  }
  countNodes(run: string, kind: NodeKind) { return (this.db.prepare('SELECT count(*) AS n FROM nodes WHERE run=? AND kind=?').get(run, kind) as { n: number }).n; }
  sumResultBytes(run: string, kind: NodeKind) {
    return (this.db.prepare("SELECT coalesce(sum(CASE WHEN json_type(data,'$.result') IS NULL THEN 0 ELSE length(CAST(data -> '$.result' AS BLOB)) END),0) AS n FROM nodes WHERE run=? AND kind=?").get(run, kind) as { n: number }).n;
  }
  appendEvent(run: string, event: RunEvent): StoredEvent {
    return this.transaction(() => {
      if (!this.getRun(run)) throw new Error(`Unknown run ${run}`);
      const sequence = (this.db.prepare('SELECT coalesce(max(seq),-1)+1 AS n FROM events WHERE run=?').get(run) as { n: number }).n;
      const timeCreated = Date.now();
      this.db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(run, sequence, event.type, timeCreated, encode(event));
      this.db.prepare('UPDATE runs SET time_updated=CASE WHEN time_updated IS NULL OR time_updated<? THEN ? ELSE time_updated END WHERE id=?').run(timeCreated, timeCreated, run);
      return { sequence, timeCreated, event: structuredClone(event) };
    });
  }
  listEvents(run: string, options: ListEventsOptions): StoredEvent[] {
    const types = options.types === 'all' ? null : encode(options.types);
    const reportLimit = options.reportItems === 'all' ? 2147483647 : options.reportItems.limit;
    return this.db.prepare(`WITH ranked AS (SELECT *,sum(CASE WHEN type='report' THEN 1 ELSE 0 END) OVER (ORDER BY seq) AS report_rank FROM events WHERE run=?) SELECT seq,time,CASE WHEN type='report' AND report_rank>? THEN json_remove(data,'$.item') ELSE data END AS data FROM ranked WHERE seq>? AND (? IS NULL OR type IN (SELECT value FROM json_each(?))) ORDER BY seq LIMIT ?`).all(run, reportLimit, options.afterSequence ?? -1, types, types, Math.max(0, options.limit ?? 2147483647)).map(row => { const r = row as { seq: number; time: number; data: string }; return { sequence: r.seq, timeCreated: r.time, event: JSON.parse(r.data) }; });
  }
  setMetadata(run: string, value: unknown) { this.db.prepare('INSERT INTO metadata VALUES(?,?) ON CONFLICT(run) DO UPDATE SET data=excluded.data').run(run, encode(value)); }
  metadata<T>(run: string) { return decode<T>(this.db.prepare('SELECT data FROM metadata WHERE run=?').get(run)); }
  setActorState(run: string, ref: string, value: unknown) { this.db.prepare('INSERT INTO driver_actors VALUES(?,?,?) ON CONFLICT(run,ref) DO UPDATE SET data=excluded.data').run(run, ref, encode(value)); }
  actorState<T>(run: string, ref: string) { return decode<T>(this.db.prepare('SELECT data FROM driver_actors WHERE run=? AND ref=?').get(run, ref)); }
  putQuestion(id: string, run: string, data: unknown) { this.db.prepare('INSERT INTO questions VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(id, run, encode(data)); }
  questions<T>(run: string) { return this.db.prepare('SELECT data FROM questions WHERE run=? ORDER BY rowid').all(run).map(row => decode<T>(row)!); }
  markNotice(run: string, state: string) { this.db.prepare('INSERT INTO notices VALUES(?,?) ON CONFLICT(run) DO UPDATE SET state=excluded.state').run(run, state); }
  notice(run: string) { return (this.db.prepare('SELECT state FROM notices WHERE run=?').get(run) as { state: string } | undefined)?.state; }
  close() { if (this.closed) return; this.closed = true; this.db.close(); }
}
