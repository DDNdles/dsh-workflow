import { createHash } from 'node:crypto';
import {
  analyzeWorkflowScript, buildAskSpecs, collectSites, collectSitePhases,
  createWorkflowProgram, lowerWorkflow, synthesizeAskSchemas,
  type AnalyzeResult, type AskSpec, type LoweredWorkflow,
} from '@zcode/dynamic-workflow';

/**
 * 一条编译诊断。与官方 `CreateWorkflowDiagnostic` 逐字段同形：`code` 是 TS/分析器的
 * 稳定数字（9001..9013 是工作流自己的），工具面按 `L:C message` 渲染文本，但结构化
 * 消费方（自修回路、display）靠 `code` 分辨错误类别。
 */
export interface Diagnostic {
  code: number;
  line: number;
  column: number;
  message: string;
}

export interface Compilation {
  script: string;
  hash: string;
  analysis: AnalyzeResult;
  lowered: LoweredWorkflow;
  askSpecs: Map<string, AskSpec>;
  sitePhases: ReadonlyMap<string, string>;
}
export class CompileError extends Error {
  constructor(readonly diagnostics: Diagnostic[]) {
    super(diagnostics.map(d => `L${d.line}:C${d.column} ${d.message}`).join('\n'));
    this.name = 'CompileError';
  }
}

/**
 * 只做诊断、不做 lowering：Create/Amend/Save 在写草稿与弹确认窗之前先问这一句。
 * 与 `compile` 共用同一个分析器，所以两处不可能对「能不能编译」给出不同答案；
 * `schema synthesis` 的诊断也在这里收口（它只对语法干净的程序有意义）。
 */
export function analyze(script: string): { ok: boolean; diagnostics: Diagnostic[]; analysis?: AnalyzeResult } {
  const analysis = analyzeWorkflowScript(script);
  if (!analysis.ok) return { ok: false, diagnostics: analysis.diagnostics, analysis };
  try {
    const program = createWorkflowProgram(script);
    const schemas = synthesizeAskSchemas(program, collectSites(program));
    if (schemas.diagnostics.length) return { ok: false, diagnostics: schemas.diagnostics, analysis };
  } catch (error) {
    return {
      ok: false,
      diagnostics: [{ code: 0, line: 1, column: 1, message: error instanceof Error ? error.message : String(error) }],
      analysis,
    };
  }
  return { ok: true, diagnostics: [], analysis };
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
