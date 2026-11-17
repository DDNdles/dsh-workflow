import React, { useEffect, useMemo, useState } from 'react';
import { ChartLine, FileText, Gauge, SquareKanban, Table2 } from 'lucide-react';

type Translator = (key: string, params?: Record<string, unknown>) => string;
type Rpc = (endpoint: string, payload?: Record<string, unknown>, signal?: AbortSignal) => Promise<any>;

export type ArtifactPresetKind = 'chart' | 'table' | 'metrics' | 'board';

export interface ArtifactField { field: string; label?: string; unit?: string }
export interface ChartSpec { type: 'line' | 'bar' | 'scatter'; x: ArtifactField; y: ArtifactField[]; scale: 'linear' | 'log'; baseline?: ArtifactField; title?: string; description?: string }
export interface TableSpec { columns: ArtifactField[]; key?: string; title?: string; description?: string }
export interface MetricsSpec { metrics: ArtifactField[]; title?: string; description?: string }
export interface BoardSpec { key: string; status: string; columns: string[]; cardTitle?: string; detail?: ArtifactField[]; title?: string; description?: string }
export type ArtifactPresetSpec = ChartSpec | TableSpec | MetricsSpec | BoardSpec;

export interface ArtifactItem { sequence: number; siteId: string; ordinal: number; item?: unknown; fields?: Record<string, unknown> }
export interface ChartPoint { sequence: number; x: number; xLabel: string; values: (number | null)[] }
export interface ChartModel { kind: 'chart'; type: 'line' | 'bar' | 'scatter'; scale: 'linear' | 'log'; series: ArtifactField[]; points: ChartPoint[]; x: ArtifactField; baseline?: { value: number; label: string; unit?: string }; domain?: { xMin: number; xMax: number; yMin: number; yMax: number } }
export interface TableModel { kind: 'table'; columns: ArtifactField[]; rows: { id: string; sequence: number; cells: string[] }[] }
export interface MetricsModel { kind: 'metrics'; tiles: { field: string; label: string; unit?: string; value?: string; sequence?: number }[] }
export interface BoardModel { kind: 'board'; columns: { id: string; other: boolean; cards: { id: string; sequence: number; title: string; details: { label: string; value: string; unit?: string }[] }[] }[]; cardCount: number }
export type ArtifactPresetModel = ChartModel | TableModel | MetricsModel | BoardModel;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function parseField(value: unknown): ArtifactField | undefined {
  const shorthand = nonEmpty(value);
  if (shorthand) return { field: shorthand };
  if (!isRecord(value)) return undefined;
  const field = nonEmpty(value.field);
  if (!field) return undefined;
  const label = nonEmpty(value.label);
  const unit = nonEmpty(value.unit);
  return { field, ...(label ? { label } : {}), ...(unit ? { unit } : {}) };
}

function parseFieldList(value: unknown): ArtifactField[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const fields = value.map(parseField).filter((field): field is ArtifactField => field !== undefined);
  return fields.length > 0 ? fields : undefined;
}

function options(spec: Record<string, unknown>): { title?: string; description?: string } {
  const title = nonEmpty(spec.title);
  const description = nonEmpty(spec.description);
  return { ...(title ? { title } : {}), ...(description ? { description } : {}) };
}

/** Lenient wire spec -> renderable spec; undefined means "cannot render". */
export function parseArtifactSpec(kind: ArtifactPresetKind, raw: unknown): ArtifactPresetSpec | undefined {
  if (!isRecord(raw)) return undefined;
  switch (kind) {
    case 'chart': {
      const x = parseField(raw.x);
      if (!x) return undefined;
      const y = Array.isArray(raw.y) ? parseFieldList(raw.y) : parseField(raw.y);
      const series = Array.isArray(y) ? y : y ? [y] : undefined;
      if (!series) return undefined;
      const type = raw.type === 'bar' || raw.type === 'scatter' ? raw.type : 'line';
      const scale = raw.scale === 'log' ? 'log' : 'linear';
      const baseline = parseField(raw.baseline);
      return { ...options(raw), type, x, y: series, scale, ...(baseline ? { baseline } : {}) };
    }
    case 'table': {
      const columns = parseFieldList(raw.columns);
      if (!columns) return undefined;
      const key = nonEmpty(raw.key);
      return { ...options(raw), columns, ...(key ? { key } : {}) };
    }
    case 'metrics': {
      const metrics = parseFieldList(raw.metrics);
      if (!metrics) return undefined;
      return { ...options(raw), metrics };
    }
    case 'board': {
      const key = nonEmpty(raw.key);
      const status = nonEmpty(raw.status);
      if (!key || !status || !Array.isArray(raw.columns)) return undefined;
      const columns = raw.columns.map(nonEmpty).filter((column): column is string => column !== undefined);
      if (columns.length === 0) return undefined;
      const cardTitle = nonEmpty(raw.cardTitle);
      const detail = parseFieldList(raw.detail);
      return { ...options(raw), key, status, columns, ...(cardTitle ? { cardTitle } : {}), ...(detail ? { detail } : {}) };
    }
    default:
      return undefined;
  }
}

/** Dot-path read ("timing.after", "rounds.0.ms"); the protocol's field rule. */
export function readArtifactField(item: unknown, path: string): unknown {
  let current: any = item;
  for (const part of path.split('.')) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current) && /^\d+$/.test(part)) current = current[Number(part)];
    else if (isRecord(current) || typeof current === 'object') current = (current as any)[part];
    else return undefined;
  }
  return current;
}

function readEntry(entry: ArtifactItem, path: string): unknown {
  if (entry.fields !== undefined) return Object.hasOwn(entry.fields, path) ? entry.fields[path] : undefined;
  return readArtifactField(entry.item, path);
}

function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null;
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

/** Display text for a cell/card value; objects become compact JSON. */
export function formatArtifactValue(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return String(value);
  }
}

function fieldLabel(field: ArtifactField): string {
  return field.label ?? field.field;
}

export function applyArtifactItems(kind: ArtifactPresetKind, spec: ArtifactPresetSpec, items: readonly ArtifactItem[]): ArtifactPresetModel {
  if (kind === 'chart') {
    const chart = spec as ChartSpec;
    const series = chart.y;
    const raws: { sequence: number; x: unknown; values: (number | undefined)[] }[] = [];
    let baseline: ChartModel['baseline'];
    for (const entry of items) {
      const rawX = readEntry(entry, chart.x.field);
      if (!hasValue(rawX)) continue;
      const values = series.map(field => {
        const value = toNumber(readEntry(entry, field.field));
        if (value === undefined) return undefined;
        return chart.scale === 'log' && value <= 0 ? undefined : value;
      });
      raws.push({ sequence: entry.sequence, x: rawX, values });
      if (chart.baseline && !baseline) {
        const value = toNumber(readEntry(entry, chart.baseline.field));
        if (value !== undefined && !(chart.scale === 'log' && value <= 0)) {
          baseline = { value, label: fieldLabel(chart.baseline), ...(chart.baseline.unit ? { unit: chart.baseline.unit } : {}) };
        }
      }
    }
    const numericX = raws.length > 0 && raws.every(raw => toNumber(raw.x) !== undefined);
    const ordered = numericX
      ? [...raws].sort((left, right) => {
          const delta = toNumber(left.x)! - toNumber(right.x)!;
          return delta !== 0 ? delta : left.sequence - right.sequence;
        })
      : raws;
    const points: ChartPoint[] = ordered.map((raw, index) => ({
      sequence: raw.sequence,
      x: numericX ? toNumber(raw.x)! : index,
      xLabel: formatArtifactValue(raw.x),
      values: raw.values.map(value => value ?? null),
    }));
    const yValues = ordered.flatMap(raw => raw.values.filter((value): value is number => value !== undefined));
    const domain = points.length > 0 && yValues.length > 0
      ? { xMin: Math.min(...points.map(point => point.x)), xMax: Math.max(...points.map(point => point.x)), yMin: Math.min(...yValues), yMax: Math.max(...yValues) }
      : undefined;
    return { kind: 'chart', type: chart.type, scale: chart.scale, series, points, x: chart.x, ...(baseline ? { baseline } : {}), ...(domain ? { domain } : {}) };
  }
  if (kind === 'table') {
    const table = spec as TableSpec;
    const byId = new Map<string, { id: string; sequence: number; cells: string[] }>();
    for (const entry of items) {
      const keyValue = table.key ? readEntry(entry, table.key) : undefined;
      const id = hasValue(keyValue) ? formatArtifactValue(keyValue) : `${entry.siteId}@${entry.ordinal}`;
      byId.set(id, { id, sequence: entry.sequence, cells: table.columns.map(column => formatArtifactValue(readEntry(entry, column.field))) });
    }
    return { kind: 'table', columns: table.columns, rows: [...byId.values()] };
  }
  if (kind === 'metrics') {
    const metrics = spec as MetricsSpec;
    const tiles = metrics.metrics.map(field => ({ field: field.field, label: fieldLabel(field), ...(field.unit ? { unit: field.unit } : {}) })) as MetricsModel['tiles'];
    for (const entry of items) {
      tiles.forEach((tile, index) => {
        const raw = readEntry(entry, tile.field);
        if (!hasValue(raw)) return;
        tiles[index] = { ...tile, value: formatArtifactValue(raw), sequence: entry.sequence };
      });
    }
    return { kind: 'metrics', tiles };
  }
  const board = spec as BoardSpec;
  const detail = board.detail ?? [];
  const byId = new Map<string, { id: string; sequence: number; title: string; status: string; details: { label: string; value: string; unit?: string }[] }>();
  for (const entry of items) {
    const keyValue = readEntry(entry, board.key);
    if (!hasValue(keyValue)) continue;
    const id = formatArtifactValue(keyValue);
    const titleRaw = board.cardTitle ? readEntry(entry, board.cardTitle) : undefined;
    byId.set(id, {
      id,
      sequence: entry.sequence,
      title: hasValue(titleRaw) ? formatArtifactValue(titleRaw) : id,
      status: formatArtifactValue(readEntry(entry, board.status)),
      details: detail.map(field => ({ label: fieldLabel(field), value: formatArtifactValue(readEntry(entry, field.field)), ...(field.unit ? { unit: field.unit } : {}) })),
    });
  }
  const columns = board.columns.map(id => ({ id, other: false, cards: [] as any[] }));
  const listed = new Map(columns.map(column => [column.id, column]));
  const other = { id: '__other__', other: true, cards: [] as any[] };
  for (const card of byId.values()) (listed.get(card.status) ?? other).cards.push(card);
  return { kind: 'board', columns: other.cards.length > 0 ? [...columns, other] : columns, cardCount: byId.size };
}

/** Report rows already in the snapshot (`type === 'report'` and `artifactId === id`). */
export function collectReportItems(snapshot: any, artifactId: string): ArtifactItem[] {
  const items: ArtifactItem[] = [];
  for (const stored of snapshot?.events ?? []) {
    const event = stored?.event ?? stored;
    if (event?.type !== 'report' || event?.artifactId !== artifactId) continue;
    items.push({
      sequence: Number.isFinite(stored?.sequence) ? stored.sequence : items.length,
      siteId: event?.instance?.siteId ?? '',
      ordinal: event?.instance?.ordinal ?? 0,
      item: event?.item,
    });
  }
  return items;
}

/** The `reports` endpoint may return a bare array or `{ items, truncated }`; older rows may be bare items. */
export function normalizeReportItems(response: any): ArtifactItem[] {
  const rows = Array.isArray(response) ? response : Array.isArray(response?.items) ? response.items : [];
  return rows.map((row: any, index: number) => {
    if (row && typeof row === 'object' && ('item' in row || 'fields' in row)) {
      return { sequence: Number.isFinite(row.sequence) ? row.sequence : index, siteId: row.siteId ?? 'report', ordinal: row.ordinal ?? index, item: row.item, fields: row.fields };
    }
    // A bare item has no journal identity in the response; synthesize one so keyless
    // tables do not collapse every row onto the same id.
    return { sequence: index, siteId: 'report', ordinal: index, item: row };
  });
}

/** Report rows plus the host's `truncated` marker (only the fetch path can truncate). */
export function normalizeReportResponse(response: any): { items: ArtifactItem[]; truncated: boolean } {
  return { items: normalizeReportItems(response), truncated: response?.truncated === true };
}

/** Tiny markdown renderer: headings, fences, lists, quotes, paragraphs, inline code/bold. */
export function MarkdownText({ text }: { text: string }) {
  const blocks: React.ReactNode[] = [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let index = 0;
  const inline = (value: string): React.ReactNode[] => value.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).filter(Boolean).map((part, partIndex) => {
    if (part.startsWith('`') && part.endsWith('`')) return <code key={partIndex}>{part.slice(1, -1)}</code>;
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={partIndex}>{part.slice(2, -2)}</strong>;
    return <React.Fragment key={partIndex}>{part}</React.Fragment>;
  });
  while (index < lines.length) {
    const line = lines[index];
    if (line.startsWith('```')) {
      const language = line.slice(3).trim();
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].startsWith('```')) body.push(lines[index++]);
      index += 1;
      blocks.push(<pre className="dwf-pre" data-language={language || undefined} key={blocks.length}>{body.join('\n')}</pre>);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const content = inline(heading[2]);
      blocks.push(React.createElement(`h${Math.min(6, level + 2)}`, { key: blocks.length, className: 'dwf-md-heading' }, content));
      index += 1;
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items: React.ReactNode[] = [];
      while (index < lines.length && /^\s*[-*]\s+/.test(lines[index])) {
        items.push(<li key={items.length}>{inline(lines[index].replace(/^\s*[-*]\s+/, ''))}</li>);
        index += 1;
      }
      blocks.push(<ul key={blocks.length}>{items}</ul>);
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && /^\s*>\s?/.test(lines[index])) quoted.push(lines[index++].replace(/^\s*>\s?/, ''));
      blocks.push(<blockquote key={blocks.length}>{inline(quoted.join(' '))}</blockquote>);
      continue;
    }
    if (line.trim() === '') { index += 1; continue; }
    const paragraph: string[] = [];
    while (index < lines.length && lines[index].trim() !== '' && !/^(#{1,6}\s|```|\s*[-*]\s+|\s*>\s?)/.test(lines[index])) paragraph.push(lines[index++]);
    blocks.push(<p key={blocks.length}>{inline(paragraph.join(' '))}</p>);
  }
  return <div className="dwf-markdown">{blocks}</div>;
}

const CHART_COLORS = ['var(--dsw-alias-brand-primary)', 'var(--dsw-alias-state-success-primary)', 'var(--dsw-alias-state-warn-primary)', 'var(--dsw-alias-state-error-primary)'];

function ChartView({ model, t }: { model: ChartModel; t: Translator }) {
  if (!model.points.length) return <div className="dwf-message">{t('artifacts.empty')}</div>;
  const width = 480; const height = 220; const pad = { left: 42, right: 14, top: 14, bottom: 30 };
  const domain = model.domain ?? { xMin: 0, xMax: 1, yMin: 0, yMax: 1 };
  const xSpan = domain.xMax - domain.xMin || 1;
  const log = model.scale === 'log';
  const rawMin = Math.min(domain.yMin, model.baseline?.value ?? domain.yMin);
  const rawMax = Math.max(domain.yMax, model.baseline?.value ?? domain.yMax);
  // A log axis needs positive bounds; non-positive points were already dropped.
  const yMin = log ? Math.max(rawMin, Number.MIN_VALUE) : rawMin;
  const yMax = log ? Math.max(rawMax, yMin * 10) : rawMax;
  const scaleY = (value: number) => (log ? Math.log10(Math.max(value, Number.MIN_VALUE)) : value);
  const ySpan = (scaleY(yMax) - scaleY(yMin)) || 1;
  const px = (value: number) => pad.left + ((value - domain.xMin) / xSpan) * (width - pad.left - pad.right);
  const py = (value: number) => height - pad.bottom - ((scaleY(value) - scaleY(yMin)) / ySpan) * (height - pad.top - pad.bottom);
  const baselineY = model.baseline ? py(model.baseline.value) : undefined;
  const barWidth = Math.max(3, (width - pad.left - pad.right) / Math.max(1, model.points.length) / (model.series.length + 1));
  return <div className="dwf-chart" data-testid="artifact-chart" data-type={model.type} data-scale={model.scale}>
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={model.x.label}>
      <line x1={pad.left} y1={height - pad.bottom} x2={width - pad.right} y2={height - pad.bottom} stroke="var(--dsw-alias-border-l1)" />
      <line x1={pad.left} y1={pad.top} x2={pad.left} y2={height - pad.bottom} stroke="var(--dsw-alias-border-l1)" />
      {baselineY !== undefined && <g data-testid="artifact-chart-baseline">
        <line x1={pad.left} y1={baselineY} x2={width - pad.right} y2={baselineY} stroke="var(--dsw-alias-state-warn-primary)" strokeDasharray="4 4" />
        <text x={width - pad.right} y={baselineY - 4} textAnchor="end" className="dwf-chart-label">{model.baseline!.label} {model.baseline!.value}{model.baseline!.unit ?? ''}</text>
      </g>}
      {model.type === 'bar' && model.points.map((point, pointIndex) => model.series.map((field, seriesIndex) => {
        const value = point.values[seriesIndex];
        if (value === null) return null;
        const x = px(point.x) - (model.series.length * barWidth) / 2 + seriesIndex * barWidth;
        return <rect key={`${point.sequence}:${seriesIndex}`} x={x} y={py(value)} width={barWidth - 2} height={Math.max(0, height - pad.bottom - py(value))} fill={CHART_COLORS[seriesIndex % CHART_COLORS.length]} data-field={field.field} />;
      }))}
      {model.type === 'line' && model.series.map((field, seriesIndex) => {
        let started = false;
        const path = model.points.map(point => {
          const value = point.values[seriesIndex];
          if (value === null) return '';
          const segment = `${started ? 'L' : 'M'} ${px(point.x)} ${py(value)}`;
          started = true;
          return segment;
        }).filter(Boolean).join(' ');
        return <path key={field.field} d={path} fill="none" stroke={CHART_COLORS[seriesIndex % CHART_COLORS.length]} strokeWidth={2} data-field={field.field} />;
      })}
      {model.type === 'scatter' && model.points.map((point, pointIndex) => model.series.map((field, seriesIndex) => {
        const value = point.values[seriesIndex];
        if (value === null) return null;
        return <circle key={`${point.sequence}:${seriesIndex}`} cx={px(point.x)} cy={py(value)} r={3.5} fill={CHART_COLORS[seriesIndex % CHART_COLORS.length]} data-field={field.field} />;
      }))}
      <text x={pad.left} y={height - 8} className="dwf-chart-label">{model.x.label}{model.x.unit ? ` (${model.x.unit})` : ''}</text>
      <text x={width - pad.right} y={height - 8} textAnchor="end" className="dwf-chart-label">{model.points[model.points.length - 1]?.xLabel}</text>
      <text x={pad.left - 6} y={py(yMax)} textAnchor="end" className="dwf-chart-label">{yMax}</text>
      <text x={pad.left - 6} y={py(yMin)} textAnchor="end" className="dwf-chart-label">{yMin}</text>
    </svg>
    <div className="dwf-chart-legend">{model.series.map((field, index) => <span key={field.field}><i style={{ background: CHART_COLORS[index % CHART_COLORS.length] }} />{fieldLabel(field)}</span>)}</div>
  </div>;
}

function TableView({ model, t }: { model: TableModel; t: Translator }) {
  if (!model.rows.length) return <div className="dwf-message">{t('artifacts.empty')}</div>;
  return <div className="dwf-table-wrap" data-testid="artifact-table">
    <table className="dwf-table">
      <thead><tr>{model.columns.map(column => <th key={column.field} title={column.unit}>{fieldLabel(column)}</th>)}</tr></thead>
      <tbody>{model.rows.map(row => <tr key={row.id}>{row.cells.map((cell, index) => <td key={model.columns[index].field} title={cell}>{cell}</td>)}</tr>)}</tbody>
    </table>
  </div>;
}

function MetricsView({ model, t }: { model: MetricsModel; t: Translator }) {
  if (!model.tiles.length) return <div className="dwf-message">{t('artifacts.empty')}</div>;
  return <div className="dwf-metrics" data-testid="artifact-metrics">
    {model.tiles.map(tile => <div className="dwf-metric" key={tile.field} data-field={tile.field}>
      <span className="dwf-metric-label" title={tile.label}>{tile.label}</span>
      <span className="dwf-metric-value">{tile.value ?? '—'}{tile.unit && tile.value !== undefined ? <small>{tile.unit}</small> : null}</span>
    </div>)}
  </div>;
}

function BoardView({ model, t }: { model: BoardModel; t: Translator }) {
  if (model.cardCount === 0) return <div className="dwf-message">{t('artifacts.empty')}</div>;
  return <div className="dwf-board" data-testid="artifact-board">
    {model.columns.map(column => <div className="dwf-board-column" key={column.id} data-column={column.id}>
      <div className="dwf-board-head">{column.other ? t('artifacts.otherColumn') : column.id}<span>{column.cards.length}</span></div>
      {column.cards.map(card => <div className="dwf-board-card" key={card.id} data-card={card.id}>
        <strong title={card.title}>{card.title}</strong>
        {card.details.length > 0 && <dl>{card.details.map(detail => <div key={detail.label}><dt>{detail.label}</dt><dd title={detail.value}>{detail.value}{detail.unit ?? ''}</dd></div>)}</dl>}
      </div>)}
    </div>)}
  </div>;
}

function PresetBody({ kind, spec, items, t }: { kind: ArtifactPresetKind; spec: ArtifactPresetSpec; items: ArtifactItem[]; t: Translator }) {
  const model = applyArtifactItems(kind, spec, items);
  switch (model.kind) {
    case 'chart': return <ChartView model={model} t={t} />;
    case 'table': return <TableView model={model} t={t} />;
    case 'metrics': return <MetricsView model={model} t={t} />;
    case 'board': return <BoardView model={model} t={t} />;
  }
}

function decodeBase64(value: string): Uint8Array {
  const binary = typeof atob === 'function' ? atob(value) : '';
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/**
 * A markdown artifact is either declared as `kind:'markdown'` (the facade's
 * `artifact.markdown`) or stored as `text/markdown` under the generic file kind. Both
 * render inline; the old check only looked at `kind`, so a file-kind markdown body fell
 * into the plain `<pre>` branch.
 */
export function isMarkdownArtifact(kind: unknown, contentType: unknown): boolean {
  if (kind === 'markdown') return true;
  if (typeof contentType !== 'string') return false;
  return contentType.split(';', 1)[0].trim().toLowerCase() === 'text/markdown';
}

/** Text bytes the card can render inline: markdown, other text/*, and JSON. */
export function artifactTextContent(kind: unknown, contentType: unknown): boolean {
  return isMarkdownArtifact(kind, contentType)
    || (typeof contentType === 'string' && contentType.startsWith('text/'))
    || contentType === 'application/json';
}

export interface ArtifactContentViewProps {
  kind: unknown;
  contentType?: unknown;
  text?: string;
  url?: string;
  title: string;
  t: Translator;
}

/**
 * The loaded body of a content artifact. Pure (no hooks) so the markdown branch is
 * directly renderable in tests: a `file` artifact stored as `text/markdown` must render
 * inline exactly like `kind:'markdown'`.
 */
export function ArtifactContentView({ kind, contentType, text, url, title, t }: ArtifactContentViewProps) {
  const markdown = isMarkdownArtifact(kind, contentType);
  const image = typeof contentType === 'string' && contentType.startsWith('image/');
  return <>
    {markdown && text !== undefined && <div className="dwf-artifact-body" data-testid="artifact-markdown">
      <MarkdownText text={text} />
    </div>}
    {!markdown && image && url && <div className="dwf-artifact"><img src={url} alt={title} /></div>}
    {!markdown && !image && text !== undefined && <pre className="dwf-pre">{text.slice(0, 40000)}</pre>}
    {!markdown && !image && text === undefined && !url && <div className="dwf-message">{t('artifacts.unavailable')}</div>}
    {url && <a href={url} download={title}>{t('artifacts.download')}</a>}
  </>;
}

export interface ArtifactViewProps {
  artifact: any;
  node?: any;
  snapshot?: any;
  runId: string;
  rpc: Rpc;
  t: Translator;
}

/**
 * One artifact: file/markdown read bytes through `service.artifact`; the four presets
 * render `node.result.spec` fed by report rows (snapshot events first, `reports` RPC
 * as fallback). Unknown/unrenderable specs degrade to a card, never to a crash.
 */
export function ArtifactView({ artifact, node, snapshot, runId, rpc, t }: ArtifactViewProps) {
  const id = String(artifact.id ?? node?.result?.id ?? '');
  const kind: any = node?.result?.kind ?? artifact.kind ?? 'file';
  const isPreset = kind === 'chart' || kind === 'table' || kind === 'metrics' || kind === 'board';
  const versions = useMemo(() => {
    const set = new Set<number>();
    if (Number.isFinite(artifact.version)) set.add(Number(artifact.version));
    for (const candidate of snapshot?.nodes ?? []) {
      if (candidate?.result?.id === id && Number.isFinite(candidate.result.version)) set.add(Number(candidate.result.version));
    }
    return [...set].sort((left, right) => right - left);
  }, [artifact.version, id, snapshot]);
  const [version, setVersion] = useState<number>(Number(artifact.version) || versions[0] || 1);
  const [content, setContent] = useState<{ loading: boolean; error: string; record?: any; text?: string; url?: string }>({ loading: !isPreset, error: '' });
  const [reports, setReports] = useState<{ loading: boolean; error: string; items: ArtifactItem[]; truncated: boolean }>({ loading: false, error: '', items: [], truncated: false });

  useEffect(() => { setVersion(Number(artifact.version) || versions[0] || 1); }, [id, artifact.version]);
  useEffect(() => {
    if (isPreset) return;
    const controller = new AbortController();
    setContent({ loading: true, error: '' });
    void rpc('artifact', { runId, id, version }, controller.signal).then((record: any) => {
      if (controller.signal.aborted) return;
      try {
        const bytes = decodeBase64(record?.base64 ?? '');
        const text = artifactTextContent(kind, record?.contentType)
          ? new TextDecoder().decode(bytes)
          : undefined;
        const url = typeof URL?.createObjectURL === 'function'
          ? URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer], { type: record?.contentType ?? 'application/octet-stream' }))
          : undefined;
        setContent({ loading: false, error: '', record, ...(text !== undefined ? { text } : {}), ...(url ? { url } : {}) });
      } catch (cause) {
        setContent({ loading: false, error: cause instanceof Error ? cause.message : String(cause) });
      }
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setContent({ loading: false, error: cause instanceof Error ? cause.message : String(cause) });
    });
    return () => controller.abort();
  }, [rpc, runId, id, version, isPreset, kind]);

  useEffect(() => () => { if (content.url) URL.revokeObjectURL(content.url); }, [content.url]);

  const rawSpec = artifact.spec ?? node?.result?.spec;
  const spec = useMemo(() => {
    if (!isPreset) return undefined;
    let value = rawSpec;
    if (typeof value === 'string') {
      try { value = JSON.parse(value); } catch { return undefined; }
    }
    return parseArtifactSpec(kind as ArtifactPresetKind, value);
  }, [isPreset, kind, rawSpec]);

  // Report rows that are already in the snapshot render on the first frame (the same
  // rows a fresh run has); only a partial/absent set falls back to the `reports` RPC.
  const inlineItems = useMemo(() => (isPreset ? collectReportItems(snapshot, id) : []), [isPreset, snapshot, id]);
  const itemCount = artifact.itemCount ?? node?.result?.itemCount;
  const expectedItems = Number(itemCount);
  const inlineComplete = isPreset && inlineItems.length > 0 && (!Number.isFinite(expectedItems) || inlineItems.length >= expectedItems);

  useEffect(() => {
    if (!isPreset || !spec) return;
    if (inlineComplete) {
      setReports({ loading: false, error: '', items: [], truncated: false });
      return;
    }
    const controller = new AbortController();
    setReports({ loading: true, error: '', items: [], truncated: false });
    void rpc('reports', { runId, artifactId: id }, controller.signal).then((response: any) => {
      if (controller.signal.aborted) return;
      const parsed = normalizeReportResponse(response);
      setReports({ loading: false, error: '', items: parsed.items, truncated: parsed.truncated });
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setReports({ loading: false, error: cause instanceof Error ? cause.message : String(cause), items: inlineItems, truncated: false });
    });
    return () => controller.abort();
  }, [isPreset, spec, rpc, runId, id, snapshot, inlineComplete, inlineItems]);

  const reportItems = inlineComplete ? inlineItems : reports.items;
  const title = artifact.title ?? node?.result?.title ?? id;
  const primary = artifact.primary === true || node?.result?.primary === true;
  const header = <div className="dwf-artifact-head">
    <strong>{title}</strong>
    {primary && <span className="dwf-pill dwf-primary" data-testid="artifact-primary">{t('artifacts.primary')}</span>}
    <span className="dwf-pill">{t(`artifacts.kind.${kind}`)}</span>
    {itemCount !== undefined && <span className="dwf-row-meta">{t('artifacts.items', { count: itemCount })}</span>}
    {versions.length > 1 && <label className="dwf-label dwf-artifact-version">
      <span>{t('artifacts.version')}</span>
      <select className="dwf-select" aria-label={t('artifacts.version')} value={version} onChange={event => setVersion(Number(event.target.value))}>
        {versions.map(candidate => <option key={candidate} value={candidate}>v{candidate}</option>)}
      </select>
    </label>}
  </div>;

  if (isPreset) {
    if (!spec) return <section className="dwf-card dwf-artifact" data-testid="artifact-fallback">
      {header}
      <div className="dwf-message" data-kind="error">{t('artifacts.renderFailed')}</div>
    </section>;
    return <section className="dwf-card dwf-artifact" data-testid="artifact-view" data-kind={kind}>
      {header}
      {reports.loading ? <div className="dwf-message">{t('loading')}</div> : <PresetBody kind={kind as ArtifactPresetKind} spec={spec} items={reportItems} t={t} />}
      {reports.truncated && <div className="dwf-message" data-kind="warning" data-testid="artifact-report-truncated">{t('artifacts.reportTruncated')}</div>}
      {reports.error && <div className="dwf-message" data-kind="error">{reports.error}</div>}
    </section>;
  }

  return <section className="dwf-card dwf-artifact" data-testid="artifact-view" data-kind={kind}>
    {header}
    {content.loading && <div className="dwf-message">{t('loading')}</div>}
    {content.error && <div className="dwf-message" data-kind="error">{content.error}</div>}
    {!content.loading && !content.error && <ArtifactContentView
      kind={kind}
      contentType={content.record?.contentType}
      {...(content.text !== undefined ? { text: content.text } : {})}
      {...(content.url !== undefined ? { url: content.url } : {})}
      title={title}
      t={t}
    />}
  </section>;
}

export function artifactIcon(kind: string) {
  switch (kind) {
    case 'chart': return <ChartLine size={14} />;
    case 'table': return <Table2 size={14} />;
    case 'metrics': return <Gauge size={14} />;
    case 'board': return <SquareKanban size={14} />;
    default: return <FileText size={14} />;
  }
}
