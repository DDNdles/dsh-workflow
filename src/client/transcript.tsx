import React from 'react';
import { MarkdownText } from './artifacts.js';

type Translator = (key: string, params?: Record<string, unknown>) => string;

export interface TranscriptEvent {
  seq?: number;
  time?: number;
  type?: string;
  data?: any;
}

export interface ActorTranscriptProps {
  transcript?: { sessionId?: string; events?: TranscriptEvent[] } | undefined;
  loading?: boolean;
  error?: string;
  t: Translator;
}

/** Text of a message content array; images and unknown blocks become a short marker. */
export function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block: any) => {
      if (typeof block === 'string') return block;
      if (block?.type === 'text' && typeof block.text === 'string') return block.text;
      if (block?.type === 'image') return '[image]';
      if (block?.type === 'thinking' && typeof block.text === 'string') return block.text;
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

/** The message body of a user/assistant event (they carry it at different depths). */
export function messageOf(event: TranscriptEvent): any {
  if (event.type === 'user/message') return event.data?.message ?? event.data;
  return event.data?.message;
}

export function messageText(event: TranscriptEvent): string {
  return contentText(messageOf(event)?.content);
}

export function toolCallText(event: TranscriptEvent): { name: string; args: string } {
  const name = typeof event.data?.name === 'string' ? event.data.name : '';
  const raw = event.data?.arguments;
  let args = '';
  if (typeof raw === 'string') args = raw;
  else if (raw !== undefined) {
    try {
      args = JSON.stringify(raw, null, 2);
    } catch {
      args = String(raw);
    }
  }
  return { name, args };
}

export function toolResultText(event: TranscriptEvent): string {
  const text = contentText(event.data?.message?.content);
  const error = event.data?.error;
  if (text) return text;
  if (error) return [error.name ?? error.code, error.message].filter(Boolean).join(': ');
  return '';
}

function formatTime(time: unknown): string {
  return typeof time === 'number' && Number.isFinite(time) ? new Date(time).toLocaleTimeString() : '';
}

/**
 * Read-only actor transcript: user / assistant bubbles, collapsible tool rows and
 * turn dividers. The host's `transcript` endpoint already filters to these five types.
 */
export function ActorTranscript({ transcript, loading, error, t }: ActorTranscriptProps) {
  if (loading) return <div className="dwf-message" data-testid="transcript-loading">{t('transcript.loading')}</div>;
  if (error) return <div className="dwf-message" data-kind="error" data-testid="transcript-error">{error}</div>;
  const events = transcript?.events ?? [];
  if (!events.length) return <div className="dwf-message" data-testid="transcript-empty">{t('transcript.empty')}</div>;
  return <div className="dwf-transcript" data-testid="actor-transcript">
    {events.map((event, index) => {
      const key = `${event.seq ?? index}:${event.type ?? 'event'}`;
      const time = formatTime(event.time);
      switch (event.type) {
        case 'user/message': {
          const text = messageText(event);
          return <div className="dwf-transcript-row" data-role="user" key={key}>
            <div className="dwf-transcript-meta"><strong>{t('transcript.user')}</strong>{time && <time>{time}</time>}</div>
            <div className="dwf-transcript-bubble">{text || t('transcript.noContent')}</div>
          </div>;
        }
        case 'assistant/message': {
          const text = messageText(event);
          return <div className="dwf-transcript-row" data-role="assistant" key={key}>
            <div className="dwf-transcript-meta"><strong>{t('transcript.assistant')}</strong>{time && <time>{time}</time>}</div>
            {text && <div className="dwf-transcript-bubble"><MarkdownText text={text} /></div>}
          </div>;
        }
        case 'tool/call': {
          const call = toolCallText(event);
          return <details className="dwf-transcript-tool" data-testid="transcript-tool-call" key={key}>
            <summary><span className="dwf-transcript-tool-name">{call.name || t('transcript.tool')}</span>{time && <time>{time}</time>}</summary>
            {call.args && <pre className="dwf-pre">{call.args}</pre>}
          </details>;
        }
        case 'tool/result': {
          const text = toolResultText(event);
          const failed = event.data?.error !== undefined || event.data?.message?.isError === true;
          return <details className="dwf-transcript-tool" data-testid="transcript-tool-result" data-kind={failed ? 'error' : undefined} key={key}>
            <summary><span className="dwf-transcript-tool-name">{failed ? t('transcript.toolError') : t('transcript.result')}</span>{time && <time>{time}</time>}</summary>
            <pre className="dwf-pre">{text || t('transcript.noContent')}</pre>
          </details>;
        }
        case 'turn/end':
          return <div className="dwf-transcript-turn" key={key}>
            <span>{t('transcript.turn')}{event.data?.turn === undefined ? '' : ` #${String(event.data.turn)}`}</span>
            {time && <time>{time}</time>}
          </div>;
        default:
          return null;
      }
    })}
  </div>;
}
