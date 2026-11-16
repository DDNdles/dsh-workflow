// Saved-workflow argument forms: declaration -> fields -> validated argument bag.
// Mirrors the official savedWorkflowArgsForm rules (required, typed parsing, defaults
// stay server-side), but without React so both the saved panel and tests can use it.

export type WorkflowArgType = 'string' | 'number' | 'boolean' | 'json';

export interface WorkflowArgSpec {
  type?: WorkflowArgType;
  description?: string;
  required?: boolean;
  default?: unknown;
}

export type WorkflowArgsDeclaration = Record<string, WorkflowArgSpec>;

export interface WorkflowArgField {
  name: string;
  type: WorkflowArgType;
  description?: string;
  required: boolean;
  hasDefault: boolean;
  /** Editor text; booleans use "true" / "false". */
  value: string;
}

export type WorkflowArgFieldError = 'required' | 'invalid_number' | 'invalid_json';

export type ArgFieldParse =
  | { ok: true; omitted: true }
  | { ok: true; omitted: false; value: unknown }
  | { ok: false; error: WorkflowArgFieldError };

export type ArgsValidation =
  | { ok: true; args: Record<string, unknown> }
  | { ok: false; errors: Record<string, WorkflowArgFieldError> };

function normalizeType(type: unknown): WorkflowArgType {
  return type === 'number' || type === 'boolean' || type === 'json' ? type : 'string';
}

/** A default / previous value rendered as editor text. */
export function formatArgValue(type: WorkflowArgType, value: unknown): string {
  if (value === undefined) return type === 'boolean' ? 'false' : '';
  switch (type) {
    case 'string':
      return typeof value === 'string' ? value : JSON.stringify(value);
    case 'number':
      return String(value);
    case 'boolean':
      return value === true ? 'true' : 'false';
    case 'json':
      return JSON.stringify(value, null, 2);
  }
}

/**
 * Declaration -> editable fields. `initialArgs` (the arguments the last run used) wins
 * per field; keys that are not declared never grow the form.
 */
export function buildArgFields(
  declaration: WorkflowArgsDeclaration | undefined,
  initialArgs?: Record<string, unknown>,
): WorkflowArgField[] {
  if (!declaration) return [];
  return Object.entries(declaration).map(([name, spec]) => {
    const type = normalizeType(spec?.type);
    const initial = initialArgs?.[name];
    return {
      name,
      type,
      ...(spec?.description === undefined ? {} : { description: spec.description }),
      required: spec?.required === true,
      hasDefault: spec?.default !== undefined,
      value: formatArgValue(type, initial === undefined ? spec?.default : initial),
    };
  });
}

/**
 * One field -> one argument. Empty text on string/number/json means "not supplied":
 * a default fills in on the server, and an optional field stays absent. A required
 * field without a default is the only `required` error.
 */
export function parseArgField(field: WorkflowArgField): ArgFieldParse {
  const raw = field.value;
  if (field.type === 'boolean') return { ok: true, omitted: false, value: raw === 'true' };
  if (raw.trim().length === 0) {
    if (field.required && !field.hasDefault) return { ok: false, error: 'required' };
    return { ok: true, omitted: true };
  }
  switch (field.type) {
    case 'string':
      return { ok: true, omitted: false, value: raw };
    case 'number': {
      const parsed = Number(raw.trim());
      if (!Number.isFinite(parsed)) return { ok: false, error: 'invalid_number' };
      return { ok: true, omitted: false, value: parsed };
    }
    case 'json': {
      try {
        return { ok: true, omitted: false, value: JSON.parse(raw) as unknown };
      } catch {
        return { ok: false, error: 'invalid_json' };
      }
    }
    default:
      return { ok: true, omitted: false, value: raw };
  }
}

/** Whole form -> argument bag; collects every field error in one pass. */
export function validateArgs(fields: readonly WorkflowArgField[]): ArgsValidation {
  const args: Record<string, unknown> = {};
  const errors: Record<string, WorkflowArgFieldError> = {};
  for (const field of fields) {
    const parsed = parseArgField(field);
    if (!parsed.ok) {
      errors[field.name] = parsed.error;
      continue;
    }
    if (!parsed.omitted) args[field.name] = parsed.value;
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, args };
}

/** Declaration defaults as a starting argument bag (used to prefill "run again"). */
export function argsFromDefaults(
  declaration: WorkflowArgsDeclaration | undefined,
): Record<string, unknown> {
  if (!declaration) return {};
  const args: Record<string, unknown> = {};
  for (const [name, spec] of Object.entries(declaration)) {
    if (spec?.default !== undefined) args[name] = spec.default;
  }
  return args;
}

/** Update one field value without mutating the previous list. */
export function setArgFieldValue(
  fields: readonly WorkflowArgField[],
  name: string,
  value: string,
): WorkflowArgField[] {
  return fields.map(field => (field.name === name ? { ...field, value } : field));
}

/** Field error message key (locale owns the wording). */
export function argFieldErrorKey(error: WorkflowArgFieldError): string {
  switch (error) {
    case 'required':
      return 'saved.argRequired';
    case 'invalid_number':
      return 'saved.argInvalidNumber';
    case 'invalid_json':
      return 'saved.argInvalidJson';
  }
}

// ————————————————————————— 声明编辑（元数据里的 args 表） —————————————————————————
// The saved-workflow editor edits the declaration itself; one row per argument with a
// stable key, then folds the rows back into the `args` record the file carries.

export interface WorkflowArgRow {
  /** Stable row identity: the name is editable, the key is not. */
  key: string;
  name: string;
  type: WorkflowArgType;
  required: boolean;
  /** Default value as editor text; empty = no default (boolean uses ""/"true"/"false"). */
  defaultText: string;
  description: string;
}

export type WorkflowArgRowError = 'empty_name' | 'duplicate_name' | 'invalid_default';

export type WorkflowArgRowsResult =
  | { ok: true; args: WorkflowArgsDeclaration | undefined }
  | { ok: false; errors: Record<string, WorkflowArgRowError> };

function formatDefaultText(type: WorkflowArgType, value: unknown): string {
  if (value === undefined) return '';
  if (type === 'boolean') return value === true ? 'true' : 'false';
  return formatArgValue(type, value);
}

function parseDefaultText(type: WorkflowArgType, text: string): { ok: true; value?: unknown } | { ok: false } {
  if (text.trim().length === 0) return { ok: true };
  switch (type) {
    case 'string':
      return { ok: true, value: text };
    case 'number': {
      const parsed = Number(text.trim());
      return Number.isFinite(parsed) ? { ok: true, value: parsed } : { ok: false };
    }
    case 'boolean':
      if (text === 'true') return { ok: true, value: true };
      if (text === 'false') return { ok: true, value: false };
      return { ok: false };
    case 'json': {
      try {
        return { ok: true, value: JSON.parse(text) as unknown };
      } catch {
        return { ok: false };
      }
    }
  }
}

/** Declaration -> editable rows (source order preserved). */
export function argsDeclarationToRows(declaration: WorkflowArgsDeclaration | undefined): WorkflowArgRow[] {
  if (!declaration) return [];
  return Object.entries(declaration).map(([name, spec], index) => {
    const type = normalizeType(spec?.type);
    return {
      key: `${index}:${name}`,
      name,
      type,
      required: spec?.required === true,
      defaultText: formatDefaultText(type, spec?.default),
      description: spec?.description ?? '',
    };
  });
}

/** A blank row for the "add argument" button. */
export function emptyArgRow(seed: number): WorkflowArgRow {
  return { key: `new:${seed}`, name: '', type: 'string', required: false, defaultText: '', description: '' };
}

/**
 * Rows -> declaration. Names only need to be non-empty and unique (the declaration is a
 * record, not an identifier list); an empty table is `undefined` so the file has no
 * `args` key at all rather than `args: {}`.
 */
export function rowsToArgsDeclaration(rows: readonly WorkflowArgRow[]): WorkflowArgRowsResult {
  const errors: Record<string, WorkflowArgRowError> = {};
  const seen = new Set<string>();
  const args: WorkflowArgsDeclaration = {};
  for (const row of rows) {
    const name = row.name.trim();
    if (name.length === 0) {
      errors[row.key] = 'empty_name';
      continue;
    }
    if (seen.has(name)) {
      errors[row.key] = 'duplicate_name';
      continue;
    }
    seen.add(name);
    const parsedDefault = parseDefaultText(row.type, row.defaultText);
    if (!parsedDefault.ok) {
      errors[row.key] = 'invalid_default';
      continue;
    }
    const description = row.description.trim();
    args[name] = {
      type: row.type,
      ...(description.length === 0 ? {} : { description }),
      ...(row.required ? { required: true } : {}),
      ...(parsedDefault.value === undefined ? {} : { default: parsedDefault.value }),
    };
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, args: Object.keys(args).length === 0 ? undefined : args };
}

/** Row error message key (locale owns the wording). */
export function argRowErrorKey(error: WorkflowArgRowError): string {
  switch (error) {
    case 'empty_name':
      return 'saved.argEmptyName';
    case 'duplicate_name':
      return 'saved.argDuplicateName';
    case 'invalid_default':
      return 'saved.argInvalidDefault';
  }
}
