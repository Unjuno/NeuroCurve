/**
 * Immutable experimental inputs, separate from run state and derived results.
 * This is local consistency checking, not independent attestation of training.
 */
import {validateDefinition} from './activation.js';
import {DATASET_VERSIONS,FILE_DATASETS,GENERATION_SEED,SPLIT_SEED} from './data.js';
import {PROTOCOL_MODES,PROTOCOL_NAMES,PROTOCOL_HIDDEN,PROTOCOL_BATCH,PROTOCOL_LR,inspectBenchmarkProtocol} from './benchmark-protocol.js';
import {SUITES,DATASET_TASK,scoreSuite} from './suite.js';

function freezeTree(value){
 if(value&&typeof value==='object'){
  for(const child of Object.values(value))freezeTree(child);
  Object.freeze(value);
 }
 return value;
}
function canonical(value){
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
 if(value!==null&&typeof value==='object')
  return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}';
 return JSON.stringify(value);
}
const sameJSON=(a,b)=>canonical(a)===canonical(b);
function sameDefinition(a,b){
 try{return sameJSON(validateDefinition(a),validateDefinition(b));}
 catch{return false;}
}

export function createExperimentSpec(definition,{scope='single',dataset='moons',mode='quick',backend='auto'}={}){
 if(!['single','core','extended'].includes(scope))throw Error('未対応の評価範囲です。');
 if(!Object.hasOwn(PROTOCOL_MODES,mode))throw Error('未対応の評価モードです。');
 if(!['cpu','webgpu','auto'].includes(backend))throw Error('未対応の演算デバイスです。');
 if(scope==='single'&&!Object.hasOwn(DATASET_VERSIONS,dataset))throw Error('未対応の評価課題です。');
 const policy=PROTOCOL_MODES[mode];
 const taskIds=scope==='single'?[dataset]:SUITES[scope].tasks;
 return freezeTree({
  schema:1,
  protocol:{id:'neurocurve-benchmark-v1',steps:policy.steps,seeds:[...policy.seeds],
   activations:[...PROTOCOL_NAMES],hidden:[...PROTOCOL_HIDDEN],batch:PROTOCOL_BATCH,
   optimizer:'Adam',learningRate:PROTOCOL_LR},
  definition:validateDefinition(definition),
  selection:{scope,dataset:scope==='single'?dataset:null,mode,backend},
  tasks:taskIds.map(id=>({id,version:DATASET_VERSIONS[id],sha256:FILE_DATASETS[id]?.sha256??null,
   generationSeed:GENERATION_SEED,splitSeed:SPLIT_SEED}))
 });
}
export function validateExperimentSpec(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||!input.selection)
  throw Error('実験条件ファイルの形式が不正です。');
 const rebuilt=createExperimentSpec(input.definition,input.selection);
 if(!sameJSON(input,rebuilt))throw Error('実験条件・規約・データ版が一致しません。');
 return rebuilt;
}

/** Bind returned measurements to the inputs captured at start, not the current editor. */
export function auditExperimentCompletion(expected,result){
 const reject=reason=>({matched:false,complete:false,score:null,reasons:[reason]});
 try{
  const spec=validateExperimentSpec(expected);
  if(!result||!sameJSON(validateExperimentSpec(result.experiment),spec))
   return reject('実験条件の識別情報が一致しません。');
  const selection=spec.selection,suite=selection.scope!=='single';
  if(!sameDefinition(result.definition,spec.definition)||result.mode!==selection.mode)
   return reject('実行時の曲線または評価モードが一致しません。');
  if(suite?(result.kind!=='suite'||result.version!==2||result.suiteId!==SUITES[selection.scope].id):
    (result.kind==='suite'||result.version!==1))
   return reject('評価結果の形式または評価範囲が一致しません。');
  const b=result.backendSelection,backend=b?.effective;
  if(b?.requested!==selection.backend||!['native-js-cpu','webgpu-compute'].includes(backend)||
    b.gpuVerified!==(backend==='webgpu-compute')||
    (selection.backend==='cpu'&&backend!=='native-js-cpu')||
    (selection.backend==='webgpu'&&backend!=='webgpu-compute'))
   return reject('要求した演算デバイスと実行方式が一致しません。');
  const dtype=backend==='webgpu-compute'?'float32':'float64';
  const reports=suite?result.reports:[result];
  if(!Array.isArray(reports)||reports.length!==spec.tasks.length)
   return reject('評価課題の報告数が一致しません。');
  const reasons=[];
  for(let i=0;i<spec.tasks.length;i++){
   const task=spec.tasks[i],report=reports[i];
   if(!report||report.dataset!==task.id||report.mode!==selection.mode||!Array.isArray(report.runs))
    return reject('評価課題または実行順序が一致しません。');
   // runSuite emits this explicit failure record when it cannot load/run a task.
   if(suite&&report.datasetVersion==='unavailable'&&report.runs.length===0&&typeof report.error==='string'){
    reasons.push(task.id+': '+report.error.slice(0,145));continue;
   }
   if(report.datasetVersion!==task.version||!sameDefinition(report.definition,spec.definition))
    return reject('課題 '+task.id+' のデータ版または曲線が一致しません。');
   if(report.runs.some(run=>run?.failed===false&&(run.backend!==backend||run.dtype!==dtype)))
    return reject('課題 '+task.id+' の実行方式または数値精度が一致しません。');
   const audit=inspectBenchmarkProtocol(report,DATASET_TASK[task.id]);
   if(!audit.complete)reasons.push(task.id+': '+(audit.failures[0]??'実行不足'));
  }
  // Never trust a score field received from a worker; reconstruct from raw runs.
  const score=suite?scoreSuite(reports,selection.scope):null;
  const complete=reasons.length===0&&(!suite||score.complete);
  return {matched:true,complete,score,backend,dtype,reasons};
 }catch(error){return reject(String(error?.message??error));}
}
