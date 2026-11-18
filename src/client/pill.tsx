import React, { memo } from 'react';
import { ArrowUpRight, ChevronDown } from 'lucide-react';
import { LaneGlyph, PillStatusMark, WorkflowWhaleAvatar, type LaneClass, type WhaleAvatarStatus } from './whale-avatar.js';

export type Translator = (key: string, params?: Record<string, unknown>) => string;

export const ROSTER_THRESHOLD = 6;
export const PINNED_PILLS = 5;

export interface TimelinePillLike {
  key: string;
  lane: { id: string; name?: string; laneClass?: LaneClass };
  laneClass: LaneClass;
  runtimeName?: string;
  avatarIndex?: number;
  status?: WhaleAvatarStatus;
  instance?: { siteId: string; ordinal: number; sessionId?: string };
  slot?: { siteId: string; ordinal: number };
  workspace?: { phaseId: string };
  stepIds: string[];
  asking?: boolean;
}

export interface UnlistedSummary {
  actors: number;
  settled: number;
  failed: number;
}

export interface RosterSummary {
  hiddenActors: number;
  overflow: TimelinePillLike[];
  unlisted?: UnlistedSummary;
  deck: TimelinePillLike[];
  counts: { failed: number; running: number; pending: number; done: number; unlistedFailed: number; unlistedDone: number };
}

export function pillDisplayName(pill: TimelinePillLike): string {
  return pill.runtimeName ?? pill.lane.name ?? pill.lane.id;
}

export function partitionStationPills(
  pills: readonly TimelinePillLike[],
  unlisted?: UnlistedSummary,
): { visible: TimelinePillLike[]; roster?: RosterSummary } {
  const unlistedActors = unlisted?.actors ?? 0;
  if (pills.length <= ROSTER_THRESHOLD && unlistedActors === 0) {
    return { visible: [...pills] };
  }
  const visible = pills.slice(0, PINNED_PILLS);
  const overflow = pills.slice(PINNED_PILLS);
  const counts = {
    failed: 0,
    running: 0,
    pending: 0,
    done: 0,
    unlistedFailed: unlisted?.failed ?? 0,
    unlistedDone: Math.max(0, (unlisted?.settled ?? 0) - (unlisted?.failed ?? 0)),
  };
  for (const pill of overflow) {
    if (pill.status === 'failed') counts.failed += 1;
    else if (pill.status === 'running') counts.running += 1;
    else if (pill.status === 'done') counts.done += 1;
    else counts.pending += 1;
  }
  const deckSource = overflow.length > 0 ? overflow : pills;
  const deck = deckSource.slice(0, 3);
  return {
    visible,
    roster: {
      hiddenActors: overflow.length + unlistedActors,
      overflow,
      ...(unlisted ? { unlisted } : {}),
      deck,
      counts,
    },
  };
}

export function tallyStationCounts(
  pills: readonly TimelinePillLike[],
  unlisted?: UnlistedSummary,
): { done: number; running: number; failed: number; pending: number; total: number } {
  let done = Math.max(0, (unlisted?.settled ?? 0) - (unlisted?.failed ?? 0));
  let failed = unlisted?.failed ?? 0;
  let running = 0;
  let pending = Math.max(0, (unlisted?.actors ?? 0) - (unlisted?.settled ?? 0));
  for (const pill of pills) {
    if (pill.status === 'done') done += 1;
    else if (pill.status === 'failed') failed += 1;
    else if (pill.status === 'running') running += 1;
    else pending += 1;
  }
  return { done, running, failed, pending, total: done + running + failed + pending };
}

export function WorkflowAgentPill({
  name,
  laneClass,
  avatarIndex,
  status,
  selected = false,
  size = 'md',
  title,
  onClick,
  children,
  enterDelayMs,
}: {
  name: string;
  laneClass: LaneClass;
  avatarIndex?: number;
  status?: WhaleAvatarStatus;
  selected?: boolean;
  size?: 'md' | 'row';
  title?: string;
  onClick?: () => void;
  children?: React.ReactNode;
  enterDelayMs?: number;
}) {
  const openable = onClick !== undefined;
  const clickableClass = openable ? 'dwf-pill-openable' : '';
  const sizeClass = size === 'row' ? 'dwf-pill-row' : 'dwf-pill-md';
  const selectedClass = selected ? 'dwf-pill-selected' : '';
  const statusMark = <PillStatusMark {...(status === undefined ? {} : { status })} laneClass={laneClass} />;
  const showTail = Boolean(statusMark) || openable;
  const style: React.CSSProperties | undefined =
    enterDelayMs && enterDelayMs > 0
      ? { animationDelay: `${enterDelayMs}ms`, animationFillMode: 'backwards' }
      : undefined;

  const content = (
    <>
      <LaneGlyph
        {...(avatarIndex === undefined ? {} : { avatarIndex })}
        laneClass={laneClass}
        name={name}
        showCompletionMark={laneClass === 'agent' && status === 'done'}
        size={size === 'row' ? 18 : 20}
        {...(status === undefined ? {} : { status })}
      />
      <span className="dwf-pill-name" data-testid="workflow-pill-name">
        {name}
      </span>
      {children ? <span className="dwf-pill-meta">{children}</span> : null}
      {showTail ? (
        <span className="dwf-pill-tail">
          {statusMark ? <span className="dwf-pill-mark-slot">{statusMark}</span> : null}
          {openable ? (
            <span aria-hidden="true" className="dwf-pill-go">
              <ArrowUpRight size={13} strokeWidth={2} />
            </span>
          ) : null}
        </span>
      ) : null}
    </>
  );

  if (openable) {
    return (
      <button
        className={`dwf-pill ${sizeClass} ${clickableClass} ${selectedClass} dwf-arrive`.trim()}
        data-lane={laneClass}
        data-status={status ?? 'pending'}
        onClick={onClick}
        style={style}
        title={title ?? name}
        type="button"
      >
        {content}
      </button>
    );
  }
  return (
    <div
      className={`dwf-pill ${sizeClass} ${selectedClass} dwf-arrive`.trim()}
      data-lane={laneClass}
      data-status={status ?? 'pending'}
      style={style}
      title={title ?? name}
    >
      {content}
    </div>
  );
}

export const RosterMeter = memo(function RosterMeter({
  pills,
  unlisted,
  width = 44,
}: {
  pills: readonly TimelinePillLike[];
  unlisted?: UnlistedSummary;
  width?: number;
}) {
  const counts = tallyStationCounts(pills, unlisted);
  if (counts.total === 0) return null;
  const pct = (n: number) => `${Math.round((n / counts.total) * 1000) / 10}%`;
  return (
    <span
      aria-hidden="true"
      className="dwf-roster-meter"
      data-testid="workflow-roster-meter"
      style={{ width }}
    >
      {counts.done > 0 ? <span className="dwf-meter-seg dwf-meter-done" style={{ width: pct(counts.done) }} /> : null}
      {counts.running > 0 ? <span className="dwf-meter-seg dwf-meter-running" style={{ width: pct(counts.running) }} /> : null}
      {counts.failed > 0 ? <span className="dwf-meter-seg dwf-meter-failed" style={{ width: pct(counts.failed) }} /> : null}
      {counts.pending > 0 ? <span className="dwf-meter-seg dwf-meter-pending" style={{ width: pct(counts.pending) }} /> : null}
    </span>
  );
});

export function WorkflowMoreRow({
  roster,
  expanded = false,
  size = 'md',
  t,
  onClick,
}: {
  roster: RosterSummary;
  expanded?: boolean;
  size?: 'md' | 'row';
  t: Translator;
  onClick?: () => void;
}) {
  const totalFailed = roster.counts.failed + roster.counts.unlistedFailed;
  const sizeClass = size === 'row' ? 'dwf-pill-row' : 'dwf-pill-md';
  return (
    <button
      aria-expanded={expanded}
      className={`dwf-more-row ${sizeClass} ${onClick ? 'dwf-pill-openable' : ''}`.trim()}
      data-testid="workflow-more-row"
      onClick={onClick}
      type="button"
    >
      {roster.deck.length > 0 ? (
        <span aria-hidden="true" className="dwf-more-deck">
          {roster.deck.map((pill) => (
            <span className="dwf-more-deck-item" key={pill.key}>
              <WorkflowWhaleAvatar
                {...(pill.avatarIndex === undefined ? {} : { avatarIndex: pill.avatarIndex })}
                name={pillDisplayName(pill)}
                ring
                showCompletionMark={pill.laneClass === 'agent' && pill.status === 'done'}
                size={16}
                {...(pill.status === undefined ? {} : { status: pill.status })}
              />
            </span>
          ))}
        </span>
      ) : null}
      <span className="dwf-more-label">
        {t('roster.more', { count: roster.hiddenActors })}
      </span>
      {totalFailed > 0 ? (
        <span className="dwf-more-failed" title={t('roster.failed', { count: totalFailed })}>
          {t('roster.failed', { count: totalFailed })}
        </span>
      ) : null}
      {onClick ? (
        <span className="dwf-pill-tail">
          <ChevronDown
            aria-hidden="true"
            className={`dwf-more-chev ${expanded ? 'is-open' : ''}`}
            size={13}
          />
        </span>
      ) : null}
    </button>
  );
}

const ROLL_GROUP_ORDER: readonly WhaleAvatarStatus[] = ['failed', 'running', 'pending', 'done'];

export function WorkflowRoll({
  roster,
  selectedKey,
  onOpenPill,
  t,
}: {
  roster: RosterSummary;
  selectedKey?: string;
  onOpenPill?: (pill: TimelinePillLike) => void;
  t: Translator;
}) {
  const groups = ROLL_GROUP_ORDER
    .map((groupStatus) => ({
      status: groupStatus,
      items: roster.overflow.filter((pill) => (pill.status ?? 'pending') === groupStatus),
    }))
    .filter((group) => group.items.length > 0);

  return (
    <div className="dwf-roll" data-testid="workflow-roll">
      {groups.map((group) => (
        <div className="dwf-roll-group" key={group.status}>
          <div className="dwf-roll-group-label">
            <span>{t(`status.${group.status === 'failed' ? 'errored' : group.status === 'done' ? 'completed' : group.status}`)}</span>
            <span className="dwf-num">{group.items.length}</span>
          </div>
          <div className="dwf-roll-grid">
            {group.items.map((pill) => (
              <WorkflowAgentPill
                {...(pill.avatarIndex === undefined ? {} : { avatarIndex: pill.avatarIndex })}
                key={pill.key}
                laneClass={pill.laneClass}
                name={pillDisplayName(pill)}
                {...(onOpenPill && pill.instance ? { onClick: () => onOpenPill(pill) } : {})}
                selected={selectedKey === pill.key}
                size="row"
                {...(pill.status === undefined ? {} : { status: pill.status })}
              />
            ))}
          </div>
        </div>
      ))}
      {roster.unlisted && roster.unlisted.actors > 0 ? (
        <div className="dwf-roll-unlisted">
          {t('roster.unlisted', {
            count: roster.unlisted.actors,
            settled: roster.unlisted.settled,
          })}
        </div>
      ) : null}
    </div>
  );
}
