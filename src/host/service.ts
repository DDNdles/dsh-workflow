import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { collectSites, createWorkflowProgram, spliceHoleBody, checkSiteStability, collectPhaseNames, collectDiagnostics, SNIPPET_FACADE_DTS, lowerWorkflow, type ImportedRunCache, type WorkflowEngine } from '@zcode/dynamic-workflow';
import { compile, type Compilation } from '../core/compile.js';
import { SqliteJournal } from '../journal/sqlite.js';
import { DshDriver, NativeActorBackend } from '../driver/dsh.js';
import { DshProgramExecutor, World } from '../driver/world.js';
import { startManagedRun } from '../runtime/managed.js';
import { SavedWorkflows, parseDefinition, resolveArguments } from './saved.js';
import { boundCausalityGraph } from '../../vendor/zcode/presentation/core/tool/handlers/create-workflow-graph-bounds.js';

type Host=any;
interface LaunchInput { name?:string;script?:string;path?:string;saved?:{name:string;scope?:'project'|'global';args?:Record<string,unknown>};args?:Record<string,unknown>;max_concurrency?:number;subagent_model?:string; }
interface Meta { graph:any; modelBindings:Record<string,Record<string,string>>; defaultRoute:Record<string,string>; source?:string; createdAt:number; }
interface Running { engine:WorkflowEngine;compilation:Compilation;controller:AbortController;driver:DshDriver;done:Promise<unknown>;parent:Host; }
export class WorkflowService {
  readonly journal:SqliteJournal;
  readonly saved:SavedWorkflows;
  readonly backend:NativeActorBackend;
  readonly active=new Map<string,Running>();
  readonly approvals=new Map<string,{id:string;owner:string;input:any;compilation:Compilation;resolve:(value:any)=>void;reject:(error:unknown)=>void;createdAt:number;}>();
  readonly questions=new Map<string,{runId:string;resolve:(answer:string)=>void;reject:(error:unknown)=>void;}>();
  readonly listeners=new Set<()=>void>();
  readonly sessionAllowed=new Set<string>();
  private change:PromiseWithResolvers<void>=Promise.withResolvers<void>();
  private closed=false;
  constructor(readonly ctx:Host,readonly home:string){
    this.backend=new NativeActorBackend(ctx);
    this.journal=new SqliteJournal(path.join(home,'dsh-workflow','journal.sqlite'));
    this.saved=new SavedWorkflows(home);
    for(const run of this.journal.listRuns())if(run.status==='running'||run.status==='pending')this.journal.updateRunStatus(run.runId,'stopped',{stopReason:'interrupted',failure:{name:'WorkflowError',code:'Interrupted',message:'The workflow host stopped before the run settled.'}} as any);
  }
  changed(){this.change.resolve();this.change=Promise.withResolvers<void>();for(const listener of this.listeners)listener();}
  async wait(cursor:number,signal:AbortSignal){const before=this.sequence();if(before!==cursor)return before;await Promise.race([this.change.promise,new Promise<void>((resolve,reject)=>{const timer=setTimeout(resolve,25000);const abort=()=>{clearTimeout(timer);reject(signal.reason);};signal.addEventListener('abort',abort,{once:true});this.change.promise.finally(()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);});})]);return this.sequence();}
  private version=0;
  sequence(){return this.version;}
  private publish(){this.version++;this.changed();}
  parent(id:string){const agent=this.ctx.agents.get(id);if(!agent)throw new Error('The owning DSH session must be open');return agent;}
  assertRun(owner:string,id:string){const run=this.journal.getRun(id);if(!run||run.parentSessionId!==owner)throw new Error('Workflow run is not owned by this session');return run;}
  async cwd(parent:Host){return this.ctx.workingDirectory.ensure(parent);}
  async models(){const result=[];for(const provider of this.ctx.llm.listProviders()){const models=await this.ctx.llm.listModels(provider.id??provider.provider??provider.name);result.push({id:provider.id??provider.provider??provider.name,name:provider.name,models});}return result;}
  async resolveRoute(value:string|undefined,parent:Host){
    if(!value)return{...(parent.options.provider?{provider:parent.options.provider}:{}),...(parent.options.model?{model:parent.options.model}:{}),...(parent.options.reasoningEffort?{reasoningEffort:parent.options.reasoningEffort}:{})};
    const[selection,reasoningEffort]=value.split('$');const candidates=[];
    for(const provider of await this.models())for(const model of provider.models)if(selection===`${provider.id}/${model.id}`||selection===model.id||selection===model.name)candidates.push({provider:provider.id,model:model.id,...(reasoningEffort?{reasoningEffort}:{})});
    if(candidates.length!==1)throw new Error(`Model ${value} is ${candidates.length?'ambiguous':'unavailable'}`);return candidates[0];
  }
  async prepare(parent:Host,input:LaunchInput){
    if([input.script,input.path,input.saved].filter(x=>x!==undefined).length!==1)throw new Error('Provide exactly one workflow source: script, path, or saved');
    const cwd=await this.cwd(parent);let script=input.script;let args:Record<string,unknown>={};let source:string|undefined;
    if(input.saved){const saved=await this.saved.get(cwd,input.saved.name,input.saved.scope);script=saved.script;args=resolveArguments(saved.meta,input.saved.args);source=saved.path;}
    if(input.path){const world=new World(this.ctx,parent,cwd,path.join(this.home,'dsh-workflow','artifacts'),new AbortController().signal);const text=(await world.file(input.path)).toString('utf8');source=input.path;if(text.trimStart().startsWith('/* zcode-workflow')){const parsed=parseDefinition(text);script=parsed.script;args=resolveArguments(parsed.meta,input.args);}else{if(input.args&&Object.keys(input.args).length)throw new Error('Script arguments need workflow metadata');script=text;}}
    if(input.script&&input.args&&Object.keys(input.args).length)throw new Error('Inline scripts do not declare arguments');
    const compilation=compile(script!);const defaultRoute=await this.resolveRoute(input.subagent_model,parent);const modelBindings:Record<string,Record<string,string>>={};
    for(const reference of compilation.analysis.modelReferences){const name=(reference as any).name??(reference as any).model;if(typeof name==='string')modelBindings[name]=await this.resolveRoute(name,parent);}
    const graph=boundCausalityGraph(compilation.analysis.causality!,compilation.analysis.flow,compilation.analysis.handoff);
    const max=input.max_concurrency??8;if(!Number.isSafeInteger(max)||max<1)throw new Error('max_concurrency must be a positive integer');
    return{compilation,args,meta:{graph,defaultRoute,modelBindings,source,createdAt:Date.now()} as Meta,name:input.name??input.saved?.name??'Workflow',max};
  }
  async authorize(owner:string,input:any,prepared:Awaited<ReturnType<WorkflowService['prepare']>>,signal:AbortSignal){
    if(this.sessionAllowed.has(owner))return prepared;
    const id=`dwfapproval-${randomUUID()}`;
    return new Promise<typeof prepared>((resolve,reject)=>{
      const abort=()=>{this.approvals.delete(id);this.publish();reject(signal.reason??new Error('Workflow approval cancelled'));};
      this.approvals.set(id,{id,owner,input:{...input,prepared},compilation:prepared.compilation,createdAt:Date.now(),resolve:value=>{signal.removeEventListener('abort',abort);resolve(value);},reject:error=>{signal.removeEventListener('abort',abort);reject(error);}});
      signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();else this.publish();
    });
  }
  approve(owner:string,id:string,decision:string,feedback?:string){
    const approval=this.approvals.get(id);if(!approval||approval.owner!==owner)throw new Error('Approval is unavailable');
    this.approvals.delete(id);
    if(decision==='allow'||decision==='session'){if(decision==='session')this.sessionAllowed.add(owner);approval.resolve(approval.input.prepared);}else approval.reject(new Error(feedback?`Workflow declined: ${feedback}`:'Workflow declined by the user'));
    this.publish();return{decided:true};
  }
  async create(parent:Host,input:LaunchInput,signal:AbortSignal,toolCallId?:string,confirmed=false){
    let prepared=await this.prepare(parent,input);if(!confirmed)prepared=await this.authorize(parent.id,input,prepared,signal);
    signal.throwIfAborted();return this.launch(parent,prepared,`dwfrun-${randomUUID()}`,toolCallId);
  }
  private async launch(parent:Host,prepared:Awaited<ReturnType<WorkflowService['prepare']>>,id:string,toolCallId?:string,predecessor?:string,cache?:ImportedRunCache){
    if(this.closed)throw new Error('Workflow service is closed');const cwd=await this.cwd(parent);const controller=new AbortController();
    const world=new World(this.ctx,parent,cwd,path.join(this.home,'dsh-workflow','artifacts'),controller.signal);
    const createDriver=(sink:any)=>new DshDriver(this.ctx,parent,id,this.journal,sink,world,this.backend,event=>{
      this.publish();if(event.type==='hole-reached')this.notify(parent,`Workflow ${id} is waiting at hole ${event.name??event.siteId}. Use FillWorkflowHole after reviewing the results.`);
    },(ask,question,signal)=>this.escalate(parent,id,ask,question,signal),prepared.meta.defaultRoute,prepared.meta.modelBindings);
    const managed=startManagedRun({compilation:prepared.compilation,runId:id,scriptText:prepared.compilation.script,scriptHash:prepared.compilation.hash,caps:{maxConcurrency:prepared.max},name:prepared.name,args:prepared.args,parentSessionId:parent.id,cwd,...(toolCallId?{toolCallId}:{}),...(predecessor?{resumedFrom:predecessor,inheritedTokens:this.journal.getRun(predecessor)?.spentTokens??0}:{}),...(cache?{importedCache:cache}:{}),launch:{inputId:toolCallId??id,...collectPhaseNames(prepared.compilation.analysis.flow)},signal:controller.signal,executor:new DshProgramExecutor(this.ctx,parent,cwd),makeDriver:createDriver});
    this.journal.setMetadata(id,prepared.meta);
    const driver=managed.driver as DshDriver;
    const done=managed.settled.then(async result=>{
      await driver.drained();driver.dispose();this.active.delete(id);this.publish();
      const run=this.journal.getRun(id)!;this.journal.markNotice(id,'pending');
      if(this.ctx.agents.get(parent.id)===parent){this.notify(parent,`Workflow ${id} ${run.status}${run.stopReason?` (${run.stopReason})`:''}. Result: ${JSON.stringify(run.result??run.failure??null)}. Read GetWorkflowRun for reports, artifacts and usage.`);this.journal.markNotice(id,'delivered');}
      return result;
    }).catch(error=>{driver.dispose();this.active.delete(id);this.publish();this.ctx.logger.warn(`Workflow ${id}: ${String(error)}`);});
    this.active.set(id,{engine:managed.engine,compilation:prepared.compilation,controller,driver,done,parent});this.publish();return{runId:id,status:'running'};
  }
  notify(parent:Host,text:string){try{parent.followup({role:'user',content:[{type:'text',text}],id:randomUUID(),source:{kind:'agent-message',form:'relay',senderSessionId:parent.id}});}catch(error){this.ctx.logger.warn(`Workflow notice: ${String(error)}`);}}
  private escalate(parent:Host,runId:string,ask:any,question:string,signal:AbortSignal):Promise<string>{
    const id=`dwfq-${randomUUID()}`;this.journal.putQuestion(id,runId,{id,runId,actor:ask.actor.id,question,status:'waiting',createdAt:Date.now()});
    this.notify(parent,`Workflow ${runId}: subagent ${ask.actor.persona.name??ask.actor.id} asks ${question}. Answer with ResolveWorkflowQuestion using question_id ${id}.`);this.publish();
    return new Promise((resolve,reject)=>{const abort=()=>{this.questions.delete(id);reject(signal.reason);};signal.addEventListener('abort',abort,{once:true});this.questions.set(id,{runId,resolve:answer=>{signal.removeEventListener('abort',abort);resolve(answer);},reject});});
  }
  answer(owner:string,id:string,answer:string){const pending=this.questions.get(id);if(!pending)throw new Error('Question is no longer waiting');this.assertRun(owner,pending.runId);const old=this.journal.questions<any>(pending.runId).find(x=>x.id===id);this.journal.putQuestion(id,pending.runId,{...old,status:'answered',answer});this.questions.delete(id);pending.resolve(answer);this.publish();return{answered:true};}
  snapshot(owner:string,id:string){const run=this.assertRun(owner,id);return{...run,meta:this.journal.metadata<Meta>(id),actors:this.journal.listActors(id,{withPersona:false}),nodes:this.journal.listNodes(id,{kinds:'all',withResult:true,limit:1000,maxResultBytes:8*1024*1024}),events:this.journal.listEvents(id,{types:'all',reportItems:{limit:256},limit:4000}),questions:this.journal.questions(id),holes:this.active.get(id)?.engine.openHoles()??[]};}
  list(owner:string){return{cursor:this.sequence(),runs:this.journal.listRuns(owner).map(run=>({...run,scriptText:undefined})),approvals:[...this.approvals.values()].filter(x=>x.owner===owner).map(x=>({id:x.id,createdAt:x.createdAt,name:x.input.prepared.name,script:x.compilation.script,graph:x.input.prepared.meta.graph,maxConcurrency:x.input.prepared.max,route:x.input.prepared.meta.defaultRoute}))};}
  async stop(owner:string,id:string,reason:any='user'){this.assertRun(owner,id);const active=this.active.get(id);if(!active)return{stopped:false};active.controller.abort(reason);await active.done;return{stopped:true};}
  async resume(parent:Host,id:string,signal:AbortSignal,confirmed=false){
    const run=this.assertRun(parent.id,id);if(run.status!=='stopped')throw new Error('Only a stopped workflow can resume');if(this.active.has(id))throw new Error('Workflow is already running');
    const meta=this.journal.metadata<Meta>(id)!;const compilation=compile(run.scriptText!);if(compilation.hash!==run.scriptHash)throw new Error('Workflow script hash does not match');
    let prepared={compilation,args:run.args??{},meta,name:run.name??'Workflow',max:run.caps.maxConcurrency};
    if(!confirmed)prepared=await this.authorize(parent.id,{operation:'resume',run_id:id},prepared,signal);
    signal.throwIfAborted();
    const current=this.assertRun(parent.id,id);if(current.status!=='stopped'||this.active.has(id)||current.scriptHash!==run.scriptHash)throw new Error('Workflow changed while resume was awaiting approval; review the current run before trying again');
    return this.launch(parent,prepared,id,run.toolCallId,run.resumedFrom,run.resumedFrom?this.importCache(run.resumedFrom):undefined);
  }
  importCache(id:string):ImportedRunCache{
    const actors=new Map();const world=new Map();
    for(const actor of this.journal.listActors(id,{withPersona:true})){
      if(!actor.name||!actor.sessionId)continue;
      const nodes=this.journal.listNodes(id,{kinds:['ask'],withResult:true}).filter(n=>n.actorSiteId===actor.siteId&&n.actorOrdinal===actor.ordinal).sort((a,b)=>(a.actorSeq??0)-(b.actorSeq??0));
      const entries=[];for(const node of nodes){if(node.status!=='completed'||node.messageBoundary===undefined)break;entries.push({inputHash:node.inputHash,result:node.result,messageBoundary:node.messageBoundary,...(node.stats?{stats:node.stats}:{})});}
      if(entries.length)actors.set(actor.name,{persona:actor.persona??{},entries,transcriptSourceSessionId:actor.sessionId,...(actor.resolvedModel?{resolvedModel:actor.resolvedModel}:{})});
    }
    for(const node of this.journal.listNodes(id,{kinds:['world-read','world-run'],withResult:true}))if(node.status==='completed'){const values=world.get(node.inputHash)??[];values.push({inputHash:node.inputHash,kind:node.kind,result:node.result});world.set(node.inputHash,values);}
    return{actors,world};
  }
  async amend(parent:Host,input:any,signal:AbortSignal,confirmed=false){
    const previous=this.assertRun(parent.id,input.run_id);const live=this.active.get(input.run_id);
    if(input.script===undefined&&input.path===undefined&&input.subagent_model===undefined&&input.name===undefined&&input.max_concurrency!==undefined&&live){
      if(!Number.isSafeInteger(input.max_concurrency)||input.max_concurrency<1)throw new Error('Invalid concurrency');
      const prepared={compilation:live.compilation,args:previous.args??{},meta:this.journal.metadata<Meta>(input.run_id)!,name:previous.name??'Workflow',max:input.max_concurrency};
      if(!confirmed)await this.authorize(parent.id,{...input,operation:'retune'},prepared,signal);
      signal.throwIfAborted();if(this.active.get(input.run_id)!==live)throw new Error('Workflow finished while the concurrency change was awaiting approval');
      const changed=live.engine.setMaxConcurrency(input.max_concurrency);this.publish();return{runId:input.run_id,retuned:changed};
    }
    const old=this.journal.metadata<Meta>(input.run_id)!;const source:LaunchInput={script:input.script??previous.scriptText,name:input.name??previous.name,max_concurrency:input.max_concurrency??previous.caps.maxConcurrency,subagent_model:input.subagent_model};
    if(input.path){delete source.script;source.path=input.path;}
    let prepared=await this.prepare(parent,source);prepared.args=previous.args??{};if(!input.subagent_model)prepared.meta.defaultRoute=old.defaultRoute;
    if(!confirmed)prepared=await this.authorize(parent.id,{...input,operation:'amend'},prepared,signal);signal.throwIfAborted();
    const current=this.assertRun(parent.id,input.run_id);if(current.scriptHash!==previous.scriptHash||current.supersededBy!==previous.supersededBy||(this.active.has(input.run_id)&&this.active.get(input.run_id)!==live))throw new Error('Workflow changed while amendment was awaiting approval; review the current run before trying again');
    const id=`dwfrun-${randomUUID()}`;if(live)await this.stop(parent.id,input.run_id,{superseded:id});
    return this.launch(parent,prepared,id,undefined,input.run_id,this.importCache(input.run_id));
  }
  async fill(parent:Host,id:string,name:string,body:string,signal:AbortSignal,confirmed=false){
    const previous=this.assertRun(parent.id,id);const active=this.active.get(id);if(!active)throw new Error('Workflow is not active');
    const previousCompilation=active.compilation;
    const before=collectSites(createWorkflowProgram(active.compilation.script));const hole=before.holes.find(h=>h.name===name||h.id===name);if(!hole)throw new Error('Unknown hole');
    const spliced=spliceHoleBody(active.compilation.script,before,hole.id,body);if(!spliced)throw new Error('Hole is already filled');
    const prepared=await this.prepare(parent,{script:spliced.text,name:previous.name,max_concurrency:previous.caps.maxConcurrency});
    const next=prepared.compilation;const after=collectSites(createWorkflowProgram(next.script));const stability=checkSiteStability(before,after,hole.id,spliced.insertedAtLine,spliced.insertedLines);if(!stability.ok)throw new Error(stability.detail);
    if(!confirmed)await this.authorize(parent.id,{operation:'fill-hole',run_id:id,name,body},prepared,signal);
    signal.throwIfAborted();
    if(this.active.get(id)!==active||active.compilation!==previousCompilation)throw new Error('Workflow changed while the hole was awaiting approval; review the current run before trying again');
    const result=active.engine.fillHole({siteId:hole.id,code:next.lowered.holeBodies[hole.id],script:{text:next.script,hash:next.hash},askSpecs:next.askSpecs,sitePhases:next.sitePhases,...collectPhaseNames(next.analysis.flow),filledBy:parent.id});
    if(result.ok){active.compilation=next;const meta=this.journal.metadata<Meta>(id)!;meta.graph=boundCausalityGraph(next.analysis.causality!,next.analysis.flow,next.analysis.handoff);this.journal.setMetadata(id,meta);}this.publish();return result;
  }
  async snippet(parent:Host,script:string,signal:AbortSignal){
    const program=createWorkflowProgram(script,{facadeDts:SNIPPET_FACADE_DTS});const diagnostics=collectDiagnostics(program.program);if(diagnostics.length)throw new Error(diagnostics.map(d=>`L${d.line}:C${d.column} ${d.message}`).join('\n'));
    const cwd=await this.cwd(parent);const compiled=compile(script);const world=new World(this.ctx,parent,cwd,path.join(this.home,'dsh-workflow','artifacts'),signal);
    let result:unknown;
    const transient=new SqliteJournal(':memory:');
    const id=`dwfeval-${randomUUID()}`;
    const managed=startManagedRun({compilation:compiled,runId:id,scriptText:script,scriptHash:compiled.hash,caps:{maxConcurrency:1},cwd,parentSessionId:parent.id,signal,executor:new DshProgramExecutor(this.ctx,parent,cwd),makeDriver:()=>({journal:transient,emit:()=>{},createActorSession:async()=>{throw new Error('Agents are unavailable in snippets');},startAsk:()=>{throw new Error('Agents are unavailable in snippets');},respondToSubmit:()=>{},cancelAsk:()=>{},executeWorldRead:(op,args)=>world.read(op,args)})});
    try{result=await managed.settled;return result;}finally{transient.close();}
  }
  async transcript(owner:string,id:string,actorId:string){
    const snapshot=this.snapshot(owner,id);if(!snapshot.actors.some(actor=>actor.sessionId===actorId))throw new Error('Actor does not belong to this workflow');
    const observation=await this.ctx.sessionQuery.observeSession(actorId,{projectionMode:'none'});
    try{return{sessionId:actorId,events:observation.events.filter((event:any)=>['user/message','assistant/message','tool/call','tool/result','turn/end'].includes(event.type))};}
    finally{observation[Symbol.dispose]();}
  }
  async artifact(owner:string,runId:string,id:string,version:number){const run=this.snapshot(owner,runId);const record=run.nodes.map(n=>n.result).find((r:any)=>r?.id===id&&r?.version===version) as any;if(!record?.uri?.startsWith('dsh-workflow-artifact:'))throw new Error('Artifact content is unavailable');const file=record.uri.slice('dsh-workflow-artifact:'.length);if(!/^[a-f0-9]{64}(\.[A-Za-z0-9]+)?$/.test(file))throw new Error('Invalid artifact identity');const bytes=await fs.readFile(path.join(this.home,'dsh-workflow','artifacts',file));return{...record,base64:bytes.toString('base64')};}
  async close(){this.closed=true;for(const approval of this.approvals.values())approval.reject(new Error('Workflow plugin unloaded'));this.approvals.clear();for(const run of this.active.values())run.controller.abort('interrupted');await Promise.allSettled([...this.active.values()].map(r=>r.done));this.journal.close();}
}
function refKey(actor:any){return`${actor.siteId}@${actor.ordinal}`;}
