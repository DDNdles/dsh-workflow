import React, { useMemo, useState } from 'react';
import { ChevronRight, PenLine, Terminal } from 'lucide-react';
import { buildWorkflowTimeline } from '../../vendor/zcode/presentation/ui/components/workflow-timeline/timeline-model.js';
import { HoleList } from './holes.js';
import {
  WorkflowAgentPill,
  WorkflowMoreRow,
  WorkflowRoll,
  partitionStationPills,
  pillDisplayName,
  type TimelinePillLike,
  type Translator,
} from './pill.js';
import { QuestionList } from './questions.js';
import { normalizeTimelineGraph, timelineRun } from './timeline.js';
import type { TimelineModel, TimelineStation } from './timeline-geometry.js';
import { WorkflowWhaleAvatar } from './whale-avatar.js';

export interface SpineAccess {
  answer?: boolean;
  fill?: boolean;
}

const MAX_CLUSTER_FACES = 3;

function actorIdOfPill(pill: TimelinePillLike): string | undefined {
  if (!pill.instance) return undefined;
  return `${pill.instance.siteId}@${pill.instance.ordinal}`;
}

function SpineLampGroup({
  cx,
  status,
  hasHole,
}: {
  cx: number;
  status?: string;
  hasHole?: boolean;
}) {
  const tone =
    status === 'done'
      ? 'is-done'
      : status === 'running'
        ? 'is-running'
        : status === 'failed'
          ? 'is-failed'
          : 'is-pending';
  return (
    <g className={`dwf-spine-lamp ${tone} ${hasHole ? 'has-hole' : ''}`.trim()}>
      <circle className="dwf-spine-lamp-cutout" cx={cx} cy="50%" r={6.2} />
      {status === 'running' ? (
        <circle className="dwf-spine-lamp-halo-svg" cx={cx} cy="50%" r={5.4} />
      ) : null}
      {status === 'done' || status === 'failed' ? (
        <circle className="dwf-spine-lamp-ring-svg" cx={cx} cy="50%" r={5.1} />
      ) : null}
      {hasHole ? (
        <circle
          className="dwf-spine-lamp-hole-svg"
          cx={cx}
          cy="50%"
          r={6}
          strokeDasharray="2.2 2"
        />
      ) : null}
      <circle
        className="dwf-spine-lamp-core-svg"
        cx={cx}
        cy="50%"
        r={status === 'pending' ? 3.25 : 3.4}
      />
    </g>
  );
}

function stationOverflowCount(station: TimelineStation): number {
  const pills: TimelinePillLike[] = station.pills ?? [];
  const agentPills = pills.filter((p) => p.laneClass === 'agent');
  const shown = Math.min(agentPills.length, MAX_CLUSTER_FACES);
  return Math.max(0, agentPills.length - shown) + Math.max(0, station.unlisted?.actors ?? 0);
}

function PhaseSummaryCluster({
  station,
  reserveOverflow = false,
}: {
  station: TimelineStation;
  reserveOverflow?: boolean;
}) {
  const pills: TimelinePillLike[] = station.pills ?? [];
  const hasWorkspace = pills.some((p) => p.laneClass === 'workspace');
  const agentPills = pills.filter((p) => p.laneClass === 'agent');

  const faces = agentPills.slice(0, MAX_CLUSTER_FACES);
  const overflow = stationOverflowCount(station);

  return (
    <span className="dwf-spine-cluster">
      <span className="dwf-spine-faces-slot">
        {hasWorkspace && faces.length === 0 ? (
          <Terminal aria-hidden="true" className="dwf-spine-ws-icon" size={13} strokeWidth={2} />
        ) : null}
        {faces.length > 0 ? (
          <span aria-hidden="true" className="dwf-spine-faces">
            {faces.map((pill) => (
              <span className="dwf-spine-face-item" key={pill.key}>
                <WorkflowWhaleAvatar
                  {...(pill.avatarIndex === undefined ? {} : { avatarIndex: pill.avatarIndex })}
                  name={pillDisplayName(pill)}
                  ring
                  showCompletionMark={pill.status === 'done'}
                  size={19}
                  {...(pill.status === undefined ? {} : { status: pill.status })}
                />
              </span>
            ))}
          </span>
        ) : null}
      </span>
      {reserveOverflow || overflow > 0 ? (
        <span className="dwf-spine-cluster-more dwf-num">
          {overflow > 0 ? `+${overflow}` : ''}
        </span>
      ) : null}
    </span>
  );
}

/** Collect all tracks that stay vertically active beside row index `idx`. */
function activeTracksAtRow(stations: readonly TimelineStation[], idx: number): Set<number> {
  const active = new Set<number>([0]);
  const ranges = new Map<number, { first: number; last: number }>();
  for (let i = 0; i < stations.length; i += 1) {
    const tr = stations[i]?.track ?? 0;
    if (tr === 0) continue;
    const prev = ranges.get(tr);
    if (!prev) ranges.set(tr, { first: i, last: i });
    else prev.last = i;
  }
  for (const [tr, range] of ranges) {
    if (idx >= range.first && idx <= range.last) active.add(tr);
  }
  return active;
}

export function WorkflowRunPhaseList({
  runId,
  graph,
  snapshot,
  selectedActorId,
  onSelectActor,
  onChanged,
  rpc,
  access,
  t,
}: {
  runId: string;
  graph?: any;
  snapshot: any;
  selectedActorId?: string;
  onSelectActor?: (actorId: string, label: string) => void;
  onChanged?: () => void | Promise<void>;
  rpc: (endpoint: string, payload?: Record<string, unknown>, signal?: AbortSignal) => Promise<any>;
  access?: SpineAccess;
  t: Translator;
}) {
  const model = useMemo<TimelineModel | null>(() => {
    if (!graph) return null;
    try {
      return buildWorkflowTimeline(normalizeTimelineGraph(graph), timelineRun(snapshot)) as TimelineModel;
    } catch {
      return null;
    }
  }, [graph, snapshot]);

  const stations: TimelineStation[] = useMemo(() => {
    if (model?.stations?.length) return model.stations;
    const phases: any[] = snapshot?.phases ?? [];
    if (phases.length === 0) return [];
    return phases.map((phase, idx) => ({
      id: phase.name ?? `phase-${idx}`,
      naming: { id: phase.name ?? `phase-${idx}`, name: phase.name },
      pills: [],
      status:
        phase.state === 'done'
          ? 'done'
          : phase.state === 'current'
            ? 'running'
            : phase.state === 'unfinished'
              ? 'failed'
              : 'pending',
      rounds: phase.rounds,
      track: 0,
    }));
  }, [model, snapshot?.phases]);

  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [rollExpanded, setRollExpanded] = useState<Record<string, boolean>>({});

  const questions: any[] = useMemo(
    () =>
      (snapshot?.questions ?? []).filter(
        (q: any) => q && q.live !== false && (q.status === undefined || q.status === 'waiting'),
      ),
    [snapshot?.questions],
  );
  const holes: any[] = useMemo(() => snapshot?.holes ?? [], [snapshot?.holes]);

  const actorModelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const actor of snapshot?.actors ?? []) {
      const id = `${actor.siteId}@${actor.ordinal}`;
      if (actor.resolvedModel) map.set(id, String(actor.resolvedModel));
    }
    return map;
  }, [snapshot?.actors]);

  const actorStatsMap = useMemo(() => {
    const map = new Map<string, { tasks: number; tools: number }>();
    const nodeToolCounts = new Map<string, number>();
    for (const node of snapshot?.nodes ?? []) {
      if (!node.actorSiteId) continue;
      const aid = `${node.actorSiteId}@${node.actorOrdinal ?? 0}`;
      const prev = map.get(aid) ?? { tasks: 0, tools: 0 };
      prev.tasks += 1;
      prev.tools += Number(node.stats?.toolCalls ?? 0);
      map.set(aid, prev);
      nodeToolCounts.set(aid, prev.tools);
    }
    for (const sub of snapshot?.subagents ?? []) {
      if (!sub.actor) continue;
      const prev = map.get(sub.actor) ?? { tasks: 0, tools: 0 };
      if (prev.tools === 0 && typeof sub.toolCalls === 'number') prev.tools = sub.toolCalls;
      map.set(sub.actor, prev);
    }
    return map;
  }, [snapshot?.nodes, snapshot?.subagents]);

  // Compute which stations claim which questions/holes; render any orphaned ones cleanly above the spine.
  const { assignedQuestions, orphanedQuestions, assignedHoles, orphanedHoles } = useMemo(() => {
    const aq = new Map<string, any[]>();
    const ah = new Map<string, any[]>();
    const claimedQ = new Set<string>();
    const claimedH = new Set<string>();

    for (const station of stations) {
      const actorSet = new Set(
        (station.pills ?? [])
          .map(actorIdOfPill)
          .filter((id): id is string => id !== undefined),
      );
      const stQuestions = questions.filter((q) => actorSet.has(q.actor ?? `${q.actorSiteId}@${q.actorOrdinal ?? 0}`));
      if (stQuestions.length > 0) {
        aq.set(station.id, stQuestions);
        stQuestions.forEach((q) => claimedQ.add(String(q.qid ?? q.id)));
      }
      if (station.hole) {
        const stHoles = holes.filter((h) => h.siteId === station.hole?.siteId && h.state === 'waiting');
        if (stHoles.length > 0) {
          ah.set(station.id, stHoles);
          stHoles.forEach((h) => claimedH.add(`${h.siteId}@${h.ordinal}`));
        }
      }
    }

    return {
      assignedQuestions: aq,
      orphanedQuestions: questions.filter((q) => !claimedQ.has(String(q.qid ?? q.id))),
      assignedHoles: ah,
      orphanedHoles: holes.filter((h) => !claimedH.has(`${h.siteId}@${h.ordinal}`)),
    };
  }, [stations, questions, holes]);

  const hasAnyOverflow = useMemo(
    () => stations.some((s) => stationOverflowCount(s) > 0),
    [stations],
  );
  const hasAnyFraction = useMemo(
    () => stations.some((s) => Boolean(s.fraction && s.fraction.observed > 0)),
    [stations],
  );

  const maxTrack = useMemo(
    () => stations.reduce((acc, s) => Math.max(acc, s.track ?? 0), 0),
    [stations],
  );
  const trackPitch = maxTrack >= 3 ? 8 : 12;
  const spineBaseX = 21;
  const trackX = (track: number) => spineBaseX + track * trackPitch;
  const contentPadLeft = Math.max(40, spineBaseX + maxTrack * trackPitch + 16);

  const answerQuestion = async (qid: string, answer: string) => {
    await rpc('answer', { qid, answer });
    await onChanged?.();
  };

  const fillHole = async (holeId: string, body: string) => {
    await rpc('fill', { runId, holeId, script: body });
    await onChanged?.();
  };

  if (stations.length === 0) {
    return (
      <>
        {orphanedQuestions.length > 0 ? (
          <div data-testid="run-questions">
            <QuestionList
              disabled={access?.answer === false}
              onAnswer={answerQuestion}
              questions={orphanedQuestions}
              t={t}
            />
          </div>
        ) : null}
        {orphanedHoles.length > 0 ? (
          <div data-testid="run-holes">
            <HoleList
              disabled={access?.fill === false}
              holes={orphanedHoles}
              onFill={fillHole}
              t={t}
            />
          </div>
        ) : null}
      </>
    );
  }

  return (
    <div className="dwf-spine-wrap" data-testid="workflow-run-phase-list">
      {orphanedQuestions.length > 0 ? (
        <div className="dwf-spine-orphan-box" data-testid="run-questions">
          <QuestionList
            disabled={access?.answer === false}
            onAnswer={answerQuestion}
            questions={orphanedQuestions}
            t={t}
          />
        </div>
      ) : null}
      {orphanedHoles.length > 0 ? (
        <div className="dwf-spine-orphan-box" data-testid="run-holes">
          <HoleList
            disabled={access?.fill === false}
            holes={orphanedHoles}
            onFill={fillHole}
            t={t}
          />
        </div>
      ) : null}

      <div className="dwf-spine-list">
        {stations.map((station, idx) => {
          const title = station.naming?.name ?? station.naming?.id ?? station.id;
          const track = station.track ?? 0;
          const stQuestions = assignedQuestions.get(station.id) ?? [];
          const stHoles = assignedHoles.get(station.id) ?? [];
          const autoOpen =
            station.status === 'running' ||
            Boolean(station.hole && station.hole.state === 'waiting') ||
            stQuestions.length > 0 ||
            stHoles.length > 0;
          const hasOverride = station.id in toggled;
          const expanded = hasOverride ? Boolean(toggled[station.id]) : autoOpen;
          const hasChildren =
            (station.pills?.length ?? 0) > 0 ||
            Boolean(station.unlisted?.actors) ||
            stQuestions.length > 0 ||
            stHoles.length > 0;

          const { visible, roster } = partitionStationPills(station.pills ?? [], station.unlisted);
          const activeTracks = activeTracksAtRow(stations, idx);
          const isFirst = idx === 0;
          const isLast = idx === stations.length - 1;
          const nextTrack = !isLast ? (stations[idx + 1]?.track ?? 0) : track;
          const hasTrackTransition = !isLast && nextTrack !== track;

          return (
            <div
              className={`dwf-spine-item ${expanded ? 'is-expanded' : ''}`.trim()}
              data-phase-status={station.status ?? 'pending'}
              key={`${station.id}-${idx}`}
            >
              <div className="dwf-spine-row">
                {/* Continuous left vertical rails + status lamp in one shared SVG coordinate space */}
                <svg
                  aria-hidden="true"
                  className="dwf-spine-rail-svg dwf-spine-lamp-svg"
                  height="100%"
                  width={contentPadLeft}
                >
                  {[...activeTracks].map((tr) => {
                    const x = trackX(tr);
                    if (tr === track) {
                      const lineClass = `dwf-spine-line ${station.status === 'done' ? 'is-done' : ''}`;
                      if (!isFirst && !isLast) {
                        return <line className={lineClass} key={tr} x1={x} x2={x} y1="0%" y2="100%" />;
                      }
                      return (
                        <g key={tr}>
                          {!isFirst ? (
                            <line className={lineClass} x1={x} x2={x} y1="0%" y2="50%" />
                          ) : null}
                          {!isLast ? (
                            <line className={lineClass} x1={x} x2={x} y1="50%" y2="100%" />
                          ) : null}
                        </g>
                      );
                    }
                    return (
                      <line
                        className="dwf-spine-line"
                        key={tr}
                        x1={x}
                        x2={x}
                        y1="0%"
                        y2="100%"
                      />
                    );
                  })}
                  <SpineLampGroup
                    cx={trackX(track)}
                    hasHole={Boolean(station.hole && station.hole.state === 'waiting')}
                    status={station.status}
                  />
                </svg>

                <button
                  aria-expanded={hasChildren ? expanded : undefined}
                  className="dwf-spine-row-btn"
                  disabled={!hasChildren}
                  onClick={() => {
                    if (!hasChildren) return;
                    setToggled((prev) => ({ ...prev, [station.id]: !expanded }));
                  }}
                  style={{ paddingLeft: contentPadLeft }}
                  type="button"
                >
                  <span className="dwf-phase-title dwf-spine-title">{title}</span>
                  {station.hole && !expanded ? (
                    <span className="dwf-spine-hole-pill">
                      <PenLine size={11} />
                      <span>{station.hole.name ?? station.hole.id}</span>
                    </span>
                  ) : null}
                  <span className="dwf-spine-meta">
                    {!expanded ? (
                      <PhaseSummaryCluster reserveOverflow={hasAnyOverflow} station={station} />
                    ) : null}
                    {hasAnyFraction ? (
                      <span className="dwf-spine-frac dwf-num">
                        {station.fraction && station.fraction.observed > 0
                          ? `${station.fraction.settled}/${station.fraction.observed}`
                          : ''}
                      </span>
                    ) : null}
                    {hasChildren ? (
                      <ChevronRight
                        aria-hidden="true"
                        className={`dwf-spine-chev ${expanded ? 'is-open' : ''}`}
                        size={14}
                      />
                    ) : (
                      <span aria-hidden="true" className="dwf-spine-chev-spacer" />
                    )}
                  </span>
                </button>
              </div>

              {expanded && hasChildren ? (
                <div className="dwf-spine-body-row">
                  <svg
                    aria-hidden="true"
                    className="dwf-spine-rail-svg"
                    height="100%"
                    width={contentPadLeft}
                  >
                    {[...activeTracks].map((tr) => {
                      if (isLast && tr === track) return null;
                      const x = trackX(tr);
                      return (
                        <line
                          className={`dwf-spine-line ${station.status === 'done' && tr === track ? 'is-done' : ''}`}
                          key={tr}
                          x1={x}
                          x2={x}
                          y1="0%"
                          y2="100%"
                        />
                      );
                    })}
                  </svg>
                  <div className="dwf-spine-body" style={{ paddingLeft: contentPadLeft }}>
                    {visible.map((pill, pIdx) => {
                      const aid = actorIdOfPill(pill);
                      const stats = aid ? actorStatsMap.get(aid) : undefined;
                      const modelName = aid ? actorModelMap.get(aid) : undefined;
                      const metaParts: string[] = [];
                      if (stats && stats.tasks > 0) metaParts.push(t('spine.tasks', { count: stats.tasks }));
                      if (stats && stats.tools > 0) metaParts.push(t('spine.tools', { count: stats.tools }));
                      if (metaParts.length === 0 && modelName) metaParts.push(modelName);
                      const label = pillDisplayName(pill);

                      return (
                        <WorkflowAgentPill
                          {...(pill.avatarIndex === undefined ? {} : { avatarIndex: pill.avatarIndex })}
                          enterDelayMs={pIdx * 20}
                          key={pill.key}
                          laneClass={pill.laneClass}
                          name={label}
                          {...(aid && onSelectActor ? { onClick: () => onSelectActor(aid, label) } : {})}
                          selected={Boolean(aid && selectedActorId === aid)}
                          size="row"
                          {...(pill.status === undefined ? {} : { status: pill.status })}
                        >
                          {metaParts.length > 0 ? metaParts.join(' · ') : undefined}
                        </WorkflowAgentPill>
                      );
                    })}

                    {roster ? (
                      <>
                        <WorkflowMoreRow
                          expanded={Boolean(rollExpanded[station.id])}
                          onClick={() =>
                            setRollExpanded((prev) => ({
                              ...prev,
                              [station.id]: !prev[station.id],
                            }))
                          }
                          roster={roster}
                          size="row"
                          t={t}
                        />
                        {rollExpanded[station.id] ? (
                          <WorkflowRoll
                            {...(onSelectActor
                              ? {
                                  onOpenPill: (pill) => {
                                    const aid = actorIdOfPill(pill);
                                    if (aid) onSelectActor(aid, pillDisplayName(pill));
                                  },
                                }
                              : {})}
                            roster={roster}
                            t={t}
                          />
                        ) : null}
                      </>
                    ) : null}

                    {stQuestions.length > 0 ? (
                      <div className="dwf-spine-inline-ask" data-testid="run-questions">
                        <QuestionList
                          disabled={access?.answer === false}
                          onAnswer={answerQuestion}
                          questions={stQuestions}
                          t={t}
                        />
                      </div>
                    ) : null}

                    {stHoles.length > 0 ? (
                      <div className="dwf-spine-inline-hole" data-testid="run-holes">
                        <HoleList
                          disabled={access?.fill === false}
                          holes={stHoles}
                          onFill={fillHole}
                          t={t}
                        />
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {/* Track transition joint when branching or merging parallel rails */}
              {hasTrackTransition ? (
                <div className="dwf-spine-joint">
                  <svg aria-hidden="true" height={12} width={contentPadLeft}>
                    <path
                      className="dwf-spine-line"
                      d={`M ${trackX(track)} 0 C ${trackX(track)} 6, ${trackX(nextTrack)} 6, ${trackX(nextTrack)} 12`}
                      fill="none"
                    />
                  </svg>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
