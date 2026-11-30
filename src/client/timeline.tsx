import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { PenLine } from 'lucide-react';
import { buildWorkflowTimeline } from '../../vendor/zcode/presentation/ui/components/workflow-timeline/timeline-model.js';
import { narrowTimelineToFill } from '../../vendor/zcode/presentation/ui/components/workflow-timeline/timeline-holes.js';
import {
  WorkflowAgentPill,
  WorkflowMoreRow,
  WorkflowRoll,
  partitionStationPills,
  pillDisplayName,
  type TimelinePillLike,
  type Translator,
} from './pill.js';
import {
  ARC_LANE,
  HEAD_ROW,
  LAMP_RADIUS,
  MARK_X,
  PILL_GAP,
  RAIL_ROW,
  STATION_GAP,
  STATION_PITCH,
  STATION_WIDTH,
  arcPath,
  arcsHeightOf,
  canvasWidthOf,
  computeLedges,
  fillsHeightOf,
  markX,
  railPath,
  stationX,
  trackCountOf,
  trackY,
  type LedgeSummary,
  type TimelineModel,
  type TimelineStation,
} from './timeline-geometry.js';

export { STATION_WIDTH, STATION_GAP, STATION_PITCH };
export const TRACK_ROW_HEIGHT = 116;
export const STATION_MIN_HEIGHT = 104;

export interface TimelineHoleLabel {
  name?: string;
  type?: string;
}

export interface WorkflowTimelineProps {
  graph: any;
  snapshot?: any;
  t: Translator;
  holeLabels?: Map<string, TimelineHoleLabel>;
  focusHoleId?: string;
  onSelectStation?: (station: any) => void;
  onOpenPill?: (pill: TimelinePillLike, station: TimelineStation) => void;
  onOpenMore?: (station: TimelineStation) => void;
  onOpenFill?: (fill: any) => void;
  selectedPillKey?: string;
  className?: string;
}

export function statusLabel(status: string, t: Translator): string {
  const normalized =
    status === 'failed' || status === 'error'
      ? 'errored'
      : status === 'done'
        ? 'completed'
        : status;
  const key = `status.${normalized}`;
  const label = t(key);
  return label === key ? status : label;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

export function formatWaited(since: unknown, now: number): string | undefined {
  if (typeof since !== 'number' || !Number.isFinite(since) || since <= 0) return undefined;
  const waited = formatDuration(Math.max(0, now - since));
  return waited || undefined;
}

export function normalizeTimelineGraph(graph: any) {
  if (!graph || typeof graph !== 'object') return graph;
  return {
    ...graph,
    phases: Array.isArray(graph.phases) ? graph.phases : [],
    participants: Array.isArray(graph.participants) ? graph.participants : [],
    steps: Array.isArray(graph.steps) ? graph.steps : [],
    lanes: Array.isArray(graph.lanes) ? graph.lanes : [],
    holes: Array.isArray(graph.holes) ? graph.holes : [],
    handoffs: Array.isArray(graph.handoffs) ? graph.handoffs : [],
    phaseEdges: Array.isArray(graph.phaseEdges) ? graph.phaseEdges : [],
  };
}

export function timelineRun(snapshot: any) {
  const questions = (snapshot?.questions ?? [])
    .filter((question: any) => question && question.live !== false)
    .filter((question: any) => question.status === undefined || question.status === 'waiting')
    .map((question: any) => ({
      qid: question.qid ?? question.id,
      actorSiteId: question.actorSiteId,
      actorOrdinal: question.actorOrdinal,
      askedAt: question.askedAt,
      question: question.question,
      context: question.context,
    }));
  return {
    nodes: snapshot?.nodes ?? [],
    actors: snapshot?.actors ?? [],
    events: snapshot?.events ?? [],
    pendingQuestions: questions,
    holes: snapshot?.holes ?? [],
  };
}

export function WorkflowStatusDot({
  tone,
  size = 14,
  className = '',
}: {
  tone: string;
  size?: number;
  className?: string;
}) {
  const showRing = tone === 'is-done' || tone === 'is-failed';
  const showHalo = tone === 'is-running';
  return (
    <span aria-hidden="true" className={`dwf-status-dot ${tone} ${className}`.trim()}>
      <svg
        className="dwf-status-dot-svg"
        height={size}
        viewBox="0 0 16 16"
        width={size}
      >
        {showHalo ? <circle className="dwf-tl-lamp-halo-svg" cx={8} cy={8} r={5.4} /> : null}
        {showRing ? <circle className="dwf-tl-lamp-ring-svg" cx={8} cy={8} r={5.1} /> : null}
        <circle
          className="dwf-tl-lamp-core-svg"
          cx={8}
          cy={8}
          r={tone === 'is-pending' ? 3.25 : 3.4}
        />
      </svg>
    </span>
  );
}

function TimelineLedge({
  ledge,
  onSelect,
  t,
}: {
  ledge: LedgeSummary;
  onSelect: (index: number) => void;
  t: Translator;
}) {
  return (
    <button
      aria-label={t('timeline.ledgeLabel', { count: ledge.overflowCount })}
      className={`dwf-tl-ledge dwf-tl-ledge-${ledge.side}`}
      data-testid={`workflow-timeline-ledge-${ledge.side}`}
      onClick={() => onSelect(ledge.targetIndex)}
      type="button"
    >
      <span aria-hidden="true" className="dwf-tl-ledge-dots">
        {ledge.dots.map((dotStatus, idx) => (
          <WorkflowStatusDot className="dwf-tl-ledge-dot" key={idx} size={10} tone={`is-${dotStatus}`} />
        ))}
      </span>
      <span className="dwf-tl-ledge-count dwf-num">+{ledge.overflowCount}</span>
    </button>
  );
}

function StationLamp({
  status,
  hole,
  waitingText,
}: {
  status?: string;
  hole?: TimelineStation['hole'];
  waitingText?: string;
}) {
  const tone =
    status === 'done'
      ? 'is-done'
      : status === 'running'
        ? 'is-running'
        : status === 'failed'
          ? 'is-failed'
          : 'is-pending';
  const hasWaitingHole = Boolean(hole && (hole.state === 'waiting' || hole.since !== undefined));
  return (
    <span
      className={`dwf-tl-lamp ${tone} ${hasWaitingHole ? 'has-hole' : ''}`.trim()}
      title={waitingText}
    >
      <svg
        aria-hidden="true"
        className="dwf-tl-lamp-svg"
        height={16}
        viewBox="0 0 16 16"
        width={16}
      >
        {status === 'running' ? (
          <circle className="dwf-tl-lamp-halo-svg" cx={8} cy={8} r={5.4} />
        ) : null}
        {status === 'done' || status === 'failed' ? (
          <circle className="dwf-tl-lamp-ring-svg" cx={8} cy={8} r={5.1} />
        ) : null}
        {hasWaitingHole ? (
          <circle
            className="dwf-tl-lamp-hole-svg"
            cx={8}
            cy={8}
            r={6}
            strokeDasharray="2.2 2"
          />
        ) : null}
        <circle
          className="dwf-tl-lamp-core-svg"
          cx={8}
          cy={8}
          r={status === 'pending' ? 3.25 : 3.4}
        />
      </svg>
    </span>
  );
}

export function WorkflowTimeline({
  graph,
  snapshot,
  t,
  holeLabels,
  focusHoleId,
  onSelectStation,
  onOpenPill,
  onOpenMore,
  onOpenFill,
  selectedPillKey,
  className = '',
}: WorkflowTimelineProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [scrollWidth, setScrollWidth] = useState(0);
  const [expandedRollId, setExpandedRollId] = useState<string | null>(null);

  const model = useMemo(() => {
    if (!graph) return null;
    try {
      const built = buildWorkflowTimeline(normalizeTimelineGraph(graph), timelineRun(snapshot), holeLabels);
      return (focusHoleId ? narrowTimelineToFill(built, focusHoleId) : built) as TimelineModel;
    } catch {
      return null;
    }
  }, [graph, snapshot, holeLabels, focusHoleId]);

  const now = useMemo(() => Date.now(), [snapshot?.generatedAt, model]);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || typeof window === 'undefined') return;
    const sync = () => {
      setViewportWidth(el.clientWidth);
      setScrollLeft(el.scrollLeft);
      setScrollWidth(el.scrollWidth);
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => observer.disconnect();
  }, [model]);

  if (!model || !model.stations || model.stations.length === 0) {
    return <div className="dwf-empty-subtle">{t('timeline.empty')}</div>;
  }

  const stations = model.stations;
  const trackCount = trackCountOf(model);
  const fillsH = fillsHeightOf(model);
  const arcsH = arcsHeightOf(model);
  const railsBlockH = trackCount * RAIL_ROW;
  const headBaseY = fillsH + arcsH;
  const pillsTop = headBaseY + railsBlockH + PILL_GAP;
  const canvasW = canvasWidthOf(model);
  const yOf = (track: number) => trackY(arcsH, fillsH, track);

  const ledges = computeLedges(stations, scrollLeft, viewportWidth);
  const hasOverflow = scrollWidth > viewportWidth + 4 && viewportWidth > 0;
  const thumbWidthPct = hasOverflow ? Math.max(12, Math.min(100, (viewportWidth / scrollWidth) * 100)) : 100;
  const maxScroll = Math.max(1, scrollWidth - viewportWidth);
  const thumbLeftPct = hasOverflow ? (scrollLeft / maxScroll) * (100 - thumbWidthPct) : 0;

  const jumpToStation = (idx: number) => {
    const el = scrollerRef.current;
    if (!el) return;
    const target = Math.max(0, stationX(idx) - Math.max(24, (el.clientWidth - STATION_WIDTH) / 2));
    if (typeof el.scrollTo === 'function') {
      el.scrollTo({ left: target, behavior: 'smooth' });
    } else {
      el.scrollLeft = target;
    }
  };

  const maskGradient =
    ledges.left && ledges.right
      ? 'linear-gradient(to right, transparent, #000 32px, #000 calc(100% - 48px), transparent)'
      : ledges.right
        ? 'linear-gradient(to right, #000 0, #000 calc(100% - 48px), transparent)'
        : ledges.left
          ? 'linear-gradient(to right, transparent, #000 32px, #000 100%)'
          : undefined;

  return (
    <div
      className={`dwf-tl-wrap ${className}`.trim()}
      data-testid="workflow-timeline"
    >
      <div
        className="dwf-tl-viewport"
        style={maskGradient ? { WebkitMaskImage: maskGradient, maskImage: maskGradient } : undefined}
      >
        <div
          className="dwf-tl-scroller"
          onScroll={(e) => {
            setScrollLeft(e.currentTarget.scrollLeft);
            setScrollWidth(e.currentTarget.scrollWidth);
          }}
          onWheel={(e) => {
            const el = e.currentTarget;
            if (el.scrollWidth <= el.clientWidth + 2) return;
            if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
            const nextLeft = Math.max(0, Math.min(el.scrollWidth - el.clientWidth, el.scrollLeft + e.deltaY));
            if (nextLeft !== el.scrollLeft) {
              el.scrollLeft = nextLeft;
              setScrollLeft(nextLeft);
              e.preventDefault();
            }
          }}
          ref={scrollerRef}
        >
          <div className="dwf-tl-canvas" style={{ width: canvasW }}>
            {/* Top fills + arcs + rails SVG canvas */}
            <svg
              aria-hidden="true"
              className="dwf-tl-svg"
              height={headBaseY + railsBlockH + 8}
              width={canvasW}
            >
              <defs>
                <marker
                  id={`${uid}-arrow`}
                  markerHeight="6"
                  markerWidth="6"
                  orient="auto"
                  refX="4.5"
                  refY="3"
                >
                  <path d="M 0 0.7 L 5 3 L 0 5.3 z" fill="currentColor" />
                </marker>
                <linearGradient id={`${uid}-march`} x1="0%" x2="100%" y1="0%" y2="0%">
                  <stop offset="0%" stopColor="var(--dwf-warning, #f59e0b)" stopOpacity="0.2" />
                  <stop offset="100%" stopColor="var(--dwf-warning, #f59e0b)" stopOpacity="0.95" />
                </linearGradient>
              </defs>

              {/* Dashed vertical leaders for stations on secondary parallel tracks */}
              {stations.map((station, idx) => {
                const track = station.track ?? 0;
                if (track >= trackCount - 1) return null;
                const mx = markX(idx);
                const sy = yOf(track) + LAMP_RADIUS + 3;
                const ey = headBaseY + railsBlockH + PILL_GAP;
                return (
                  <line
                    className="dwf-tl-leader"
                    key={`leader-${station.id}-${idx}`}
                    strokeDasharray="2 3"
                    x1={mx}
                    x2={mx}
                    y1={sy}
                    y2={ey}
                  />
                );
              })}

              {/* Connecting rails between stations */}
              {(model.rails ?? []).map((rail, idx) => {
                const fromStation = stations[rail.from];
                const toStation = stations[rail.to];
                if (!fromStation || !toStation) return null;
                const fromTrack = rail.fromTrack ?? fromStation.track ?? 0;
                const toTrack = rail.toTrack ?? toStation.track ?? 0;
                const d = railPath(rail.from, rail.to, fromTrack, toTrack, yOf);
                const cls =
                  rail.ink === 'march'
                    ? 'dwf-tl-rail is-march'
                    : rail.ink === 'strong'
                      ? 'dwf-tl-rail is-strong'
                      : 'dwf-tl-rail is-faint';
                return (
                  <path
                    className={cls}
                    d={d}
                    key={`rail-${idx}`}
                    stroke={rail.ink === 'march' ? `url(#${uid}-march)` : undefined}
                    strokeDasharray={rail.dashed ? '4 4' : undefined}
                  />
                );
              })}

              {/* Tail stub after final station if graph has loop/open end */}
              {model.tailStub ? (
                <line
                  className="dwf-tl-rail is-faint"
                  strokeDasharray={model.tailStub === 'open' ? '3 3' : undefined}
                  x1={markX(stations.length - 1) + LAMP_RADIUS + 4}
                  x2={canvasW - 10}
                  y1={yOf(stations[stations.length - 1]?.track ?? 0)}
                  y2={yOf(stations[stations.length - 1]?.track ?? 0)}
                />
              ) : null}

              {/* Overhead arcs (loop back / forward jumps) */}
              {(model.arcs ?? []).map((arc, idx) => {
                const fromStation = stations[arc.from];
                const toStation = stations[arc.to];
                if (!fromStation || !toStation) return null;
                const lane = arc.lane ?? 0;
                const baseY = yOf(fromStation.track ?? 0) - 4;
                const { d } = arcPath(arc.from, arc.to, baseY, lane);
                const tone =
                  arc.ink === 'march'
                    ? 'dwf-tl-arc is-march'
                    : arc.ink === 'strong'
                      ? 'dwf-tl-arc is-strong'
                      : 'dwf-tl-arc is-faint';
                return (
                  <path
                    className={tone}
                    d={d}
                    key={`arc-${idx}`}
                    markerEnd={`url(#${uid}-arrow)`}
                    strokeDasharray={arc.air ? '3 3' : undefined}
                  />
                );
              })}

              {/* Fill span bars */}
              {(model.fills ?? []).map((fill, idx) => {
                const x1 = markX(fill.from);
                const x2 = markX(fill.to);
                return (
                  <line
                    className="dwf-tl-fill-line"
                    key={`fill-line-${fill.holeId}-${idx}`}
                    strokeDasharray="3 3"
                    x1={x1}
                    x2={Math.max(x1 + 24, x2)}
                    y1={HEAD_ROW - 4}
                    y2={HEAD_ROW - 4}
                  />
                );
              })}
            </svg>

            {/* Fill captions */}
            {(model.fills ?? []).map((fill, idx) => {
              const left = stationX(fill.from) + 12;
              return (
                <button
                  className="dwf-tl-fill-tag"
                  key={`fill-tag-${fill.holeId}-${idx}`}
                  onClick={onOpenFill ? () => onOpenFill(fill) : undefined}
                  style={{ left, top: 2 }}
                  type="button"
                >
                  <PenLine size={11} />
                  <span>{fill.name ?? fill.holeId}</span>
                </button>
              );
            })}

            {/* Station heads along rails */}
            {stations.map((station, idx) => {
              const track = station.track ?? 0;
              const name = station.naming?.name ?? station.naming?.id ?? station.id;
              const top = fillsH + arcsH + track * RAIL_ROW;
              const left = stationX(idx);
              const waited = station.hole?.since !== undefined ? formatWaited(station.hole.since, now) : undefined;
              const fraction = station.fraction;
              const titleText = [
                name,
                station.status ? statusLabel(station.status, t) : undefined,
                waited ? t('timeline.waitingFor', { duration: waited }) : undefined,
              ]
                .filter(Boolean)
                .join(' · ');

              const headInner = (
                <span className="dwf-tl-head-chip">
                  <StationLamp hole={station.hole} status={station.status} waitingText={titleText} />
                  <span className="dwf-tl-head-name">{name}</span>
                  {fraction && fraction.observed > 0 ? (
                    <span className="dwf-tl-head-frac dwf-num">
                      {fraction.settled}/{fraction.observed}
                    </span>
                  ) : null}
                </span>
              );

              return (
                <div
                  className={`dwf-tl-head ${station.ghost ? 'is-ghost' : ''}`.trim()}
                  data-status={station.status ?? 'pending'}
                  data-testid="workflow-timeline-station"
                  key={`head-${station.id}-${idx}`}
                  style={{ left, top, width: STATION_WIDTH, height: RAIL_ROW }}
                  title={titleText}
                >
                  {onSelectStation ? (
                    <button
                      className="dwf-tl-head-btn"
                      onClick={() => onSelectStation(station)}
                      type="button"
                    >
                      {headInner}
                    </button>
                  ) : (
                    <div className="dwf-tl-head-btn">{headInner}</div>
                  )}
                </div>
              );
            })}

            {/* Station vertical pill columns */}
            <div className="dwf-tl-columns" style={{ paddingTop: pillsTop }}>
              {stations.map((station, idx) => {
                const name = station.naming?.name ?? station.naming?.id ?? station.id;
                const { visible, roster } = partitionStationPills(station.pills ?? [], station.unlisted);
                const waited = station.hole?.since !== undefined ? formatWaited(station.hole.since, now) : undefined;
                const isRollOpen = expandedRollId === station.id;
                const isClickable = Boolean(onSelectStation);

                return (
                  <div
                    className="dwf-tl-col"
                    data-station-id={station.id}
                    key={`col-${station.id}-${idx}`}
                    style={{ width: STATION_WIDTH, flex: `0 0 ${STATION_WIDTH}px` }}
                  >
                    {station.hole ? (
                      <div className="dwf-tl-hole-badge" title={station.hole.name ?? station.hole.id}>
                        <PenLine size={11} />
                        <span className="dwf-tl-hole-label">{station.hole.name ?? station.hole.id}</span>
                        {waited ? <span className="dwf-tl-hole-wait dwf-num">{waited}</span> : null}
                      </div>
                    ) : null}

                    {visible.map((pill, pIdx) => (
                      <WorkflowAgentPill
                        {...(pill.avatarIndex === undefined ? {} : { avatarIndex: pill.avatarIndex })}
                        enterDelayMs={pIdx * 28}
                        key={pill.key}
                        laneClass={pill.laneClass}
                        name={pillDisplayName(pill)}
                        {...(onOpenPill && pill.instance
                          ? { onClick: () => onOpenPill(pill, station) }
                          : isClickable
                            ? { onClick: () => onSelectStation?.(station) }
                            : {})}
                        selected={selectedPillKey === pill.key}
                        size="md"
                        title={`${name} · ${pillDisplayName(pill)}`}
                        {...(pill.status === undefined ? {} : { status: pill.status })}
                      />
                    ))}

                    {roster ? (
                      <>
                        <WorkflowMoreRow
                          expanded={isRollOpen}
                          onClick={
                            onOpenMore
                              ? () => onOpenMore(station)
                              : () => setExpandedRollId((cur) => (cur === station.id ? null : station.id))
                          }
                          roster={roster}
                          size="md"
                          t={t}
                        />
                        {isRollOpen && !onOpenMore ? (
                          <div className="dwf-tl-col-roll">
                            <WorkflowRoll
                              {...(onOpenPill ? { onOpenPill: (pill) => onOpenPill(pill, station) } : {})}
                              roster={roster}
                              {...(selectedPillKey === undefined ? {} : { selectedKey: selectedPillKey })}
                              t={t}
                            />
                          </div>
                        ) : null}
                      </>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {ledges.left ? <TimelineLedge ledge={ledges.left} onSelect={jumpToStation} t={t} /> : null}
        {ledges.right ? <TimelineLedge ledge={ledges.right} onSelect={jumpToStation} t={t} /> : null}
      </div>

      {hasOverflow ? (
        <div aria-hidden="true" className="dwf-tl-scrollbar">
          <div
            className="dwf-tl-scrollbar-thumb"
            style={{ width: `${thumbWidthPct}%`, left: `${thumbLeftPct}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}
