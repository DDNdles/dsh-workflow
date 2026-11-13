import { createHash } from 'node:crypto';
import {
  analyzeWorkflowScript, buildAskSpecs, collectSites, collectSitePhases,
  createWorkflowProgram, lowerWorkflow, synthesizeAskSchemas,
  type AnalyzeResult, type AskSpec, type LoweredWorkflow,
} from '@zcode/dynamic-workflow';

export interface Compilation {
  script: string;
  hash: string;
  analysis: AnalyzeResult;
  lowered: LoweredWorkflow;
  askSpecs: Map<string, AskSpec>;
  sitePhases: ReadonlyMap<string, string>;
}
export class CompileError extends Error {
  constructor(readonly diagnostics: { line: number; column: number; message: string }[]) {
    super(diagnostics.map(d => `L${d.line}:C${d.column} ${d.message}`).join('\n'));
    this.name = 'CompileError';
  }
}
export function compile(script: string): Compilation {
  const analysis = analyzeWorkflowScript(script);
  if (!analysis.ok) throw new CompileError(analysis.diagnostics);
  const program = createWorkflowProgram(script);
  const sites = collectSites(program);
  const schemas = synthesizeAskSchemas(program, sites);
  if (schemas.diagnostics.length) throw new CompileError(schemas.diagnostics);
  return {
    script, hash: createHash('sha256').update(script).digest('hex'), analysis,
    lowered: lowerWorkflow(program, sites), askSpecs: buildAskSpecs(sites, schemas.schemas),
    sitePhases: collectSitePhases(analysis.core!),
  };
}
