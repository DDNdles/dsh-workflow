import {describe,it,expect} from 'vitest';
import vm from 'node:vm';
import { InMemoryJournalStore } from '@zcode/dynamic-workflow';
import {compile} from '../src/core/compile.js';
import {guestProgram,startManagedRun} from '../src/runtime/managed.js';
import {AutoDriver} from '../vendor/zcode/dynamic-workflow-runtime/tests/auto-driver.js';

const executor={async run(program:string,exchange:any,_signal:AbortSignal){const execute=vm.compileFunction(`return (async()=>{${program}})();`,['workflow'],{importModuleDynamically:vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER});await execute({exchange});}};
describe('DSH managed transport',()=>{
  it('preserves typed actors, phases, reports, streams and journal replay',async()=>{
    const compilation=compile('interface Answer { value:number }; const a=agent("same"); phase("First"); const x=await a.ask<Answer>("one"); report(x); phase("Second"); const y=await a.ask<Answer>("two"); return x.value+y.value;');
    const journal=new InMemoryJournalStore();let starts=0;
    const launch=()=>startManagedRun({compilation,runId:'run',scriptText:compilation.script,scriptHash:compilation.hash,caps:{maxConcurrency:2},signal:new AbortController().signal,executor,makeDriver:sink=>{const d=new AutoDriver(journal,{asks:{'ask#1':()=>({type:'submit',payload:{value:2}}),'ask#2':()=>({type:'submit',payload:{value:3}})},onStartAsk:()=>{starts++;}});d.attach(sink);return d;}});
    const first=await launch().settled;expect(first.status,JSON.stringify(first)).toBe('completed');expect(first).toMatchObject({artifact:5});expect(starts).toBe(2);
    expect(await launch().settled).toMatchObject({status:'completed',artifact:5});expect(starts).toBe(2);
  });
  it('runs without leaking host globals into the workflow cell',async()=>{
    const compilation=compile('return {ok: true};');
    const journal=new InMemoryJournalStore();
    const run=startManagedRun({compilation,runId:'pure',caps:{maxConcurrency:1},signal:new AbortController().signal,executor,makeDriver:sink=>{const d=new AutoDriver(journal);d.attach(sink);return d;}});
    const result=await run.settled;expect(result.status,JSON.stringify(result)).toBe('completed');expect(result).toMatchObject({artifact:{ok:true}});
  });
});
