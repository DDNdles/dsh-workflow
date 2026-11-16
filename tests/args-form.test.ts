import { describe, expect, it } from 'vitest';
import {
  argFieldErrorKey,
  argRowErrorKey,
  argsDeclarationToRows,
  argsFromDefaults,
  buildArgFields,
  emptyArgRow,
  formatArgValue,
  parseArgField,
  rowsToArgsDeclaration,
  setArgFieldValue,
  validateArgs,
  type WorkflowArgField,
} from '../src/client/args-form.js';

const declaration = {
  topic: { type: 'string' as const, description: 'What to review', required: true },
  rounds: { type: 'number' as const, default: 3 },
  dryRun: { type: 'boolean' as const, default: true },
  options: { type: 'json' as const },
};

describe('argument forms', () => {
  it('builds one field per declared argument with defaults and previous values', () => {
    const fields = buildArgFields(declaration);
    expect(fields.map(field => field.name)).toEqual(['topic', 'rounds', 'dryRun', 'options']);
    expect(fields[0]).toMatchObject({ type: 'string', required: true, hasDefault: false, value: '' });
    expect(fields[1]).toMatchObject({ type: 'number', required: false, hasDefault: true, value: '3' });
    expect(fields[2]).toMatchObject({ type: 'boolean', hasDefault: true, value: 'true' });
    expect(fields[3].value).toBe('');
  });

  it('prefills the last run arguments per field and never grows undeclared fields', () => {
    const fields = buildArgFields(declaration, { topic: 'last topic', rounds: 7, extra: 'ignored' });
    expect(fields.find(field => field.name === 'topic')?.value).toBe('last topic');
    expect(fields.find(field => field.name === 'rounds')?.value).toBe('7');
    expect(fields.some(field => field.name === 'extra')).toBe(false);
  });

  it('formats values for the editor', () => {
    expect(formatArgValue('string', 'x')).toBe('x');
    expect(formatArgValue('number', 2)).toBe('2');
    expect(formatArgValue('boolean', false)).toBe('false');
    expect(formatArgValue('json', { a: 1 })).toContain('"a": 1');
    expect(formatArgValue('string', undefined)).toBe('');
    expect(formatArgValue('boolean', undefined)).toBe('false');
  });

  it('parses each type and reports only the invalid ones', () => {
    const field = (type: WorkflowArgField['type'], value: string, required = false, hasDefault = false): WorkflowArgField => ({ name: 'x', type, required, hasDefault, value });
    expect(parseArgField(field('string', 'hello'))).toEqual({ ok: true, omitted: false, value: 'hello' });
    expect(parseArgField(field('number', '2.5'))).toEqual({ ok: true, omitted: false, value: 2.5 });
    expect(parseArgField(field('number', 'NaN'))).toEqual({ ok: false, error: 'invalid_number' });
    expect(parseArgField(field('boolean', 'false'))).toEqual({ ok: true, omitted: false, value: false });
    expect(parseArgField(field('json', '{"a":1}'))).toEqual({ ok: true, omitted: false, value: { a: 1 } });
    expect(parseArgField(field('json', '{oops'))).toEqual({ ok: false, error: 'invalid_json' });
    expect(parseArgField(field('string', '   '))).toEqual({ ok: true, omitted: true });
    expect(parseArgField(field('string', '', true, false))).toEqual({ ok: false, error: 'required' });
    expect(parseArgField(field('string', '', true, true))).toEqual({ ok: true, omitted: true });
  });

  it('validates the whole form and collects every field error', () => {
    const fields: WorkflowArgField[] = [
      { name: 'topic', type: 'string', required: true, hasDefault: false, value: '' },
      { name: 'rounds', type: 'number', required: false, hasDefault: false, value: 'many' },
      { name: 'options', type: 'json', required: false, hasDefault: false, value: '{' },
      { name: 'dryRun', type: 'boolean', required: false, hasDefault: false, value: 'false' },
      { name: 'note', type: 'string', required: false, hasDefault: false, value: '   ' },
    ];
    const result = validateArgs(fields);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors).toEqual({ topic: 'required', rounds: 'invalid_number', options: 'invalid_json' });
    }
    const good = validateArgs([
      { name: 'topic', type: 'string', required: true, hasDefault: false, value: 'review' },
      { name: 'dryRun', type: 'boolean', required: false, hasDefault: false, value: 'false' },
    ]);
    expect(good).toEqual({ ok: true, args: { topic: 'review', dryRun: false } });
  });

  it('derives defaults and updates one field immutably', () => {
    expect(argsFromDefaults(declaration)).toEqual({ rounds: 3, dryRun: true });
    const fields = buildArgFields(declaration);
    const next = setArgFieldValue(fields, 'topic', 'changed');
    expect(next.find(field => field.name === 'topic')?.value).toBe('changed');
    expect(fields.find(field => field.name === 'topic')?.value).toBe('');
    expect(next).not.toBe(fields);
  });

  it('maps field errors to locale keys', () => {
    expect(argFieldErrorKey('required')).toBe('saved.argRequired');
    expect(argFieldErrorKey('invalid_number')).toBe('saved.argInvalidNumber');
    expect(argFieldErrorKey('invalid_json')).toBe('saved.argInvalidJson');
  });
});

describe('argument declaration editor', () => {
  it('turns a declaration into rows and back without losing facts', () => {
    const rows = argsDeclarationToRows(declaration);
    expect(rows.map(row => [row.name, row.type, row.required, row.defaultText, row.description])).toEqual([
      ['topic', 'string', true, '', 'What to review'],
      ['rounds', 'number', false, '3', ''],
      ['dryRun', 'boolean', false, 'true', ''],
      ['options', 'json', false, '', ''],
    ]);
    expect(rowsToArgsDeclaration(rows)).toEqual({ ok: true, args: declaration });
  });

  it('reports empty names, duplicates and invalid defaults per row', () => {
    const result = rowsToArgsDeclaration([
      emptyArgRow(0),
      { ...emptyArgRow(1), name: 'score', type: 'number', defaultText: 'many' },
      { ...emptyArgRow(2), name: 'score' },
      { ...emptyArgRow(3), name: 'flag', type: 'boolean', defaultText: 'yes' },
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors).toEqual({
        'new:0': 'empty_name',
        'new:1': 'invalid_default',
        'new:2': 'duplicate_name',
        'new:3': 'invalid_default',
      });
    }
  });

  it('omits an empty declaration and parses typed defaults', () => {
    expect(rowsToArgsDeclaration([])).toEqual({ ok: true, args: undefined });
    const result = rowsToArgsDeclaration([
      { ...emptyArgRow(0), name: 'count', type: 'number', defaultText: '4' },
      { ...emptyArgRow(1), name: 'note', type: 'string', defaultText: ' hi ' },
      { ...emptyArgRow(2), name: 'options', type: 'json', defaultText: '{"a":1}' },
    ]);
    expect(result).toEqual({
      ok: true,
      args: {
        count: { type: 'number', default: 4 },
        note: { type: 'string', default: ' hi ' },
        options: { type: 'json', default: { a: 1 } },
      },
    });
  });

  it('maps row errors to locale keys', () => {
    expect(argRowErrorKey('empty_name')).toBe('saved.argEmptyName');
    expect(argRowErrorKey('duplicate_name')).toBe('saved.argDuplicateName');
    expect(argRowErrorKey('invalid_default')).toBe('saved.argInvalidDefault');
  });
});
