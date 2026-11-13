import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const lock = JSON.parse(await fs.readFile('research/source-lock.json', 'utf8'));
const source = lock.upstream.find((entry) => entry.name === 'ZCode');
const revision = execFileSync('git', ['-C', source.path, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (revision !== source.revision) throw new Error('Upstream revision does not match source-lock.json');
for (const name of ['dynamic-workflow', 'dynamic-workflow-runtime']) {
  const from = path.join(source.path, 'apps/zcode-cli/packages', name);
  const to = path.join('vendor/zcode', name);
  for (const member of ['src', 'scripts', 'tests', 'docs', 'README.md', 'tsconfig.json']) {
    try { await fs.cp(path.join(from, member), path.join(to, member), { recursive: true }); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const manifest = JSON.parse(await fs.readFile(path.join(from, 'package.json'), 'utf8'));
  if (name === 'dynamic-workflow-runtime') manifest.dependencies['@zcode/dynamic-workflow'] = 'file:../dynamic-workflow';
  manifest.license = 'Apache-2.0';
  await fs.writeFile(path.join(to, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}
await fs.copyFile(path.join(source.path, 'LICENSE'), 'LICENSE');
await fs.copyFile(path.join(source.path, 'LICENSE'), 'vendor/zcode/LICENSE');
await fs.copyFile(path.join(source.path, 'NOTICE.md'), 'vendor/zcode/UPSTREAM_NOTICE.md');
await fs.mkdir('skills/dynamic-workflows', { recursive: true });
await fs.cp(path.join(source.path, 'apps/zcode-cli/packages/bundled-skills/skills/dynamic-workflows'), 'skills/dynamic-workflows', { recursive: true });
await fs.writeFile('vendor/zcode/SOURCE.json', `${JSON.stringify({ url: source.url, revision, version: source.sourceVersion, modifications: ['Workspace dependency uses a local file reference.'] }, null, 2)}\n`);
console.log(`Vendored ${source.sourceVersion} at ${revision}`);
