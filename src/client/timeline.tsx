import React, { useEffect, useMemo, useRef, useState } from 'react';
import { PenLine } from 'lucide-react';
import { buildWorkflowTimeline } from '../../vendor/zcode/presentation/ui/components/workflow-timeline/timeline-model.js';
import { narrowTimelineToFill } from '../../vendor/zcode/presentation/ui/components/workflow-timeline/timeline-holes.js';

type Translator = (key: string, params?: Record<string, unknown>) => string;

/** Station geometry (official design canvas): 168 wide, 24 gap, one track row is at least 104px tall. */
export const STATION_WIDTH = 168;
export const STATION_GAP = 24;
export const STATION_PITCH = STATION_WIDTH + STATION_GAP;
export const TRACK_ROW_HEIGHT = 116;
export const STATION_MIN_HEIGHT = 104;
const STATION_PAD = 8;

export interface TimelineHoleLabel { name?: string; type?: string }

export interface WorkflowTimelineProps {
  graph: any;
  snapshot?: any;
  t: Translator;
  /** Names/types of filled holes that are no longer part of `graph.holes`. */
  holeLabels?: Map<string, TimelineHoleLabel>;
  /** Narrow the timeline to the fill body around this hole (fill approvals). */
  focusHoleId?: string;
  onSelectStation?: (station: any) => void;
  className?: string;
}

export function statusLabel(status: string, t: Translator): string {
  // Timeline stations use the four-value vocabulary (done/failed); runs use
  // completed/errored. Normalize before looking the word up.
  const normalized = status === 'failed' || status === 'error'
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

/** "waiting for 2m 05s"; undefined when the journal has no start time. */
export function formatWaited(since: unknown, now: number): string | undefined {
  if (typeof since !== 'number' || !Number.isFinite(since) || since <= 0) return undefined;
  const waited = formatDuration(Math.max(0, now - since));
  return waited || undefined;
}

/** The run projection `buildWorkflowTimeline` consumes; questions become pending questions. */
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

function stationName(station: any, t: Translator): string {
  return station?.naming?.name ?? station?.naming?.id ?? station?.id ?? t('timeline.workflow');
}

function railInk(ink: string | undefined): string {
  if (ink === 'march') return 'var(--dsw-alias-brand-primary)';
  if (ink === 'strong') return 'var(--dsw-alias-border-l2)';
  return 'var(--dsw-alias-border-l1)';
}

/**
 * Horizontal phase timeline: stations on tracks, pills under each station, rails and
 * arcs in one SVG layer, fill frames/heads above the tracks, running station scrolled
 * into view. Zero stations render nothing (the caller falls back to the script).
 */
export function WorkflowTimeline({ graph, snapshot, t, holeLabels, focusHoleId, onSelectStation, className }: WorkflowTimelineProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const stationRefs = useRef(new Map<number, HTMLDivElement>());
  const [viewport, setViewport] = useState({ left: 0, width: 0, total: 0 });

  const model = useMemo(() => {
    if (!graph || !Array.isArray(graph.steps) || graph.steps.length === 0) return undefined;
    // Filled holes leave `graph.holes`; their names/types come from the snapshot (or the
    // approval payload) so the fill frame keeps its label.
    const labels = new Map<string, TimelineHoleLabel>();
    for (const hole of snapshot?.holes ?? []) {
      if (hole?.siteId) labels.set(String(hole.siteId), { name: hole.name, type: hole.type });
    }
    for (const [siteId, label] of holeLabels ?? []) labels.set(siteId, label);
    try {
      const whole = buildWorkflowTimeline(graph, timelineRun(snapshot), labels.size > 0 ? labels : undefined);
      if (focusHoleId) return narrowTimelineToFill(whole, focusHoleId) ?? whole;
      return whole;
    } catch {
      return undefined;
    }
  }, [graph, snapshot, holeLabels, focusHoleId]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const measure = () => setViewport({ left: element.scrollLeft, width: element.clientWidth, total: element.scrollWidth });
    measure();
    element.addEventListener('scroll', measure, { passive: true });
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure);
      observer.observe(element);
    }
    return () => {
      element.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
  }, [model]);

  const runningIndex = model?.runningIndex;
  useEffect(() => {
    if (runningIndex === undefined) return;
    stationRefs.current.get(runningIndex)?.scrollIntoView?.({ block: 'nearest', inline: 'center' });
  }, [runningIndex]);

  if (!model || (model.stations ?? []).length === 0) return null;

  const stations: any[] = model.stations;
  const bands: any[] = model.bands ?? [];
  const fills: any[] = model.fills ?? [];
  const topOffset = fills.length > 0 ? 26 : 0;
  const bandStarts: number[] = [];
  const bandHeights: number[] = [];
  let cursor = 0;
  for (const band of bands) {
    const rows = Math.max(1, band.tracks?.length ?? 1);
    bandStarts.push(cursor);
    bandHeights.push(rows * TRACK_ROW_HEIGHT);
    cursor += rows * TRACK_ROW_HEIGHT;
  }
  const bandFor = (index: number): number => bands.findIndex(band => index >= band.from && index <= band.to);
  const stationY = (index: number): number => {
    const band = bandFor(index);
    if (band < 0) return topOffset;
    return topOffset + bandStarts[band] + (stations[index]?.track ?? 0) * TRACK_ROW_HEIGHT;
  };
  const stationX = (index: number): number => STATION_PAD + index * STATION_PITCH;
  const bodyHeight = bands.length > 0 ? cursor : TRACK_ROW_HEIGHT;
  const width = STATION_PAD + stations.length * STATION_PITCH + (model.tailStub ? 48 : 0);
  const height = Math.max(topOffset + STATION_MIN_HEIGHT, ...stations.map((_: any, index: number) => stationY(index) + STATION_MIN_HEIGHT + 8));
  const totalHeight = Math.max(height, topOffset + bodyHeight + 8);
  const centerY = (index: number): number => stationY(index) + 22;

  const overflow = viewport.width > 0 && viewport.total > viewport.width + 1;
  const foldedLeft = overflow
    ? stations.map((_: any, index: number) => index).filter((index: number) => stationX(index) + STATION_WIDTH < viewport.left + 4)
    : [];
  const foldedRight = overflow
    ? stations.map((_: any, index: number) => index).filter((index: number) => stationX(index) > viewport.left + viewport.width - 4)
    : [];
  const scrollToStation = (index: number) => {
    const element = scrollRef.current;
    if (!element) return;
    const left = Math.max(0, stationX(index) - 24);
    if (typeof element.scrollTo === 'function') element.scrollTo({ left, behavior: 'smooth' });
    else element.scrollLeft = left;
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const target = event.target as HTMLElement | null;
    if (!target?.closest?.('[data-testid="workflow-timeline-station"]')) return;
    const element = scrollRef.current;
    if (!element || element.scrollWidth <= element.clientWidth) return;
    event.preventDefault();
    element.scrollBy?.({ left: event.key === 'ArrowLeft' ? -STATION_PITCH : STATION_PITCH, behavior: 'smooth' });
  };

  return <div className={`dwf-timeline-wrap ${className ?? ''}`} data-testid="workflow-timeline">
    <div className="dwf-timeline-scroll" ref={scrollRef} onKeyDown={onKeyDown} tabIndex={-1}>
      <div className="dwf-timeline" style={{ width, height: totalHeight }}>
        <svg className="dwf-svg" width={width} height={totalHeight} aria-hidden="true">
          {bands.map((band: any, bandIndex: number) => band.tracks.map((track: any, trackIndex: number) => {
            if (!track.stations?.length) return null;
            const first = track.stations[0];
            const last = track.stations[track.stations.length - 1];
            const y = topOffset + bandStarts[bandIndex] + trackIndex * TRACK_ROW_HEIGHT + 22;
            return <g key={`band${bandIndex}-${trackIndex}`}>
              <line x1={stationX(first) + 8} y1={y} x2={stationX(last) + STATION_WIDTH - 8} y2={y} stroke={railInk(track.entry)} strokeWidth={2} />
              <line x1={stationX(last) + STATION_WIDTH - 8} y1={y} x2={stationX(last) + STATION_WIDTH + 8} y2={y} stroke={railInk(track.exit)} strokeWidth={2} strokeDasharray={track.exit === 'faint' ? '3 3' : undefined} />
            </g>;
          }))}
          {(model.rails ?? []).map((rail: any, index: number) => {
            const y1 = centerY(rail.from);
            const y2 = centerY(rail.to);
            return <line
              key={`rail${index}`}
              x1={stationX(rail.from) + STATION_WIDTH - 8}
              y1={y1}
              x2={stationX(rail.to) + 8}
              y2={y2}
              stroke={railInk(rail.ink)}
              strokeWidth={rail.ink === 'march' ? 2.5 : 1.5}
              strokeDasharray={rail.dashed ? '4 4' : undefined}
            />;
          })}
          {(model.arcs ?? []).map((arc: any, index: number) => {
            const fromX = stationX(arc.from) + STATION_WIDTH / 2;
            const toX = stationX(arc.to) + STATION_WIDTH / 2;
            const y1 = stationY(arc.from) + 4;
            const y2 = stationY(arc.to) + 4;
            const top = Math.min(y1, y2) - 18 - (arc.air ? 14 : 0) - (arc.lane ?? 0) * 13;
            return <path
              key={`arc${index}`}
              d={`M ${fromX} ${y1} C ${fromX} ${top}, ${toX} ${top}, ${toX} ${y2}`}
              fill="none"
              stroke={railInk(arc.ink)}
              strokeWidth={arc.ink === 'march' ? 2 : 1.2}
              strokeDasharray={arc.ink === 'faint' ? '3 3' : undefined}
            />;
          })}
          {model.tailStub && <line
            className="dwf-tail-stub"
            data-state={model.tailStub}
            x1={stationX(stations.length - 1) + STATION_WIDTH}
            y1={centerY(stations.length - 1)}
            x2={stationX(stations.length - 1) + STATION_WIDTH + 40}
            y2={centerY(stations.length - 1)}
            stroke="var(--dsw-alias-border-l2)"
            strokeDasharray="4 4"
            strokeWidth={1.5}
          />}
        </svg>

        {fills.map((fill: any) => {
          const left = stationX(fill.from) - 6;
          const right = stationX(fill.to) + STATION_WIDTH + 6;
          const name = fill.name ?? holeLabels?.get(fill.holeId)?.name ?? fill.holeId;
          return <div className="dwf-fill" key={`fill:${fill.holeId}`} style={{ left, top: 0, width: right - left, height: topOffset + bodyHeight }} data-hole={fill.holeId}>
            <button
              type="button"
              className="dwf-fill-head"
              data-fill-head={fill.holeId}
              aria-label={t('timeline.fillHead', { name })}
              onClick={() => scrollToStation(fill.from)}
            >
              <PenLine size={13} /><span>{name}</span>
            </button>
          </div>;
        })}

        {stations.map((station: any, index: number) => {
          const pills = station.pills ?? [];
          const name = stationName(station, t);
          const status = station.status ?? 'pending';
          return <div
            className="dwf-station"
            data-testid="workflow-timeline-station"
            data-status={status}
            data-hole-state={station.hole?.state}
            data-fill={station.fill}
            data-ghost={station.ghost ? 'true' : undefined}
            key={station.id}
            ref={(element: HTMLDivElement | null) => { if (element) stationRefs.current.set(index, element); else stationRefs.current.delete(index); }}
            style={{ left: stationX(index), top: stationY(index), width: STATION_WIDTH, minHeight: STATION_MIN_HEIGHT }}
            tabIndex={0}
            role="group"
            aria-label={`${t('timeline.station')} ${name}: ${statusLabel(status, t)}`}
            onClick={() => onSelectStation?.(station)}
          >
            <div className="dwf-station-title">
              <i className="dwf-dot" data-state={status} />
              <span title={name}>{name}</span>
              {station.onLoop && station.rounds > 0 && <span className="dwf-pill" title={t('timeline.rounds', { count: station.rounds })}>⟳{station.rounds}</span>}
            </div>
            <div className="dwf-station-meta">
              <span className="dwf-status" data-state={status}>{statusLabel(status, t)}</span>
              {station.fraction && <span className="dwf-pill">{station.fraction.settled}/{station.fraction.observed}</span>}
              {station.hole && <span className="dwf-pill" data-state={station.hole.state} title={station.hole.prompt ?? ''}>{t(`timeline.hole.${station.hole.state}`)}</span>}
            </div>
            <div className="dwf-pills">
              {pills.slice(0, 6).map((pill: any) => <span
                className="dwf-pill dwf-pill-agent"
                key={pill.key}
                data-status={pill.status}
                title={pill.lane?.name ?? pill.lane?.id ?? pill.key}
              >
                {typeof pill.avatarIndex === 'number' && <span className="dwf-avatar">{pill.avatarIndex + 1}</span>}
                {pill.status && <i className="dwf-pill-dot" data-state={pill.status} />}
                <span className="dwf-pill-name">{pill.runtimeName ?? pill.lane?.name ?? pill.lane?.id ?? pill.key}</span>
              </span>)}
              {pills.length > 6 && <span className="dwf-pill">+{pills.length - 6}</span>}
            </div>
          </div>;
        })}
      </div>
    </div>
      {foldedLeft.length > 0 && <div className="dwf-ledge dwf-ledge-left" data-testid="workflow-timeline-fold-left">
        {foldedLeft.map(index => <button type="button" key={index} className="dwf-ledge-lamp" aria-label={t('timeline.foldedStation', { name: stationName(stations[index], t) })} onClick={() => scrollToStation(index)}>{index + 1}</button>)}
      </div>}
      {foldedRight.length > 0 && <div className="dwf-ledge dwf-ledge-right" data-testid="workflow-timeline-fold-right">
        {foldedRight.map(index => <button type="button" key={index} className="dwf-ledge-lamp" aria-label={t('timeline.foldedStation', { name: stationName(stations[index], t) })} onClick={() => scrollToStation(index)}>{index + 1}</button>)}
      </div>}
      {overflow && <div className="dwf-timeline-fade" data-side={foldedLeft.length && foldedRight.length ? 'both' : foldedLeft.length ? 'left' : 'right'} aria-hidden="true" />}
  </div>;
}
