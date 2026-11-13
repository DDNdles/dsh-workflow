const result = {};
const agent = ctx.agents.list()[0];
for (const service of ['sidebarRight', 'connection', 'uiConversation', 'uiWorkspace']) {
  try { result[`Service/${service}`] = await ctx.cordisInspect.query('client','Service','listService',{service},agent,AbortSignal.timeout(15000)); }
  catch(error) { result[`Service/${service}`] = {error:String(error)}; }
}
for(const root of ['main','sidebar.panellist','conversation.chat.node','conversation.session.header.actions','shell.overlay']) {
  try { result[`Slots/${root}`] = await ctx.cordisInspect.query('client','Slots','listSubTree',{root},agent,AbortSignal.timeout(15000)); }
  catch(error) { result[`Slots/${root}`] = {error:String(error)}; }
}
result.Theme = await ctx.cordisInspect.query('client','Theme','listTokens',{},agent,AbortSignal.timeout(15000));
return result;
