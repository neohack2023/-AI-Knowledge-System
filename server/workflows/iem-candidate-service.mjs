import {compileIemDiagnosticManifest,executeIemDiagnosticBatch} from "./iem-multi-dispatch.mjs";
import {projectIemReceipt} from "./iem-planner.mjs";
const wf="internal-runtime-diagnostic";
const held=code=>({state:"BLOCKED",code});
export class IemCandidateService{
 constructor({manifests,runtime,store,history,loadContext,authorize,checkApproval,readHold}){
  if([loadContext,authorize,checkApproval,readHold].some(f=>typeof f!=="function"))throw Error("TRUSTED_PROVIDERS_REQUIRED");
  Object.assign(this,{manifests,runtime,store,history,loadContext,authorize,checkApproval,readHold});
 }
 durable(){return this.runtime.getBackendState().state==="DURABLE_AVAILABLE"&&this.history.getBackendState().state==="DURABLE_AVAILABLE"}
 async prepare(manifest){
  const c=compileIemDiagnosticManifest(manifest);if(c.state!=="READY")return c;
  if(!this.durable()||await this.readHold(c.manifest.scope_key)!==false)return held("SCOPE_HELD");
  const a=await this.authorize({batch_id:c.manifest.batch_id,scope_key:c.manifest.scope_key,digest:c.digest});
  if(a?.approved!==true||a.digest!==c.digest||a.scope_key!==c.manifest.scope_key||a.batch_id!==c.manifest.batch_id)return held("APPROVAL_REQUIRED");
  return this.manifests.create(c,a);
 }
 async status(scope,id){
  if(!this.durable())return held("HISTORY_UNAVAILABLE");
  const row=await this.manifests.read(scope,id);if(!row)return null;
  const ops=[];
  for(const m of row.compiled.members){
   const r=await this.store.get(m);
   let child=null,verified=false;
   if(r?.child_execution_id){
    const s=await this.history.getByExecutionId(r.child_execution_id);
    const e=s?.execution;
    if(e?.authority_state==="execution_truth"&&e.workflow_id===wf&&e.input?.iem_selection_id===m.selection_id&&e.execution_id===r.child_execution_id){
     child=projectIemReceipt(s,scope,m.source_execution_id);
     verified=!!child&&r.state==="COMPLETED"&&child.status==="COMPLETED"&&e.output?.diagnostic==="PASS";
    }
   }
   ops.push({id:m.id,parent_id:m.source_execution_id,selection_id:m.selection_id,state:r?.state??"NOT_STARTED",child,diagnostic_verified:verified});
  }
  const {compiled,...metadata}=row;
  return {...metadata,operations:ops,verified_count:ops.filter(o=>o.diagnostic_verified).length,observed_at:new Date().toISOString()};
 }
 async cancel(scope,id){
  if(!this.durable())return held("HISTORY_UNAVAILABLE");
  const row=await this.manifests.cancel(scope,id);if(!row)return null;
  // Sticky batch hold is observed before spawn/start/advance by the dispatcher.
  // Never report terminal cancellation while an operation remains unresolved.
  return this.status(scope,id);
 }
 async execute(scope,id){
  if(!this.durable())return held("HISTORY_UNAVAILABLE");
  const row=await this.manifests.read(scope,id);if(!row)return held("MANIFEST_NOT_FOUND");
  if(row.state!=="READY")return this.status(scope,id);
  const binding={batch_id:id,scope_key:scope,digest:row.digest,approval_ref:row.approval_ref};
  const authorized=async()=>await this.checkApproval(binding)===true;
  if(!await authorized()||await this.readHold(scope)!==false)return held("APPROVAL_OR_HOLD");
  const claim=await this.manifests.claim(scope,id,row.digest);
  if(!claim)return this.status(scope,id);
  const blocked=async()=>{
   const latest=await this.manifests.read(scope,id);
   return !this.durable()||latest?.state!=="RUNNING"||latest.cancel_requested||!await authorized()||await this.readHold(scope)!==false;
  };
  let outcome="RECONCILE_REQUIRED";
  try{
   const result=await executeIemDiagnosticBatch({runtime:this.runtime,store:this.store,history:this.history,loadContext:this.loadContext,manifest:row.compiled.manifest,
    authorizeManifest:async p=>p.digest===binding.digest&&p.scope_key===scope&&p.batch_id===id&&await authorized(),readBatchHold:blocked});
   const s=await this.status(scope,id);
   if(result.state==="COMPLETED"&&s.verified_count===s.operations.length&&!s.cancel_requested)outcome="COMPLETED";
   else if(s.cancel_requested&&s.operations.every(o=>o.state==="NOT_STARTED"||o.state==="CANCELLED"||o.diagnostic_verified))outcome="CANCELLED";
   else if(s.operations.every(o=>o.state==="NOT_STARTED"||o.state==="BLOCKED"||o.diagnostic_verified))outcome="BLOCKED";
  }catch{ /* ambiguous outcome remains held, never retry automatically */ }
  await this.manifests.finish(scope,id,claim.token,outcome);
  return this.status(scope,id);
 }
}
