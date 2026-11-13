declare module '@deepseek-ai/dsh-subagent' {
  export const captureDelegatedPolicyOverrides: any;
  export const appendDelegatedPolicyOverrides: any;
  export const applyChildComposition: any;
  export const resolveChildAgentOptions: any;
  export const resolveChildDepth: any;
  export const snapshotSubagentDescriptor: any;
}
declare module '@deepseek-ai/dsh-llm' { export const createUserMessage: any; }
declare module '@deepseek-ai/dsh-home-paths' { export function resolveDshHome(): string; }
declare module '@deepseek-ai/schemastery' { const schema: any; export default schema; }
