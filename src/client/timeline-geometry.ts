import type { WhaleAvatarStatus } from './whale-avatar.js';

export const STATION_WIDTH = 168;
export const STATION_GAP = 24;
export const STATION_PITCH = STATION_WIDTH + STATION_GAP;
export const MARK_X = 17;
export const RAIL_ROW = 24;
export const ARC_LANE = 14;
export const ARC_BASE = 22;
export const TERMINAL_PITCH = 10;
export const PILL_HEIGHT = 32;
export const PILL_GAP = 6;
export const PLATFORM_ROW = 24;
export const CAPTION_X = 12;
export const FORK_BACK = 16;
export const MERGE_BACK = 10;
export const TAIL = 4;
export const STUB = 6;
export const HEAD_ROW = 24;
export const TAIL_STUB = 40;

export const LAMP_RADIUS = 5;

export interface TimelineStation {
  id: string;
  naming: { id: string; name?: string };
  pills: any[];
  status?: WhaleAvatarStatus;
  visited?: boolean;
  rounds?: number;
  onLoop?: boolean;
  track?: number;
  fraction?: { settled: number; observed: number };
  unlisted?: { actors: number; settled: number; failed: number };
  hole?: { id: string; siteId?: string; ordinal?: number; name?: string; type?: string; state?: string; since?: number; label?: string };
  fill?: boolean;
  ghost?: boolean;
}

export interface TimelineRail {
  from: number;
  to: number;
  ink: 'faint' | 'strong' | 'march';
  kind?: 'fork' | 'merge' | 'twin' | 'stream';
  dashed?: boolean;
  fromTrack?: number;
  toTrack?: number;
}

export interface TimelineArc {
  from: number;
  to: number;
  lane?: number;
  ink?: 'faint' | 'strong' | 'march';
  air?: boolean;
  stream?: boolean;
}

export interface TimelineBand {
  from: number;
  to: number;
  pred?: number;
  join?: number;
  tracks: { stations: number[]; entry?: number; exit?: number }[];
}

export interface TimelineFill {
  holeId: string;
  name?: string;
  type?: string;
  from: number;
  to: number;
}

export interface TimelineModel {
  stations: TimelineStation[];
  rails?: TimelineRail[];
  arcs?: TimelineArc[];
  bands?: TimelineBand[];
  fills?: TimelineFill[];
  runningIndex?: number;
  tailStub?: 'open' | 'filled';
}

export function stationX(index: number): number {
  return index * STATION_PITCH;
}

export function markX(index: number): number {
  return index * STATION_PITCH + MARK_X;
}

export function trackCountOf(model: TimelineModel): number {
  let maxTrack = 0;
  for (const station of model.stations) {
    if (typeof station.track === 'number' && station.track > maxTrack) {
      maxTrack = station.track;
    }
  }
  return maxTrack + 1;
}

export function arcsHeightOf(model: TimelineModel): number {
  const arcs = model.arcs ?? [];
  if (arcs.length === 0) return 0;
  let maxLane = 0;
  for (const arc of arcs) {
    const lane = typeof arc.lane === 'number' ? arc.lane : 0;
    if (lane > maxLane) maxLane = lane;
  }
  return ARC_BASE + maxLane * ARC_LANE + 10;
}

export function fillsHeightOf(model: TimelineModel): number {
  return (model.fills?.length ?? 0) > 0 ? HEAD_ROW : 0;
}

export function trackY(arcsH: number, fillsH: number, track: number): number {
  return fillsH + arcsH + track * RAIL_ROW + RAIL_ROW / 2;
}

export function canvasWidthOf(model: TimelineModel): number {
  const n = model.stations.length;
  if (n === 0) return STATION_WIDTH;
  const last = (n - 1) * STATION_PITCH + STATION_WIDTH;
  const stub = model.tailStub ? TAIL_STUB : 0;
  return last + stub;
}

/** Orthogonal smooth SVG path for fork / merge / straight rail segment. */
export function railPath(
  fromIdx: number,
  toIdx: number,
  fromTrack: number,
  toTrack: number,
  yOf: (track: number) => number,
  fromEndX?: number,
): string {
  const x1 = fromEndX ?? markX(fromIdx) + LAMP_RADIUS + 3;
  const x2 = markX(toIdx) - LAMP_RADIUS - 3;
  const y1 = yOf(fromTrack);
  const y2 = yOf(toTrack);
  if (y1 === y2 || Math.abs(x2 - x1) < 6) {
    return `M ${x1} ${y1} L ${x2} ${y2}`;
  }
  const midX = toTrack > fromTrack ? x1 + FORK_BACK : x2 - MERGE_BACK;
  const clampMid = Math.max(x1 + 4, Math.min(x2 - 4, midX));
  const r = Math.min(8, Math.abs(y2 - y1) / 2, Math.abs(clampMid - x1) / 2, Math.abs(x2 - clampMid) / 2);
  const sy = y2 > y1 ? 1 : -1;
  return [
    `M ${x1} ${y1}`,
    `L ${clampMid - r} ${y1}`,
    `Q ${clampMid} ${y1} ${clampMid} ${y1 + sy * r}`,
    `L ${clampMid} ${y2 - sy * r}`,
    `Q ${clampMid} ${y2} ${clampMid + r} ${y2}`,
    `L ${x2} ${y2}`,
  ].join(' ');
}

export function arcPath(
  fromIdx: number,
  toIdx: number,
  baseY: number,
  lane: number,
): { d: string; labelX: number; labelY: number } {
  const x1 = markX(fromIdx) + (toIdx >= fromIdx ? 4 : -4);
  const x2 = markX(toIdx) + (toIdx >= fromIdx ? -6 : 6);
  const apexY = baseY - (ARC_BASE + lane * ARC_LANE);
  const span = Math.abs(x2 - x1);
  const ctrlDx = Math.min(28, span * 0.25);
  const s = x2 >= x1 ? 1 : -1;
  const d = `M ${x1} ${baseY - 4} C ${x1 + s * ctrlDx} ${apexY}, ${x2 - s * ctrlDx} ${apexY}, ${x2} ${baseY - 5}`;
  return {
    d,
    labelX: (x1 + x2) / 2,
    labelY: apexY,
  };
}

export interface LedgeSummary {
  side: 'left' | 'right';
  indices: number[];
  dots: WhaleAvatarStatus[];
  overflowCount: number;
  targetIndex: number;
}

export function computeLedges(
  stations: readonly TimelineStation[],
  scrollLeft: number,
  viewportWidth: number,
): { left?: LedgeSummary; right?: LedgeSummary } {
  if (viewportWidth <= 0 || stations.length === 0) return {};
  const leftHidden: number[] = [];
  const rightHidden: number[] = [];
  for (let i = 0; i < stations.length; i++) {
    const mx = markX(i);
    // Do not mark the first station hidden when scrolled to the start edge (markX(0) === 17).
    if (scrollLeft > 0 && mx < scrollLeft + 4) leftHidden.push(i);
    else if (mx > scrollLeft + viewportWidth - 24) rightHidden.push(i);
  }
  const toDots = (list: number[]): WhaleAvatarStatus[] =>
    list.slice(0, 3).map((idx) => stations[idx]?.status ?? 'pending');

  const result: { left?: LedgeSummary; right?: LedgeSummary } = {};
  if (leftHidden.length > 0) {
    result.left = {
      side: 'left',
      indices: leftHidden,
      dots: toDots([...leftHidden].reverse()),
      overflowCount: leftHidden.length,
      targetIndex: leftHidden[leftHidden.length - 1]!,
    };
  }
  if (rightHidden.length > 0) {
    result.right = {
      side: 'right',
      indices: rightHidden,
      dots: toDots(rightHidden),
      overflowCount: rightHidden.length,
      targetIndex: rightHidden[0]!,
    };
  }
  return result;
}
