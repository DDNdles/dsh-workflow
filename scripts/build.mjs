import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
const require = createRequire(import.meta.url);
for (const name of ['dynamic-workflow', 'dynamic-workflow-runtime']) {
  const cwd = `vendor/zcode/${name}`;
  if (name === 'dynamic-workflow') execFileSync(process.execPath, ['scripts/generate-libs.mjs'], { cwd, stdio: 'inherit' });
  execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', `${cwd}/tsconfig.json`], { stdio: 'inherit' });
}
await fs.mkdir('dist/host', { recursive: true });
await build({ entryPoints: ['src/host/index.ts'], outfile: 'dist/host/index.js', platform: 'node', target: 'node24', format: 'esm', bundle: true, packages: 'external', sourcemap: true });
const client = await build({ entryPoints: ['src/client/index.tsx'], platform: 'browser', target: 'es2022', format: 'cjs', bundle: true, write: false, external: ['react', 'react/*'], jsx: 'automatic' });
await fs.writeFile('dist/client.js', `window.__ModuleLoader__.load({id:"dsh-workflow",factory:(require)=>{const module={exports:{}};const exports=module.exports;\n${client.outputFiles[0].text}\nreturn module.exports;}});\n`);
console.log('Built host and DSH client module');
