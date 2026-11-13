const signal = AbortSignal.timeout(20000);
const agent = ctx.agents.list()[0];
const requests = [
  ...['subagents', 'agents', 'sessions', 'tools', 'ptcRuntime', 'workingDirectory', 'fs', 'commands', 'skills', 'userApproval', 'llm', 'pluginManager', 'connection', 'homePaths', 'sessionQuery'].map(service => ['host', 'Service', 'listService', { service }]),
  ...['agent/created', 'turn/end', 'tools/result', 'agent/pre-step', 'llm/stream'].map(event => ['host', 'Event', 'listEvents', { event }]),
  ...['slots', 'layout', 'sidebarRight', 'connection', 'uiConversation', 'uiWorkspace'].map(service => ['client', 'Service', 'listService', { service }]),
  ...['main', 'sidebar.panellist', 'conversation.chat.node', 'conversation.session.header.actions', 'shell.overlay'].map(root => ['client', 'Slots', 'listSubTree', { root }]),
  ['client', 'Theme', 'listTokens', {}],
];
const out = {};
for (const [platform, provider, method, input] of requests) {
  const key = `${platform}/${provider}/${Object.values(input)[0] ?? method}`;
  try { out[key] = await ctx.cordisInspect.query(platform, provider, method, input, agent, signal); }
  catch (error) { out[key] = { error: String(error) }; }
}
return out;
