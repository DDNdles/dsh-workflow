import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** One isolated workspace root: the home for journal/drafts and the project cwd. */
export interface TempWorkspace {
  root: string;
  home: string;
  cwd: string;
  cleanup(): Promise<void>;
}

export async function createTempWorkspace(prefix = 'dsh-workflow-it-'): Promise<TempWorkspace> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const home = path.join(root, 'home');
  const cwd = path.join(root, 'project');
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(cwd, { recursive: true });
  return {
    root,
    home,
    cwd,
    async cleanup() {
      await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
    },
  };
}

export async function writeText(root: string, relative: string, content: string | Uint8Array): Promise<string> {
  const file = path.join(root, relative);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
  return file;
}

export async function readText(root: string, relative: string): Promise<string> {
  return fs.readFile(path.join(root, relative), 'utf8');
}

export async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

export async function listFiles(root: string, extension?: string): Promise<string[]> {
  const result: string[] = [];
  const walk = async (directory: string) => {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(target);
      else if (!extension || entry.name.endsWith(extension)) result.push(target);
    }
  };
  await walk(root);
  return result.sort();
}

/** A workflow that settles immediately without actors, world reads, holes or artifacts. */
export function trivialScript(value: unknown = 42): string {
  return `return ${JSON.stringify(value)};`;
}

/** A workflow that stops at one typed string hole. */
export function holeScript(name = 'pick one', prompt = 'Choose a branch'): string {
  return `const decision = await hole<string>(${JSON.stringify(name)}, ${JSON.stringify(prompt)});\nreturn decision;`;
}

/** A workflow whose hole already carries a filled default body. */
export function filledHoleScript(): string {
  return `return await hole<string>("pick one", "Choose a branch", async () => "preset");`;
}

/** A workflow that gates on one deterministic world command. */
export function worldRunScript(): string {
  return [
    'const check = await world.run("node", ["-e", "process.stdout.write(\\"ok\\")"], { timeoutMs: 30000 });',
    'return { exitCode: check.exitCode, stdout: check.stdout, stderr: check.stderr };',
  ].join('\n');
}

/** A workflow that touches the world only through a read (no world.run). */
export function worldReadScript(relative = 'input.txt'): string {
  return `return await files.read(${JSON.stringify(relative)});`;
}

/** A script that does not compile: type mismatch plus an undefined name. */
export function badScript(): string {
  return 'const count: number = "not a number";\nreturn missingIdentifier;';
}

/** A chart preset artifact fed by two report items. */
export function chartScript(): string {
  return [
    'artifact.chart("throughput", { title: "Throughput", x: { field: "label" }, y: { field: "value" } });',
    'report({ label: "a", value: 1 }, "throughput");',
    'report({ label: "b", value: 3 }, "throughput");',
    'return "chart done";',
  ].join('\n');
}

export function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

export function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** Poll until `probe` returns a truthy value; reports the label and last error on timeout. */
export async function waitFor<T>(probe: () => T | Promise<T>, options: { timeout?: number; interval?: number; label?: string } = {}): Promise<T> {
  const timeout = options.timeout ?? 10_000;
  const interval = options.interval ?? 10;
  const deadline = Date.now() + timeout;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value) return value;
      last = value;
    } catch (error) {
      last = error;
    }
    await delay(interval);
  }
  throw new Error(`waitFor(${options.label ?? 'condition'}) timed out after ${timeout}ms; last value: ${String(last)}`);
}

/** Extract the run ids mentioned by notification messages captured by the test host. */
export function runIdFromNotice(text: string): string | undefined {
  return /dwfrun-[0-9a-f-]+/i.exec(text)?.[0];
}

// ————————————————————————— dsh JSON-schema 子集复刻 —————————————————————————
//
// 逐条复刻 `@deepseek-ai/dsh-tools` 的 assertSupportedJsonSchema（lib/shared-*.js:150-340）：
// 只接受 type/oneOf/properties/required/additionalProperties/items/enum/const 加四个注解
// （description/title/default/examples）。工具注册与 parity 测试都走这一份，因此手写 schema
// 多一个 `minimum` 或 `minLength` 会在两处同时失败。

const CONSTRAINT_KEYWORDS = new Set([
  'type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const',
]);
const ANNOTATION_KEYWORDS = new Set(['description', 'title', 'default', 'examples']);
const SCHEMA_TYPES = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'] as const;
const ONE_OF_SIBLING_KEYWORDS = ['properties', 'required', 'additionalProperties', 'items', 'enum', 'const'];

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isLosslessJson(value: unknown, seen = new Set<unknown>()): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.every(entry => isLosslessJson(entry, seen));
    if (!isPlainRecord(value)) return false;
    return Object.values(value).every(entry => isLosslessJson(entry, seen));
  } finally {
    seen.delete(value);
  }
}

function scalarMatches(type: string, value: unknown): boolean {
  switch (type) {
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'integer': return typeof value === 'number' && Number.isInteger(value);
    case 'boolean': return typeof value === 'boolean';
    case 'null': return value === null;
    default: return false;
  }
}

function checkSchemaNode(node: unknown, path: string, violations: string[], seen: Set<unknown>): void {
  if (!isPlainRecord(node)) {
    violations.push(`${path} must be a schema object`);
    return;
  }
  if (seen.has(node)) {
    violations.push(`${path} is circular`);
    return;
  }
  seen.add(node);
  try {
    for (const key of Object.keys(node)) {
      if (CONSTRAINT_KEYWORDS.has(key)) continue;
      if (ANNOTATION_KEYWORDS.has(key)) {
        if (!isLosslessJson(node[key])) violations.push(`${path}.${key} annotation must be lossless JSON data`);
        continue;
      }
      violations.push(`${path}.${key} is not a supported keyword (subset: type/oneOf/properties/required/additionalProperties/items/enum/const + annotations)`);
    }
    if (Object.hasOwn(node, 'description') && typeof node.description !== 'string') violations.push(`${path}.description must be a string`);
    if (Object.hasOwn(node, 'title') && typeof node.title !== 'string') violations.push(`${path}.title must be a string`);
    const hasType = Object.hasOwn(node, 'type');
    const hasOneOf = Object.hasOwn(node, 'oneOf');
    if (hasType && hasOneOf) {
      violations.push(`${path} cannot declare both type and oneOf`);
      return;
    }
    if (!hasType && !hasOneOf) {
      for (const key of ONE_OF_SIBLING_KEYWORDS) if (Object.hasOwn(node, key)) violations.push(`${path}.${key} requires type or oneOf`);
      return;
    }
    if (hasOneOf) {
      for (const key of ONE_OF_SIBLING_KEYWORDS) if (Object.hasOwn(node, key)) violations.push(`${path}.${key} is not supported beside oneOf`);
      const oneOf = node.oneOf;
      if (!Array.isArray(oneOf) || oneOf.length < 2) violations.push(`${path}.oneOf must be an array of at least two schemas`);
      else oneOf.forEach((entry, index) => checkSchemaNode(entry, `${path}.oneOf[${index}]`, violations, seen));
      return;
    }
    const type = node.type;
    if (typeof type !== 'string' || !(SCHEMA_TYPES as readonly string[]).includes(type)) {
      violations.push(Array.isArray(type) ? `${path}.type must be a single type string (type arrays are not supported)` : `${path}.type must be one of ${SCHEMA_TYPES.join('/')}`);
      return;
    }
    const expectedParent: Record<string, string[]> = {
      properties: ['object'], required: ['object'], additionalProperties: ['object'],
      items: ['array'], enum: ['string', 'number', 'integer', 'boolean', 'null'],
      const: ['string', 'number', 'integer', 'boolean', 'null'],
    };
    for (const [key, types] of Object.entries(expectedParent)) {
      if (Object.hasOwn(node, key) && !types.includes(type)) violations.push(`${path}.${key} is not supported on type "${type}"`);
    }
    if (type === 'object') {
      const properties = Object.hasOwn(node, 'properties') ? node.properties : undefined;
      if (Object.hasOwn(node, 'properties')) {
        if (!isPlainRecord(properties)) violations.push(`${path}.properties must be an object of schemas`);
        else for (const [name, schema] of Object.entries(properties)) checkSchemaNode(schema, `${path}.properties.${name}`, violations, seen);
      }
      if (Object.hasOwn(node, 'required')) {
        const required = node.required;
        if (!Array.isArray(required) || required.some(entry => typeof entry !== 'string')) violations.push(`${path}.required must be an array of strings`);
        else {
          const declared = isPlainRecord(properties) ? properties : {};
          for (const name of required) if (!Object.hasOwn(declared, name)) violations.push(`${path}.required names "${name}" which is not in properties`);
        }
      }
      if (Object.hasOwn(node, 'additionalProperties') && typeof node.additionalProperties !== 'boolean') violations.push(`${path}.additionalProperties must be a boolean`);
      return;
    }
    if (type === 'array') {
      if (Object.hasOwn(node, 'items')) checkSchemaNode(node.items, `${path}.items`, violations, seen);
      return;
    }
    if (Object.hasOwn(node, 'enum')) {
      const allowed = node.enum;
      if (!Array.isArray(allowed) || allowed.length === 0 || !allowed.every(entry => scalarMatches(type, entry))) violations.push(`${path}.enum must be a non-empty array of ${type} values`);
      if (Object.hasOwn(node, 'const') && Array.isArray(allowed) && !allowed.includes(node.const)) violations.push(`${path}.const must be one of ${path}.enum when both are declared`);
    }
    if (Object.hasOwn(node, 'const') && !scalarMatches(type, node.const)) violations.push(`${path}.const must be a ${type} value`);
  } finally {
    seen.delete(node);
  }
}

/** 断言一份原始 schema 只使用 dsh 的受支持子集；失败时抛错并列出全部违规。 */
export function assertSupportedJsonSchema(schema: unknown): void {
  const violations: string[] = [];
  checkSchemaNode(schema, 'schema', violations, new Set());
  if (violations.length > 0) throw new Error(`Unsupported JSON schema: ${violations.join('; ')}`);
}

/**
 * 真实 dsh-tools 的输出值校验器（`.research` 检出的上游 0.2.2-rc.1）。
 *
 * 假 registry 只校验 schema 关键字、不校验输出值：schema 的 `required` 列了一个投影从不
 * 返回的字段，本地测试依然全绿，真实 dsh 却会拒绝每一次调用。这个 helper 直接加载上游的
 * `validateJsonSchemaValue`（lib/shared-*.js:545）让这类错误在本地暴露。
 *
 * 没有检出 `.research` 时返回 undefined；调用方必须显式 skip，绝不能把它当成通过。
 */
export type DshOutputValidator = (schema: unknown, value: unknown, path?: string) => string[];

export async function loadDshOutputValidator(): Promise<DshOutputValidator | undefined> {
  const url = new URL('../../.research/dsh/dsh/node_modules/@deepseek-ai/dsh-tools/lib/index.js', import.meta.url);
  try {
    const module = await import(/* @vite-ignore */ url.href) as { validateJsonSchemaValue?: DshOutputValidator };
    return typeof module.validateJsonSchemaValue === 'function' ? module.validateJsonSchemaValue : undefined;
  } catch (error) {
    // 只有「上游源码根本没检出」才允许 skip；文件在、却加载失败，是测试环境的错，必须炸。
    try { await fs.access(fileURLToPath(url)); } catch { return undefined; }
    throw error;
  }
}
