const out = {};
for (const service of ['sandboxPolicy','subprocess','sessionPersistence','sessionQuery','workspace','home','agentDefaultModel','timeContext']) {
  try { out[service] = await ctx.cordisInspect.query('host','Service','listService',{service},ctx.agents.list()[0],AbortSignal.timeout(10000)); }
  catch(error) { out[service] = {error:String(error)}; }
}
out.context = { baseDir:ctx.baseDir, profileDir:ctx.profileContext?.profileDir, services:Object.keys(ctx).filter(k=>!k.startsWith('_')) };
return out;
