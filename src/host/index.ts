import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Schema from '@deepseek-ai/schemastery';
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { FACADE_DTS } from '@zcode/dynamic-workflow';
import { parse as parseYaml } from 'yaml';
import { WorkflowService } from './service.js';

export const name='dsh-workflow';
export const inject=['agents','subagents','sessionPersistence','sessionQuery','ptcRuntime','sandboxPolicy','sandbox','subprocess','workingDirectory','fs','tools','skills','commands','llm','connection'];
export const Config=Schema.object({dataDir:Schema.string().default('')});
const jsonOutput={schema:{},render:(_args:unknown,value:unknown)=>[{type:'text',text:JSON.stringify(value,null,2)}]};

export async function apply(ctx:any,config:{dataDir?:string}={}){
  const home=config.dataDir||resolveDshHome();
  const service=new WorkflowService(ctx,home);
  ctx.effect(()=>ctx.subagents.registerProvider(service.backend));
  ctx.effect(()=>()=>service.close());
  const loaded=new Set<string>();
  ctx.on('tools/result',(exec:any,result:any)=>{if(exec.name==='skill'&&exec.arguments?.name==='dynamic-workflows'&&!result.isError&&exec.agent)loaded.add(exec.agent.id);});
  const base=fileURLToPath(new URL('../../',import.meta.url));
  const skill=await fs.readFile(path.join(base,'skills/dynamic-workflows/SKILL.md'),'utf8');
  const end=skill.indexOf('\n---',4);const front=parseYaml(skill.slice(4,end));
  const skillBody=`${skill.slice(end+4)}\n\n## DSH host facade\n\n\`\`\`typescript\n${FACADE_DTS}\n\`\`\`\n\nThis workflow runs inside DeepSeek Harness. Saved definitions use .dsh/workflows. Use skill({name:"dynamic-workflows"}) before writing scripts. The main agent must remain available for workflow notifications, questions and holes.`;
  ctx.effect(()=>ctx.skills.register({name:'dynamic-workflows',description:front.description,content:skillBody,resourceBase:{kind:'directory',path:path.join(base,'skills/dynamic-workflows')}}));
  const register=(toolName:string,description:string,properties:Record<string,unknown>,required:string[],operation:(args:any,exec:any)=>Promise<unknown>|unknown,gate=false)=>ctx.effect(()=>ctx.tools.register({name:toolName,description,parameters:{type:'object',properties,required,additionalProperties:false},output:jsonOutput,async execute(args:any,exec:any){if(!exec.agent)throw new Error('Workflow tools require a live DSH session');if(gate&&!loaded.has(exec.agent.id))throw new Error('Load the dynamic-workflows skill before authoring a workflow.');return operation(args,exec);}}));
  const string={type:'string'};
  const run={run_id:{type:'string'}};
  const source={name:string,script:string,path:string,saved:{type:'object',properties:{name:string,scope:{enum:['project','global']},args:{type:'object'}},required:['name'],additionalProperties:false},args:{type:'object'},max_concurrency:{type:'integer',minimum:1},subagent_model:string};
  register('CreateWorkflow','Compile and launch a typed TypeScript workflow. Loads a user confirmation with the complete timeline and source. Returns immediately; follow workflow notifications.',source,[],(args,exec)=>service.create(exec.agent,args,exec.signal,String(exec.callId)),true);
  register('AmendWorkflow','Amend a workflow, preserving matched predecessor results. A live concurrency-only change is applied in place.',{...run,...source},['run_id'],(args,exec)=>service.amend(exec.agent,args,exec.signal),true);
  register('FillWorkflowHole','Fill a typed hole in an active workflow after inspecting its results.',{...run,name:string,body:string},['run_id','name','body'],(args,exec)=>service.fill(exec.agent,args.run_id,args.name,args.body,exec.signal),true);
  register('GetWorkflowRun','Read one workflow run, steps, reports, artifacts, questions and usage.',run,['run_id'],(args,exec)=>service.snapshot(exec.agent.id,args.run_id));
  register('ListWorkflowRuns','List workflow runs belonging to this conversation.',{},[],(_args,exec)=>service.list(exec.agent.id));
  register('GetWorkflowRunRoster','Read the actor roster of a workflow run.',run,['run_id'],(args,exec)=>service.snapshot(exec.agent.id,args.run_id).actors);
  register('StopWorkflowRun','Stop a workflow run and its owned actors.',run,['run_id'],(args,exec)=>service.stop(exec.agent.id,args.run_id,'model'));
  register('ResumeWorkflowRun','Resume an interrupted or stopped run from its durable journal.',run,['run_id'],(args,exec)=>service.resume(exec.agent,args.run_id,exec.signal));
  register('ResolveWorkflowQuestion','Answer an escalation from a workflow subagent.',{question_id:string,answer:string},['question_id','answer'],(args,exec)=>service.answer(exec.agent.id,args.question_id,args.answer));
  register('ListSavedWorkflows','List project and global saved definitions, including shadowed or invalid entries.',{},[],async(_args,exec)=>service.saved.list(await service.cwd(exec.agent)));
  register('SaveWorkflow','Save a checked workflow definition. The user reviews the source before it is written.',{name:string,script:string,scope:{enum:['project','global']},description:string,whenToUse:string,args:{type:'object'},overwrite:{type:'boolean'}},['name','script','description'],async(args,exec)=>{
    const prepared=await service.prepare(exec.agent,{script:args.script,name:args.name});
    await service.authorize(exec.agent.id,{...args,operation:'save'},prepared,exec.signal);
    return service.saved.save(await service.cwd(exec.agent),args.name,args.scope??'project',{description:args.description,...(args.whenToUse?{whenToUse:args.whenToUse}:{}),...(args.args?{args:args.args}:{})},args.script,args.overwrite??false);
  },true);
  register('EvalWorkflowSnippet','Evaluate a workflow fragment with workspace reads and plain logic. Agents, reports, artifacts, phases and holes are unavailable.',{script:string},['script'],async(args,exec)=>service.snippet(exec.agent,args.script,exec.signal),true);
  ctx.effect(()=>ctx.commands.register({name:'workflow',description:'Design and launch a typed workflow',input:{hint:'<instructions>'},handler:async({agent,rawInput}:any)=>{
    if(!rawInput.trim())return{kind:'success',text:'Open Workflows from the sidebar.'};
    await agent.followup(createUserMessage({content:[{type:'text',text:`Use skill({name:"dynamic-workflows"}), decide the subagent topology, write a TypeScript script and call CreateWorkflow for this request:\n${rawInput.trim()}\nDo not use the legacy workflow tool. Wait for the user confirmation and handle run notifications.`}]}));
    return{kind:'success'};
  }}));
  ctx.effect(()=>ctx.connection.rpc.handle('/dsh-workflow',async(endpoint:string,payload:any,signal:AbortSignal,peer:any)=>{
    try{
      if(!peer||peer.principal?.kind!=='owner')throw new Error('Workflow UI requires an authenticated owner');
      if(['approve','create','runSaved','stop','resume','amend','fill','answer','save','delete'].includes(endpoint)&&peer.interactions!=='answer')throw new Error('Peer cannot change workflows');
      const owner=String(payload?.sessionId??'');const parent=service.parent(owner);let value;
      switch(endpoint){
        case'list':value=service.list(owner);break;
        case'get':value=service.snapshot(owner,payload.runId);break;
        case'wait':value=await service.wait(payload.cursor,signal);break;
        case'approve':value=service.approve(owner,payload.id,payload.decision,payload.feedback);break;
        case'create':value=await service.create(parent,payload.input,signal);break;
        case'runSaved':value=await service.create(parent,{saved:{name:payload.name,scope:payload.scope,args:payload.args},max_concurrency:payload.maxConcurrency,subagent_model:payload.model},signal,undefined,true);break;
        case'stop':value=await service.stop(owner,payload.runId);break;
        case'resume':value=await service.resume(parent,payload.runId,signal,true);break;
        case'amend':value=await service.amend(parent,{...payload.input,run_id:payload.runId},signal,true);break;
        case'fill':value=await service.fill(parent,payload.runId,payload.name,payload.body,signal,true);break;
        case'answer':value=service.answer(owner,payload.id,payload.answer);break;
        case'saved':value=await service.saved.list(await service.cwd(parent));break;
        case'savedGet':value=await service.saved.get(await service.cwd(parent),payload.name,payload.scope);break;
        case'save':value=await service.saved.save(await service.cwd(parent),payload.name,payload.scope,payload.meta,payload.script,payload.overwrite);break;
        case'delete':value=await service.saved.delete(await service.cwd(parent),payload.name,payload.scope);break;
        case'models':value=await service.models();break;
        case'artifact':value=await service.artifact(owner,payload.runId,payload.id,payload.version);break;
        case'transcript':value=await service.transcript(owner,payload.runId,payload.actorId);break;
        default:throw new Error('Unknown workflow operation');
      }return{ok:true,value};
    }catch(error){return{ok:false,error:{code:'workflow/error',message:error instanceof Error?error.message:String(error),details:{}}};}
  }));
  return service;
}
