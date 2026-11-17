import { describe, expect, it } from 'vitest';
import en from '../locale/en.json' with { type: 'json' };
import zh from '../locale/zh.json' with { type: 'json' };
import { flattenDictionary } from '../src/client/locale.js';

const flatEn = flattenDictionary(en);
const flatZh = flattenDictionary(zh);

describe('workflow locale', () => {
  it('keeps the en/zh key sets identical', () => {
    expect(Object.keys(flatZh).sort()).toEqual(Object.keys(flatEn).sort());
  });

  it('has no empty strings', () => {
    for (const [key, value] of Object.entries(flatEn)) expect(value.trim(), key).not.toBe('');
    for (const [key, value] of Object.entries(flatZh)) expect(value.trim(), key).not.toBe('');
  });

  it('covers the status / stopReason vocabulary and removes the retired keys', () => {
    const statuses = ['completed', 'errored', 'pending', 'running', 'stopped', 'waiting'];
    for (const locale of [flatEn, flatZh]) {
      const keys = Object.keys(locale).filter(key => key.startsWith('status.')).map(key => key.slice('status.'.length));
      expect(keys.sort()).toEqual([...statuses].sort());
      for (const removed of ['failed', 'error', 'accepted']) expect(locale[`status.${removed}`]).toBeUndefined();
    }
    const reasons = ['user', 'model', 'provider', 'interrupted', 'superseded'];
    for (const locale of [flatEn, flatZh]) {
      const keys = Object.keys(locale).filter(key => key.startsWith('run.stopReason.')).map(key => key.slice('run.stopReason.'.length));
      expect(keys.sort()).toEqual([...reasons].sort());
    }
  });

  it('covers questions, holes, artifacts, transcript, errors and approval refinements', () => {
    const required = [
      'questions.title', 'questions.answer', 'questions.send', 'questions.unavailable', 'questions.readonly',
      'holes.title', 'holes.body', 'holes.fill', 'holes.waited', 'holes.state.waiting', 'holes.state.open', 'holes.state.filled',
      'artifacts.title', 'artifacts.primary', 'artifacts.version', 'artifacts.renderFailed', 'artifacts.kind.chart', 'artifacts.kind.board',
      'transcript.user', 'transcript.assistant', 'transcript.tool', 'transcript.turn', 'transcript.empty', 'transcript.loading',
      'errors.title', 'errors.default', 'errors.remote',
      'approval.refine', 'approval.refinePrompt', 'approval.sendRefine',
      'approval.adjust.model', 'approval.adjust.concurrency', 'approval.adjust.decrease', 'approval.adjust.increase',
      'approval.adjust.apply', 'approval.adjust.applied', 'approval.nativeHint',
      'approval.allowSession', 'approval.allowSessionHint',
      'saved.argRequired', 'saved.argInvalidNumber', 'saved.argInvalidJson', 'saved.invalidCount',
    ];
    for (const key of required) expect(flatEn[key], key).toBeTruthy();
    for (const key of required) expect(flatZh[key], key).toBeTruthy();
    for (const locale of [flatEn, flatZh]) {
      const adjust = Object.keys(locale).filter(key => key.startsWith('approval.adjust.')).map(key => key.slice('approval.adjust.'.length));
      expect(adjust.sort()).toEqual(['applied', 'apply', 'concurrency', 'decrease', 'increase', 'model']);
    }
  });

  it('keeps template placeholders aligned between languages', () => {
    const placeholders = (value: string) => [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
    for (const key of Object.keys(flatEn)) {
      expect(placeholders(flatZh[key]), key).toEqual(placeholders(flatEn[key]));
    }
  });
});
