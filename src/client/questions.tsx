import React, { useState } from 'react';
import { MessageCircleQuestion, Send } from 'lucide-react';
import { formatWaited } from './timeline.js';

type Translator = (key: string, params?: Record<string, unknown>) => string;

export interface WorkflowQuestion {
  qid?: string;
  id?: string;
  question?: string;
  context?: string;
  actor?: string;
  actorName?: string;
  actorSiteId?: string;
  actorOrdinal?: number;
  askedAt?: number;
  live?: boolean;
  status?: string;
}

export interface QuestionListProps {
  questions: WorkflowQuestion[];
  /** false = the host restarted and the journal rows are historical; inputs become read-only. */
  live?: boolean;
  /** false = this peer may not answer; inputs and the send button are disabled. */
  disabled?: boolean;
  now?: number;
  onAnswer: (qid: string, answer: string) => Promise<unknown>;
  t: Translator;
}

interface AnswerState { text: string; error: string; busy: boolean }

function questionId(question: WorkflowQuestion): string {
  return String(question.qid ?? question.id ?? '');
}

function askerOf(question: WorkflowQuestion, t: Translator): string {
  if (question.actorName) return question.actorName;
  if (question.actorSiteId) return `${question.actorSiteId}@${question.actorOrdinal ?? 0}`;
  return question.actor ?? t('questions.anonymous');
}

function askedLabel(question: WorkflowQuestion, now: number): string | undefined {
  const waited = formatWaited(question.askedAt, now);
  if (waited) return waited;
  return typeof question.askedAt === 'number' && Number.isFinite(question.askedAt)
    ? new Date(question.askedAt).toLocaleTimeString()
    : undefined;
}

/**
 * Pending escalation questions. Every row owns its draft/error/busy state, so two
 * simultaneous questions never share an input, and a failed send keeps the text.
 */
export function QuestionList({ questions, live = true, disabled = false, now = Date.now(), onAnswer, t }: QuestionListProps) {
  const [answers, setAnswers] = useState<Map<string, AnswerState>>(new Map());

  if (!questions.length) return <div className="dwf-message" data-testid="questions-empty">{t('questions.empty')}</div>;

  const update = (qid: string, patch: Partial<AnswerState>) => {
    setAnswers(current => {
      const next = new Map(current);
      const previous = next.get(qid) ?? { text: '', error: '', busy: false };
      next.set(qid, { ...previous, ...patch });
      return next;
    });
  };

  const send = async (qid: string) => {
    if (disabled) return;
    const state = answers.get(qid);
    const text = state?.text ?? '';
    if (!text.trim() || state?.busy) return;
    update(qid, { busy: true, error: '' });
    try {
      await onAnswer(qid, text);
      setAnswers(current => {
        const next = new Map(current);
        next.delete(qid);
        return next;
      });
    } catch (cause) {
      update(qid, { busy: false, error: cause instanceof Error ? cause.message : String(cause) });
    }
  };

  return <div className="dwf-question-list" data-testid="question-list">
    {(!live || questions.some(question => question.live === false)) && <div className="dwf-message" data-kind="warning" data-testid="questions-unavailable">{t('questions.unavailable')}</div>}
    {questions.map(question => {
      const qid = questionId(question);
      const state = answers.get(qid);
      const waited = askedLabel(question, now);
      const rowLive = live && question.live !== false;
      return <div className="dwf-question" data-qid={qid} data-live={rowLive} key={qid}>
        <div className="dwf-question-head">
          <strong><MessageCircleQuestion size={14} /> {askerOf(question, t)}</strong>
          <span className="dwf-question-meta">
            {waited && <span data-testid="question-waited">{t('questions.waited', { value: waited })}</span>}
            <code>{qid}</code>
          </span>
        </div>
        <p className="dwf-question-body">{question.question ?? t('questions.noBody')}</p>
        {question.context && <p className="dwf-question-context">{question.context}</p>}
        {rowLive ? <div className="dwf-question-actions">
          <input
            className="dwf-input"
            aria-label={t('questions.answer')}
            placeholder={t('questions.placeholder')}
            value={state?.text ?? ''}
            onChange={event => update(qid, { text: event.target.value })}
            onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(qid); } }}
            disabled={state?.busy || disabled}
          />
          <button className="dwf-btn dwf-btn-primary" type="button" disabled={state?.busy || disabled || !(state?.text ?? '').trim()} onClick={() => void send(qid)}>
            <Send size={13} />{state?.busy ? t('questions.sending') : t('questions.send')}
          </button>
        </div> : <div className="dwf-question-readonly">{t('questions.readonly')}</div>}
        {state?.error && <div className="dwf-message" data-kind="error" data-testid="question-error">{state.error}</div>}
      </div>;
    })}
  </div>;
}
