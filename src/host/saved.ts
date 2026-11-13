import fs from 'node:fs/promises';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import { z } from 'zod';
import { compile } from '../core/compile.js';

const argument = z.object({ type: z.enum(['string','number','boolean','json']), description: z.string().optional(), required: z.boolean().optional(), default: z.unknown().optional() }).strict();
const metadata = z.object({ description: z.string().min(1), whenToUse: z.string().optional(), args: z.record(z.string(), argument).optional() }).strict();
export type SavedMeta = z.infer<typeof metadata>;
export type Scope = 'project' | 'global';
export function parseDefinition(text: string) {
  const lines = text.split('\n');
  let first = 0; while(first<lines.length && !lines[first].trim())first++;
  if(lines[first]?.trim()!=='/* zcode-workflow')throw new Error('Missing workflow metadata block');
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
export class SavedWorkflows {
  constructor(readonly userHome:string){}
  private name(name:string){if(!/^[A-Za-z0-9_.-]{1,64}$/.test(name)||name==='.'||name==='..'||/[. ]$/.test(name)||/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(name))throw new Error('Invalid workflow name');return name;}
  directory(cwd:string,scope:Scope){if(scope!=='project'&&scope!=='global')throw new Error('Invalid scope');return path.join(scope==='project'?cwd:this.userHome,...(scope==='project'?['.dsh','workflows']:['workflows']));}
  async list(cwd:string){
    const items:any[]=[];
    for(const scope of ['project','global'] as Scope[]){let files:string[]=[];try{files=await fs.readdir(this.directory(cwd,scope));}catch(e:any){if(e.code!=='ENOENT')throw e;}
      for(const file of files.filter(x=>x.endsWith('.dwf.ts')).sort()) {
        const name=file.slice(0,-7);try{const value=await this.get(cwd,name,scope);items.push({...value,script:undefined,hidden:scope==='global'&&items.some(x=>x.name===name&&x.scope==='project')});}
        catch(error){items.push({name,scope,error:String(error)});}
      }
    }return items;
  }
  async get(cwd:string,name:string,scope?:Scope){
    for(const current of scope?[scope]:['project','global'] as Scope[]){const file=path.join(this.directory(cwd,current),`${this.name(name)}.dwf.ts`);try{const text=await fs.readFile(file,'utf8');return{name,scope:current,path:file,...parseDefinition(text)};}catch(error:any){if(error.code!=='ENOENT')throw error;}}
    throw new Error(`Saved workflow ${name} does not exist`);
  }
  async save(cwd:string,name:string,scope:Scope,meta:SavedMeta,script:string,overwrite=false){
    compile(script);meta=metadata.parse(meta);const dir=this.directory(cwd,scope);await fs.mkdir(dir,{recursive:true});
    const file=path.join(dir,`${this.name(name)}.dwf.ts`);
    const text=`/* zcode-workflow\n${stringify(meta)}*/\n${script}`;
    if(!overwrite)await fs.writeFile(file,text,{flag:'wx'});else {await fs.writeFile(`${file}.tmp`,text);await fs.rename(`${file}.tmp`,file);}
    return this.get(cwd,name,scope);
  }
  async delete(cwd:string,name:string,scope:Scope){const file=path.join(this.directory(cwd,scope),`${this.name(name)}.dwf.ts`);await fs.unlink(file);return{deleted:true};}
}
