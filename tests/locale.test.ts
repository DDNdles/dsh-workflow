import { describe, expect, it } from 'vitest';
import de from '../locale/de.json' with { type: 'json' };
import en from '../locale/en.json' with { type: 'json' };
import es from '../locale/es.json' with { type: 'json' };
import fr from '../locale/fr.json' with { type: 'json' };
import ja from '../locale/ja.json' with { type: 'json' };
import pt from '../locale/pt.json' with { type: 'json' };
import ru from '../locale/ru.json' with { type: 'json' };
import zh from '../locale/zh.json' with { type: 'json' };
import { flattenDictionary } from '../src/client/locale.js';

const ALL_LOCALES = {
  de: flattenDictionary(de),
  en: flattenDictionary(en),
  es: flattenDictionary(es),
  fr: flattenDictionary(fr),
  ja: flattenDictionary(ja),
  pt: flattenDictionary(pt),
  ru: flattenDictionary(ru),
  zh: flattenDictionary(zh),
};
const flatEn = ALL_LOCALES.en;

describe('workflow locale', () => {
  it('keeps all eight DSH locale key sets identical', () => {
    const expected = Object.keys(flatEn).sort();
    for (const [lang, dict] of Object.entries(ALL_LOCALES)) {
      expect(Object.keys(dict).sort(), lang).toEqual(expected);
    }
  });

  it('has no empty strings', () => {
    for (const [lang, dict] of Object.entries(ALL_LOCALES)) {
      for (const [key, value] of Object.entries(dict)) expect(value.trim(), `${lang}:${key}`).not.toBe('');
    }
  });

  it('covers the status / stopReason vocabulary and removes the retired keys', () => {
    const statuses = ['completed', 'errored', 'pending', 'running', 'stopped', 'waiting'];
    for (const [lang, locale] of Object.entries(ALL_LOCALES)) {
      const keys = Object.keys(locale).filter(key => key.startsWith('status.')).map(key => key.slice('status.'.length));
      expect(keys.sort(), lang).toEqual([...statuses].sort());
      for (const removed of ['failed', 'error', 'accepted']) expect(locale[`status.${removed}`], lang).toBeUndefined();
    }
    const reasons = ['user', 'model', 'provider', 'interrupted', 'superseded'];
    for (const [lang, locale] of Object.entries(ALL_LOCALES)) {
      const keys = Object.keys(locale).filter(key => key.startsWith('run.stopReason.')).map(key => key.slice('run.stopReason.'.length));
      expect(keys.sort(), lang).toEqual([...reasons].sort());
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
      'command.label', 'command.description',
      'settings.model.searchPlaceholder', 'settings.model.searchClear', 'settings.model.searchEmpty',
    ];
    for (const [lang, dict] of Object.entries(ALL_LOCALES)) {
      for (const key of required) expect(dict[key], `${lang}:${key}`).toBeTruthy();
      const adjust = Object.keys(dict).filter(key => key.startsWith('approval.adjust.')).map(key => key.slice('approval.adjust.'.length));
      expect(adjust.sort(), lang).toEqual(['applied', 'apply', 'concurrency', 'decrease', 'increase', 'model', 'permission']);
    }
  });

  it('keeps template placeholders aligned across all eight languages', () => {
    const placeholders = (value: string) => [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
    for (const key of Object.keys(flatEn)) {
      const expected = placeholders(flatEn[key]);
      for (const [lang, dict] of Object.entries(ALL_LOCALES)) {
        expect(placeholders(dict[key]), `${lang}:${key}`).toEqual(expected);
      }
    }
  });

  it('keeps settings copy free of parenthetical text across all eight languages', () => {
    for (const [lang, dict] of Object.entries(ALL_LOCALES)) {
      for (const [key, value] of Object.entries(dict)) {
        if (!key.startsWith('settings.')) continue;
        expect(value, `${lang}:${key}`).not.toMatch(/[()（）]/);
      }
    }
  });
});
