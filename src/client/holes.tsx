import React, { useState } from 'react';
import { PenLine } from 'lucide-react';
import { formatWaited } from './timeline.js';

type Translator = (key: string, params?: Record<string, unknown>) => string;

export interface WorkflowHole {
  siteId: string;
  ordinal?: number;
  name?: string;
  type?: string;
  state?: 'waiting' | 'open' | 'filled';
  since?: number;
  filledAt?: number;
  filledBy?: string;
  prompt?: string;
  draftPath?: string;
  line?: number;
}

export interface HoleListProps {
  holes: WorkflowHole[];
  /** false = this peer may not fill; the textarea and button are disabled. */
  disabled?: boolean;
  now?: number;
  onFill: (holeId: string, body: string) => Promise<unknown>;
  t: Translator;
}

interface HoleDraft { body: string; error: string; busy: boolean }

/**
 * One card per open hole. Each card owns its body/error state, so filling two holes
 * never mixes their drafts. `onFill` receives the site id (`hole#...`), the id the
 * host and the tool contract use.
 */
export function HoleList({ holes, disabled = false, now = Date.now(), onFill, t }: HoleListProps) {
  const [drafts, setDrafts] = useState<Map<string, HoleDraft>>(new Map());
  if (!holes.length) return <div className="dwf-message" data-testid="holes-empty">{t('holes.empty')}</div>;

  const update = (holeId: string, patch: Partial<HoleDraft>) => {
    setDrafts(current => {
      const next = new Map(current);
      const previous = next.get(holeId) ?? { body: '', error: '', busy: false };
      next.set(holeId, { ...previous, ...patch });
      return next;
    });
  };

  const fill = async (holeId: string) => {
    if (disabled) return;
    const draft = drafts.get(holeId);
    const body = draft?.body ?? '';
    if (!body.trim() || draft?.busy) return;
    update(holeId, { busy: true, error: '' });
    try {
      await onFill(holeId, body);
      setDrafts(current => {
        const next = new Map(current);
        next.delete(holeId);
        return next;
      });
    } catch (cause) {
      update(holeId, { busy: false, error: cause instanceof Error ? cause.message : String(cause) });
    }
  };

  return <div className="dwf-hole-list" data-testid="hole-list">
    {holes.map(hole => {
      const draft = drafts.get(hole.siteId);
      const waited = formatWaited(hole.since, now);
      const waiting = hole.state === 'waiting' || hole.state === 'open' || hole.state === undefined;
      return <section className="dwf-card dwf-hole" key={`${hole.siteId}@${hole.ordinal ?? 0}`} data-hole={hole.siteId} data-state={hole.state}>
        <div className="dwf-question-head">
          <strong><PenLine size={14} /> {hole.name ?? hole.siteId}</strong>
          <span className="dwf-question-meta">
            <code>{hole.siteId}</code>
            {hole.type && <span className="dwf-pill">{hole.type}</span>}
            {waited && <span data-testid="hole-waited">{t('holes.waited', { value: waited })}</span>}
          </span>
        </div>
        {hole.prompt && <p className="dwf-hole-prompt">{hole.prompt}</p>}
        {hole.draftPath && <div className="dwf-hole-draft"><code>{hole.draftPath}</code>{hole.line !== undefined && <span>{t('holes.line', { line: hole.line })}</span>}</div>}
        {waiting ? <>
          <textarea
            className="dwf-textarea"
            aria-label={t('holes.body')}
            placeholder={t('holes.placeholder')}
            value={draft?.body ?? ''}
            onChange={event => update(hole.siteId, { body: event.target.value })}
            disabled={draft?.busy || disabled}
          />
          <div className="dwf-actions">
            <button className="dwf-btn dwf-btn-primary" type="button" disabled={draft?.busy || disabled || !(draft?.body ?? '').trim()} onClick={() => void fill(hole.siteId)}>
              {draft?.busy ? t('holes.filling') : t('holes.fill')}
            </button>
            <span className="dwf-row-meta">{t('holes.waitingHint')}</span>
          </div>
        </> : <div className="dwf-message" data-kind="success">{t('holes.filled', { by: hole.filledBy ?? '' })}</div>}
        {draft?.error && <div className="dwf-message" data-kind="error" data-testid="hole-error">{draft.error}</div>}
      </section>;
    })}
  </div>;
}
