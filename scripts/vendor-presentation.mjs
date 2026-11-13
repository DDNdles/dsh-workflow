import fs from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';

const upstream = path.resolve('.research/ZCode');
const destination = path.resolve('vendor/zcode/presentation');
const ui = path.join(upstream, 'packages/ui/src');
const contracts = path.join(upstream, 'apps/zcode-cli/packages/contracts/src/tools/create-workflow.ts');
const queued = [path.join(ui, 'components/workflow-timeline/timeline-model.ts'), path.join(upstream, 'apps/zcode-cli/packages/core/src/tool/handlers/create-workflow-graph-bounds.ts')];
const seen = new Set();
const symbols = new Set();
const outputPath = file => path.join(destination, file.startsWith(ui) ? 'ui' : 'core', path.relative(file.startsWith(ui) ? ui : path.join(upstream,'apps/zcode-cli/packages/core/src'), file)).replace(/\.tsx?$/, '.js');
while (queued.length) {
  const source = queued.shift();
  if (seen.has(source)) continue;
  seen.add(source);
  const original = await fs.readFile(source, 'utf8');
  const compiled = ts.transpileModule(original, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: false } }).outputText;
  const parsed = ts.createSourceFile(source, compiled, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const changes = [];
  for (const statement of parsed.statements) {
    if (!(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) || !statement.moduleSpecifier) continue;
    const specifier = statement.moduleSpecifier.text;
    if (specifier === '@zcode/shared/zcode-protocol-v4') {
      const names = statement.importClause?.namedBindings?.elements?.map(name => (name.propertyName ?? name.name).text) ?? [];
      if (names.some(name => name !== 'WORKFLOW_HOLE_SITE_ID_PATTERN')) throw new Error(`Review protocol dependency ${names}`);
      let relative = path.relative(path.dirname(outputPath(source)),path.join(destination,'protocol.js')).replaceAll('\\','/');
      if(!relative.startsWith('.'))relative=`./${relative}`;
      changes.push([statement.moduleSpecifier.pos, statement.moduleSpecifier.end, ` '${relative}'`]);
    } else if (specifier === '@zcode/contracts') {
      for (const name of statement.importClause?.namedBindings?.elements ?? []) symbols.add((name.propertyName ?? name.name).text);
      const relative = path.relative(path.dirname(outputPath(source)), path.join(destination,'contracts.js')).replaceAll('\\','/');
      changes.push([statement.moduleSpecifier.pos, statement.moduleSpecifier.end, ` '${relative.startsWith('.') ? relative : `./${relative}`}'`]);
    } else if (specifier.startsWith('@/') || specifier.startsWith('.')) {
      const target = specifier.startsWith('@/') ? path.join(ui,specifier.slice(2)) : path.resolve(path.dirname(source),specifier);
      const file = target.replace(/\.js$/, '.ts');
      queued.push(file);
      let relative = path.relative(path.dirname(outputPath(source)),outputPath(file)).replaceAll('\\','/');
      if (!relative.startsWith('.')) relative = `./${relative}`;
      changes.push([statement.moduleSpecifier.pos, statement.moduleSpecifier.end, ` '${relative}'`]);
    } else if (!specifier.startsWith('@zcode/dynamic-workflow/')) throw new Error(`Unexpected presentation dependency ${specifier} in ${source}`);
  }
  let text = compiled;
  for (const [start,end,replacement] of changes.sort((a,b)=>b[0]-a[0])) text = text.slice(0,start)+replacement+text.slice(end);
  const output = outputPath(source);
  await fs.mkdir(path.dirname(output), { recursive: true });
  await fs.writeFile(output, `// Derived from zai-org/ZCode; see ../SOURCE.json and LICENSE.\n${text}`);
}
const source = ts.createSourceFile(contracts, await fs.readFile(contracts,'utf8'), ts.ScriptTarget.ES2022, true);
const declarations = [];
const numeric = new Map();
for (const statement of source.statements) if(ts.isVariableStatement(statement)) for(const declaration of statement.declarationList.declarations) {
  if(ts.isIdentifier(declaration.name) && ts.isNumericLiteral(declaration.initializer)) numeric.set(declaration.name.text,declaration.initializer.text);
  if (ts.isIdentifier(declaration.name) && symbols.has(declaration.name.text)) {
    const value=ts.isNumericLiteral(declaration.initializer)?declaration.initializer.text:ts.isIdentifier(declaration.initializer)?numeric.get(declaration.initializer.text):undefined;
    if(!value)throw new Error(`Review non-numeric contract constant ${declaration.name.text}`);
    declarations.push(`export const ${declaration.name.text} = ${value};`);
    symbols.delete(declaration.name.text);
  }
}
if (symbols.size) throw new Error(`Missing constants: ${[...symbols]}`);
await fs.writeFile(path.join(destination,'contracts.js'), `// Upstream numeric display bounds, extracted from create-workflow.ts.\n${declarations.join('\n')}\n`);
const holes=await fs.readFile(path.join(upstream,'apps/zcode-cli/packages/dynamic-workflow/src/analysis/hole-id.ts'),'utf8');
const parsedHoles=ts.createSourceFile('hole-id.ts',holes,ts.ScriptTarget.ES2022,true);
for(const statement of parsedHoles.statements)if(ts.isVariableStatement(statement))for(const declaration of statement.declarationList.declarations)if(declaration.name.getText(parsedHoles)==='HOLE_SITE_ID_PATTERN')await fs.writeFile(path.join(destination,'protocol.js'),`// Upstream stable hole identity; see SOURCE.json.\nexport const WORKFLOW_HOLE_SITE_ID_PATTERN=${declaration.initializer.getText(parsedHoles)};\n`);
console.log(`Imported ${seen.size} pure presentation modules`);
