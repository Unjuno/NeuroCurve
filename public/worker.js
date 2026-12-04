import {runBenchmark,runSuite} from './core/training.js';
import {createExperimentSpec,validateExperimentSpec} from './core/experiment.js';
import {probeWebGPU,preflightGpuTraining,trainOneGpu} from './core/webgpu.js';
import {loadDataset,makeDataset} from './core/data.js';
import {preflightGpuSuite} from './core/gpu-preflight-plan.js';
import {analyze,ENGINE} from './core/activation.js';

self.onmessage=async({data})=>{
 if(data.type!=='start')return;
 let gpu=null;
 try{
  const experiment=data.experiment?validateExperimentSpec(data.experiment):createExperimentSpec(data.definition,data);
  const {scope,dataset,mode,backend:preference}=experiment.selection;
  const definition=experiment.definition;
  if(preference!=='cpu'){
   self.postMessage({type:'probe-start',backend:preference});
   gpu=await probeWebGPU(self);
   if(gpu.available){
    const refs=['relu','swish','gelu'].map(name=>({schema:1,engine:ENGINE,kind:'preset',name,domain:[-100,100]}));
    try{
     await preflightGpuSuite({
      scope,dataset,loadDataset,
      verify:dimensions=>preflightGpuTraining(gpu.device,[definition,...refs],dimensions,64),
      notify:event=>self.postMessage(event)
     });
    }catch(error){try{gpu.device.destroy();}catch{}gpu={available:false,reason:'複数課題のGPU互換性検査に失敗: '+String(error.message??error)};}
   }
   if(!gpu.available && preference==='webgpu')throw new Error(gpu.reason+' CPUモードか自動選択に切り替えてください。');
  }
  const effective=gpu?.available?'webgpu-compute':'native-js-cpu';
  self.postMessage({type:'backend',selected:preference,effective,reason:gpu?.available?'WebGPUコンピュート演算と学習カーネルを検証しました。':gpu?.reason??'CPUを選択しました。',dtype:gpu?.available?'float32':'float64'});
  const runner=gpu?.available?trainOneGpu:null;
  const result=scope!=='single'?await runSuite(definition,scope,mode,e=>self.postMessage(e),()=>false,runner,gpu?.available?gpu.device:null):await runBenchmark(definition,dataset,mode,e=>self.postMessage(e),()=>false,null,runner,gpu?.available?gpu.device:null);
  result.experiment=experiment;
  result.backendSelection={requested:preference,effective,gpuVerified:!!gpu?.available,fallbackReason:!gpu?.available?gpu?.reason??null:null};
  self.postMessage({type:'complete',result});
 }catch(error){self.postMessage({type:'error',message:String(error.message??error)});}
 finally{try{gpu?.device?.destroy();}catch{}}
};
