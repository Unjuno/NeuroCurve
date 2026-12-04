import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultDefinition} from '../public/core/activation.js';
import {createExperimentSpec,validateExperimentSpec,auditExperimentCompletion} from '../public/core/experiment.js';
import {scoreSuite} from '../public/core/suite.js';
import {runBenchmark} from '../public/core/training.js';
import {readFileSync} from 'node:fs';

const names=['Custom','ReLU','Swish','GELU'];
const options={scope:'single',dataset:'moons',mode:'quick',backend:'cpu'};
const spec=()=>createExperimentSpec(defaultDefinition(),options);
const settings={steps:150,seeds:[17],hidden:[32,32],batch:64,optimizer:'Adam',learningRate:.001};
function report(experiment,task){
 const metricName=['wave','chirp'].includes(task.id)?'RMSE':'Accuracy';
 return {version:1,definition:structuredClone(experiment.definition),dataset:task.id,datasetVersion:task.version,
  mode:experiment.selection.mode,settings:structuredClone(settings),
  runs:names.map(name=>({name,seed:17,failed:false,backend:'native-js-cpu',dtype:'float64',
   metricName,test:{metric:metricName==='RMSE'?.25:.84},
   config:{steps:150,batch:64,hidden:[32,32],learningRate:.001,optimizer:'Adam'}}))};
}
function completed(experiment){
 const backendSelection={requested:experiment.selection.backend,effective:'native-js-cpu',gpuVerified:false};
 const reports=experiment.tasks.map(task=>report(experiment,task));
 return experiment.selection.scope==='single'?
  {...reports[0],experiment:structuredClone(experiment),backendSelection}:
  {version:2,kind:'suite',suiteId:experiment.selection.scope+'-v1',definition:structuredClone(experiment.definition),
   mode:experiment.selection.mode,reports,score:scoreSuite(reports,experiment.selection.scope),
   experiment:structuredClone(experiment),backendSelection};
}
test('experiment is a deeply immutable detached input snapshot',()=>{
 const d=defaultDefinition(),p=createExperimentSpec(d,options);
 d.params.depth=.5; assert.notEqual(p.definition.params.depth,d.params.depth);
 assert.ok(Object.isFrozen(p.definition.params));assert.ok(Object.isFrozen(p.tasks[0]));
 assert.deepEqual(validateExperimentSpec(JSON.parse(JSON.stringify(p))),p);
});
test('suite normalizes away irrelevant dataset selection and pins dataset versions and digests',()=>{
 const a=createExperimentSpec(defaultDefinition(),{...options,scope:'core'});
 const b=createExperimentSpec(defaultDefinition(),{...options,scope:'core',dataset:'digits'});
 assert.deepEqual(a,b);assert.equal(a.selection.dataset,null);assert.equal(a.tasks.length,6);
 assert.match(a.tasks.find(t=>t.id==='digits').sha256,/^[a-f0-9]{64}$/);
 assert.equal(a.tasks.find(t=>t.id==='moons').version,'synthetic-v1');
});
test('unrecognized scope, backend, mode or incompatible plan is rejected',()=>{
 for(const [field,value] of [['scope','unknown'],['mode','custom'],['backend','other'],['dataset','unknown']])
  assert.throws(()=>createExperimentSpec(defaultDefinition(),{...options,[field]:value}));
 const edited=structuredClone(spec());edited.tasks[0].version='future';assert.throws(()=>validateExperimentSpec(edited));
});
test('completion identity is checked against the requested curve and task',()=>{
 const p=spec(),r=completed(p);assert.equal(auditExperimentCompletion(p,r).complete,true);
 for(const change of [x=>x.definition.params.depth=.4,x=>x.dataset='xor',x=>x.datasetVersion='wrong',
  x=>x.mode='full',x=>x.experiment.definition.params.depth=.4,
  x=>x.backendSelection.requested='auto',x=>x.backendSelection.effective='webgpu-compute']){
  const bad=structuredClone(r);change(bad);assert.equal(auditExperimentCompletion(p,bad).matched,false);
 }
});
test('suite rejects a foreign curve in a child report, wrong task ordering, duplicates or wrong dataset version',()=>{
 const p=createExperimentSpec(defaultDefinition(),{...options,scope:'core'}),r=completed(p);
 for(const change of [x=>x.reports[0].definition.params.depth=.4,x=>x.reports[0].datasetVersion='other',
  x=>x.reports[1]=x.reports[0],x=>x.reports.reverse(),x=>x.reports.pop()]){
  const bad=structuredClone(r);change(bad);assert.equal(auditExperimentCompletion(p,bad).matched,false);
 }
});
test('suite score is derived again from the actual reports, not trusted from a completion message',()=>{
 const p=createExperimentSpec(defaultDefinition(),{...options,scope:'core'}),r=completed(p);
 const original=r.score.overall;r.score.overall=99;
 const a=auditExperimentCompletion(p,r);
 assert.equal(a.matched,true);assert.equal(a.complete,true);assert.equal(a.score.overall,original);
 assert.notEqual(a.score.overall,99);
});
test('a valid same-experiment failure is partial, never a completed result',()=>{
 const p=createExperimentSpec(defaultDefinition(),{...options,scope:'core'}),r=completed(p);
 r.reports[0]={dataset:'moons',mode:'quick',datasetVersion:'unavailable',runs:[],error:'load error'};
 const a=auditExperimentCompletion(p,r);
 assert.equal(a.matched,true);assert.equal(a.complete,false);assert.equal(a.score.overall,null);
});
test('actual CPU single-task learning can pass the immutable experiment contract',async()=>{
 const p=spec();
 const result=await runBenchmark(p.definition,'moons','quick');
 const audit=auditExperimentCompletion(p,{...result,experiment:p,
  backendSelection:{requested:'cpu',effective:'native-js-cpu',gpuVerified:false}});
 assert.equal(audit.matched,true,JSON.stringify(audit.reasons));assert.equal(audit.complete,true);
});
test('app and Worker both use the contract; experiment file controls are present',()=>{
 const app=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
 const worker=readFileSync(new URL('../public/worker.js',import.meta.url),'utf8');
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 assert.match(app,/auditExperimentCompletion\(experiment,e\.result\)/);
 assert.match(worker,/createExperimentSpec\(/);
 assert.match(html,/id="export-experiment-plan"/);
 assert.match(html,/id="import-experiment-plan"/);
});
