export async function applyChildComposition(scope: any, _parent: any, composition: any) {
  scope.composition = composition;
}

export function resolveChildAgentOptions(_parent: any, requested: any, depth: number) {
  return { ...requested, subagentDepth: depth };
}

export function resolveChildDepth(parent: any) {
  return (parent.session.header.delegationDepth ?? 0) + 1;
}
