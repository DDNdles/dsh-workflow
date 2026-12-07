import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
const require = createRequire(import.meta.url);

async function walk(directory, visit) {
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      await walk(target, visit);
    } else {
      await visit(target);
    }
  }
}

// `tsc` still appends `//# sourceMappingURL=<name>.d.ts.map` to declarations even
// when the map file is not shipped; the trailing comment is stripped with the map.
const SOURCE_MAP_COMMENT = /^[ \t]*\/\/[#@][ \t]*sourceMappingURL=[^\r\n]*(?:\r?\n|$)/gm;

// Source maps are not part of the published package: tsc emits vendor declaration
// maps and esbuild would emit the host map, so both are removed before packing.
async function removeSourceMaps() {
  for (const root of ['dist', 'vendor']) {
    await walk(root, async (file) => {
      if (file.endsWith('.map')) { await fs.rm(file, { force: true }); return; }
      if (!file.endsWith('.d.ts')) return;
      const text = await fs.readFile(file, 'utf8');
      if (!text.includes('sourceMappingURL')) return;
      const stripped = text.replace(SOURCE_MAP_COMMENT, '').replace(/(?:\r?\n)+$/, '\n');
      await fs.writeFile(file, stripped);
    });
  }
}

// The tarball must not reference maps that are not shipped. esbuild and tsc
// both honour `sourcemap: false`, but a stale or hand-edited artifact could
// still carry a trailing sourceMappingURL comment.
async function assertNoSourceMapComments() {
  const offenders = [];
  for (const root of ['dist', 'vendor']) {
    await walk(root, async (file) => {
      if (!/\.(?:js|mjs|cjs|css|d\.ts)$/.test(file)) return;
      const text = await fs.readFile(file, 'utf8');
      if (text.includes('sourceMappingURL')) offenders.push(file);
    });
  }
  assertion(offenders.length === 0, `Source map comments must not ship: ${offenders.join(', ')}`);
}

assertion(Number(process.versions.node.split('.')[0]) >= 24, `Node 24 or newer is required, found ${process.version}`);

for (const name of ['dynamic-workflow', 'dynamic-workflow-runtime']) {
  const cwd = `vendor/zcode/${name}`;
  if (name === 'dynamic-workflow') execFileSync(process.execPath, ['scripts/generate-libs.mjs'], { cwd, stdio: 'inherit' });
  execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', `${cwd}/tsconfig.json`], { stdio: 'inherit' });
}
await removeSourceMaps();

await fs.mkdir('dist/host', { recursive: true });
await fs.rm('dist/host/index.js.map', { force: true });
await build({ entryPoints: ['src/host/index.ts'], outfile: 'dist/host/index.js', platform: 'node', target: 'node24', format: 'esm', bundle: true, packages: 'external', sourcemap: false });
const client = await build({ entryPoints: ['src/client/index.tsx'], platform: 'browser', target: 'es2022', format: 'cjs', bundle: true, write: false, external: ['react', 'react/*', 'react-dom', 'react-dom/*', '@deepseek-ai/dsh-client-ui-primitives'], jsx: 'automatic', sourcemap: false });
const clientModule = client.outputFiles[0].text;
assertion(!clientModule.includes('sourceMappingURL'), 'The DSH client bundle contains a sourceMappingURL');
await fs.writeFile('dist/client.js', `window.__ModuleLoader__.load({id:"dsh-workflow",factory:(require)=>{const module={exports:{}};const exports=module.exports;\n${clientModule}\nreturn module.exports;}});\n`);

const hostModule = await fs.readFile('dist/host/index.js', 'utf8');
assertion(!hostModule.includes('sourceMappingURL'), 'The host bundle contains a sourceMappingURL');
await removeSourceMaps();

const leftovers = [];
for (const root of ['dist', 'vendor']) {
  await walk(root, async (file) => {
    if (file.endsWith('.map')) leftovers.push(file);
  });
}
assertion(leftovers.length === 0, `Source maps must not ship: ${leftovers.join(', ')}`);
await assertNoSourceMapComments();
console.log('Built host and DSH client module without source maps');

function assertion(condition, message) {
  if (!condition) throw new Error(message);
}
