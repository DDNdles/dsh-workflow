import fs from 'node:fs/promises';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import { z } from 'zod';
import { analyze, type Diagnostic } from '../core/compile.js';

const argument = z.object({ type: z.enum(['string','number','boolean','json']), description: z.string().optional(), required: z.boolean().optional(), default: z.unknown().optional() }).strict();
const metadata = z.object({ description: z.string().min(1), whenToUse: z.string().optional(), args: z.record(z.string(), argument).optional() }).strict();
export type SavedMeta = z.infer<typeof metadata>;
export type Scope = 'project' | 'global';

/** 保存定义文件的元数据块开头。官方 `SAVED_WORKFLOW_SENTINEL` 的逐字值。 */
export const SAVED_WORKFLOW_SENTINEL = '/* zcode-workflow';

/** 一条不可读的定义文件：`path` 是文件落点（相对工作区），`reason` 是读/解析失败的原因。 */
export interface SavedWorkflowInvalid { path: string; reason: string }
/**
 * 保存时的遮蔽事实。**官方 `SavedWorkflowShadowingSchema` 的逐字枚举**（保存入参的
 * `shadowing` 字段就是它）：`hides_global` = 这次保存的是项目档，它会在本项目里遮蔽同名的
 * 全局档；`hidden_by_project` = 这次保存的是全局档，本项目已有同名项目档会遮蔽它。
 */
export const SAVED_WORKFLOW_SHADOWING = ['hides_global', 'hidden_by_project'] as const;
export type SavedWorkflowShadowing = (typeof SAVED_WORKFLOW_SHADOWING)[number];
/** 列表里的遮蔽说明（UI-only）：哪条全局定义被哪个项目文件遮蔽。不是官方 `shadowing` 字段。 */
export interface SavedWorkflowShadowedEntry { name: string; scope: Scope; path: string; shadowedBy: string }
export interface SavedWorkflowEntry {
  name: string;
  description: string;
  whenToUse?: string;
  args?: SavedMeta['args'];
  scope: Scope;
  path: string;
}
export interface SavedWorkflowList {
  workflows: SavedWorkflowEntry[];
  invalid?: SavedWorkflowInvalid[];
  /** 只给 RPC/UI 的遮蔽事实；模型面的 ListSavedWorkflows 投影会剥掉它。 */
  shadowed?: SavedWorkflowShadowedEntry[];
}

export function parseDefinition(text: string) {
  const lines = text.split('\n');
  let first = 0; while(first<lines.length && !lines[first].trim())first++;
  if(lines[first]?.trim()!==SAVED_WORKFLOW_SENTINEL)throw new Error('Missing workflow metadata block');
  let end=first+1;while(end<lines.length&&lines[end].trim()!=='*/')end++;
  if(end===lines.length)throw new Error('Unterminated workflow metadata block');
  return { meta: metadata.parse(parse(lines.slice(first+1,end).join('\n'))), script: lines.slice(end+1).join('\n'), bodyLineOffset:end+1 };
}
export function resolveArguments(meta: SavedMeta, input: Record<string,unknown>={}) {
  const declared=meta.args??{};const args:Record<string,unknown>={};const errors=[];
  for(const key of Object.keys(input))if(!Object.hasOwn(declared,key))errors.push(`Unknown argument ${key}`);
  for(const[key,spec]of Object.entries(declared)) {
    const value=Object.hasOwn(input,key)?input[key]:spec.default;
    if(value===undefined){if(spec.required)errors.push(`Missing argument ${key}`);continue;}
    if(spec.type!=='json'&&(typeof value!==spec.type||(spec.type==='number'&&!Number.isFinite(value))))errors.push(`Invalid ${spec.type} argument ${key}`);
    else args[key]=value;
  }
  if(errors.length)throw new Error(errors.join('\n'));
  return args;
}

/** `target` 是否落在 `root` 内（含 `root` 自身）。两侧都应已 realpath。 */
export function isPathInside(root: string, target: string): boolean {
  const relation = path.relative(root, target);
  return relation === '' || (relation !== '..' && !relation.startsWith(`..${path.sep}`) && !path.isAbsolute(relation));
}

/**
 * realpath 复核：符号链接指向工作区外的保存定义**不读也不删**。
 * 判据与 `World.local` 相同：解析后的真实路径必须仍在目录之内。
 */
export function assertContained(root: string, target: string): void {
  if (!isPathInside(root, target)) throw new Error('Saved workflow path escapes its directory');
}

export class SavedWorkflows {
  constructor(readonly userHome:string){}
  private name(name:string){if(!/^[A-Za-z0-9_.-]{1,64}$/.test(name)||name==='.'||name==='..'||/[. ]$/.test(name)||/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(name))throw new Error('Invalid workflow name');return name;}
  directory(cwd:string,scope:Scope){if(scope!=='project'&&scope!=='global')throw new Error('Invalid scope');return path.join(scope==='project'?cwd:this.userHome,...(scope==='project'?['.dsh','workflows']:['workflows']));}
  path(cwd:string,name:string,scope:Scope){return path.join(this.directory(cwd,scope),`${this.name(name)}.dwf.ts`);}

  /**
   * 读一个已存在的定义。先 realpath 目录、再 realpath 文件，两级 ENOENT 都当「不存在」；
   * 包含检查的根是**工作区根**（project）或 **home 根**（global），不是 `.dsh/workflows`
   * 本身——否则一条指向工作区外的目录软链会把整棵子树合法化。软链越界时抛错（不静默跳过
   * ——那是可能的攻击面）。
   */
  private async read(cwd:string,name:string,scope:Scope){
    const directory=this.directory(cwd,scope);const file=path.join(directory,`${this.name(name)}.dwf.ts`);
    let realFile:string;
    try{await fs.realpath(directory);}catch(error:any){if(error.code==='ENOENT')return undefined;throw error;}
    try{realFile=await fs.realpath(file);}catch(error:any){if(error.code==='ENOENT')return undefined;throw error;}
    assertContained(await this.containmentRoot(cwd,scope),realFile);
    const text=await fs.readFile(realFile,'utf8');
    return{path:realFile,text};
  }

  /** 包含检查的根：项目定义不得离开工作区，全局定义不得离开 home。 */
  private async containmentRoot(cwd:string,scope:Scope):Promise<string>{
    return fs.realpath(scope==='project'?cwd:this.userHome);
  }

  async list(cwd:string):Promise<SavedWorkflowList>{
    const workflows:SavedWorkflowEntry[]=[];const invalid:SavedWorkflowInvalid[]=[];const shadowed:SavedWorkflowShadowedEntry[]=[];
    const projectNames=new Set<string>();
    for(const scope of ['project','global'] as Scope[]){
      let files:string[]=[];const directory=this.directory(cwd,scope);
      try{files=await fs.readdir(directory);}catch(error:any){if(error.code!=='ENOENT')throw error;}
      for(const file of files.filter(x=>x.endsWith('.dwf.ts')).sort()){
        const name=file.slice(0,-7);
        try{
          const value=await this.get(cwd,name,scope);
          workflows.push({name,description:value.meta.description,...(value.meta.whenToUse===undefined?{}:{whenToUse:value.meta.whenToUse}),...(value.meta.args===undefined?{}:{args:value.meta.args}),scope,path:value.path});
          if(scope==='project')projectNames.add(name);
        }catch(error){
          invalid.push({path:path.join(directory,file),reason:error instanceof Error?error.message:String(error)});
        }
      }
    }
    for(const entry of workflows){
      if(entry.scope!=='global'||!projectNames.has(entry.name))continue;
      const project=workflows.find(candidate=>candidate.scope==='project'&&candidate.name===entry.name);
      shadowed.push({name:entry.name,scope:'global',path:entry.path,shadowedBy:project?.path??entry.path});
    }
    return{workflows,...(invalid.length?{invalid}:{}),...(shadowed.length?{shadowed}:{})};
  }

  async get(cwd:string,name:string,scope?:Scope){
    for(const current of scope?[scope]:['project','global'] as Scope[]){const read=await this.read(cwd,name,current);if(read!==undefined)return{name,scope:current,path:read.path,...parseDefinition(read.text)};}
    throw new Error(`Saved workflow ${name} does not exist`);
  }

  /**
   * 落盘前的事实：写到哪个文件、目标是否已存在（这次批准的是一次覆盖），以及另一档是否有
   * 同名定义。确认窗与 handler 读同一份，避免「批准的是 A、写的是 B」。
   */
  async plan(cwd:string,name:string,scope:Scope){
    const file=this.path(cwd,name,scope);const directory=this.directory(cwd,scope);
    const existing=await this.read(cwd,name,scope);
    const shadowing=await this.shadowing(cwd,name,scope);
    return{path:file,directory,overwrite:existing!==undefined,...(shadowing===undefined?{}:{shadowing})};
  }

  /**
   * 另一档的同名定义 → 官方 `shadowing` 枚举。项目档遮蔽全局档是 `hides_global`；
   * 全局档被项目档遮蔽是 `hidden_by_project`。读另一档失败（如越界软链）按「没有同名」处理。
   */
  private async shadowing(cwd:string,name:string,scope:Scope):Promise<SavedWorkflowShadowing|undefined>{
    const other:Scope=scope==='project'?'global':'project';
    const read=await this.read(cwd,name,other).catch(()=>undefined);
    if(read===undefined)return undefined;
    return scope==='project'?'hides_global':'hidden_by_project';
  }

  /**
   * mkdir 之前先确认最近的已存在祖先解析后仍在根内。`recursive:true` 会替我们在软链指向的
   * 工作区外建出目录——那已经是一次越界写，不能等文件落盘后再发现。
   */
  private async assertDirectoryWithin(root:string,directory:string):Promise<void>{
    let probe=directory;
    for(;;){
      try{assertContained(root,await fs.realpath(probe));return;}
      catch(error:any){
        if(error?.code!=='ENOENT')throw error;
        const parent=path.dirname(probe);
        if(parent===probe)throw error;
        probe=parent;
      }
    }
  }

  /**
   * 写定义。**只写盘**：编译/分析由调用方在确认窗之前完成（保存路径不解析模型绑定）。
   * `meta` 由本次调用的字段决定，行前的 sentinel 块由这里生成。
   */
  async save(cwd:string,name:string,scope:Scope,meta:SavedMeta,script:string,overwrite=false){
    meta=metadata.parse(meta);const safeName=this.name(name);
    const dir=this.directory(cwd,scope);const root=await this.containmentRoot(cwd,scope);
    // 目录（或其最近的已存在祖先）先复核，再 mkdir；写完再复核目标文件。
    // 顺序不能反：目标文件尚不存在时 realpath(file) 只会 ENOENT，先写盘就等于先越界。
    await this.assertDirectoryWithin(root,dir);
    await fs.mkdir(dir,{recursive:true});
    const realDir=await fs.realpath(dir);
    assertContained(root,realDir);
    const file=path.join(realDir,`${safeName}.dwf.ts`);
    const existed=await this.read(cwd,name,scope);
    if(existed!==undefined&&!overwrite)throw new Error(`Saved workflow ${name} already exists; approve an overwrite first`);
    if(existed!==undefined)assertContained(root,existed.path);
    const text=`${SAVED_WORKFLOW_SENTINEL}\n${stringify(meta)}*/\n${script}`;
    if(!existed)await fs.writeFile(file,text,{encoding:'utf8',flag:'wx'});
    else{await fs.writeFile(`${file}.tmp`,text,{encoding:'utf8'});await fs.rename(`${file}.tmp`,file);}
    const written=await fs.realpath(file);
    assertContained(root,written);
    return{name,scope,path:written,overwritten:existed!==undefined};
  }

  async delete(cwd:string,name:string,scope:Scope){
    const directory=this.directory(cwd,scope);const file=this.path(cwd,name,scope);
    let realFile:string;
    try{await fs.realpath(directory);realFile=await fs.realpath(file);}
    catch(error:any){if(error.code==='ENOENT')throw new Error(`Saved workflow ${name} does not exist`);throw error;}
    assertContained(await this.containmentRoot(cwd,scope),realFile);
    await fs.unlink(realFile);
    return{deleted:true};
  }
}

/**
 * 只做分析、不解析模型绑定：保存路径的类型检查（官方 SaveWorkflow 的行为）。
 * 与分析器同源，只是这里不把诊断变成异常。
 */
export function analyzeSavedScript(script:string):{ok:boolean;diagnostics:Diagnostic[]}{
  const result=analyze(script);
  return{ok:result.ok,diagnostics:result.diagnostics};
}
