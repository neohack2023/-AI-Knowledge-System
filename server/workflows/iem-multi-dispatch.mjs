import {createHash} from "node:crypto";
import {planIemBatch} from "./iem-planner.mjs";
import {dispatchIemDiagnostic} from "./iem-dispatcher.mjs";
const command="RERUN_DIAGNOSTIC",wf="internal-runtime-diagnostic";
const hash=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const valid=x=>typeof x==="string"&&/^[A-Za-z0-9:_.-]{1,120}$/.test(x);
const hold=(code,operations=[])=>({state:"BLOCKED",code,operations});

// Restricted multi-parent batch: one existing A0 transition per parent.
// Context and manifest approval come only from trusted server-side providers.
// No new handler, unqualified concurrency, retry or production endpoint.
export function compileIemDiagnosticManifest(manifest){
 if(!valid(manifest?.batch_id)||!valid(manifest.scope_key)||!Array.isArray(manifest.operations)||
 manifest.operations.length<2||manifest.operations.length>16)return hold("INVALID_BATCH");
 const scope=manifest.scope_key,ops=manifest.operations;
 if(ops.some(o=>o?.request?.strategy==="Experimental"))return hold("EXPERIMENT_DISPATCH_NOT_QUALIFIED");
 // The legacy diagnostic executor has no plugin routing contract. Do not strip source intent.
 if(ops.some(o=>o?.request&&Object.hasOwn(o.request,"selected_sources")))return hold("SOURCE_DISPATCH_NOT_QUALIFIED");
 const ids=new Map(),parents=new Set();
 for(const o of ops){
  if(!valid(o.id)||ids.has(o.id)||!Array.isArray(o.requires)||new Set(o.requires).size!==o.requires.length||
     !o.request||!valid(o.request.source_execution_id)||parents.has(o.request.source_execution_id)||o.request.scope_key!==scope||
     o.request.explicit_ids?.length!==1||o.request.explicit_ids[0]!==command||
     o.request.confirmed_ids?.length!==1||o.request.confirmed_ids[0]!==command||o.request.schema_version!==1||
     ![o.request.matrix_id,o.request.registry_revision,o.request.handoff_revision,o.request.state_fingerprint].every(valid)||
     !["Sequential","Parallel","Adaptive","Experimental"].includes(o.request.strategy)||!["Light","Balanced","Intensive"].includes(o.request.budget)||!["Stop","Retry bounded","Pivot","Continue independent"].includes(o.request.failure_policy))return hold("INVALID_OPERATION");
  ids.set(o.id,o);parents.add(o.request.source_execution_id);
 }
 const ordered=[],done=new Set(),visiting=new Set();
 function visit(id){
  if(done.has(id))return true;if(visiting.has(id)||!ids.has(id))return false;
  visiting.add(id);const o=ids.get(id);
  for(const dep of [...o.requires].sort())if(!visit(dep))return false;
  visiting.delete(id);done.add(id);ordered.push(o);return true;
 }
 for(const id of [...ids.keys()].sort())if(!visit(id))return hold("DEPENDENCY_INVALID");
 const clean=ordered.map(o=>({id:o.id,requires:[...o.requires].sort(),request:{
  schema_version:1,source_execution_id:o.request.source_execution_id,scope_key:scope,matrix_id:o.request.matrix_id,
  registry_revision:o.request.registry_revision,handoff_revision:o.request.handoff_revision,state_fingerprint:o.request.state_fingerprint,
  strategy:o.request.strategy,budget:o.request.budget,failure_policy:o.request.failure_policy,explicit_ids:[command],confirmed_ids:[command]
 }}));
 const digest=hash([manifest.batch_id,scope,ordered.map(o=>[o.id,[...o.requires].sort(),
  o.request.source_execution_id,o.request.matrix_id,o.request.registry_revision,o.request.handoff_revision,
  o.request.state_fingerprint,o.request.strategy,o.request.budget,o.request.failure_policy,o.request.schema_version])]);
 return {state:"READY",digest,manifest:{batch_id:manifest.batch_id,scope_key:scope,operations:clean},members:clean.map(o=>({id:o.id,scope_key:scope,source_execution_id:o.request.source_execution_id,selection_id:"iem:"+hash([digest,o.id])}))};
}

export async function executeIemDiagnosticBatch({runtime,store,history,loadContext,manifest,authorizeManifest,readBatchHold}){
 if(typeof authorizeManifest!=="function"||typeof readBatchHold!=="function")return hold("INVALID_BATCH");
 const compiled=compileIemDiagnosticManifest(manifest);
 if(compiled.state!=="READY")return compiled;
 const {digest}=compiled,scope=compiled.manifest.scope_key,ordered=compiled.manifest.operations;
 manifest=compiled.manifest;
 if(await authorizeManifest({batch_id:manifest.batch_id,scope_key:scope,digest})!==true)return hold("MANIFEST_UNAUTHORIZED");
 const available=async()=>runtime.getBackendState().state==="DURABLE_AVAILABLE"&&
  history.getBackendState().state==="DURABLE_AVAILABLE"&&await readBatchHold({batch_id:manifest.batch_id,scope_key:scope,digest})===false;
 if(!await available())return hold("BATCH_HELD");
 // Preflight every requested operation before creating any reservation.
 const prepared=[];
 for(const o of ordered){
  const request={...o.request,selection_id:"iem:"+hash([digest,o.id])};
  const p=await history.getByExecutionId(request.source_execution_id);
  if(p?.execution?.scope_key!==scope||p.execution.mode!=="LIVE"||p.execution.status!=="COMPLETED"||p.execution.workflow_id!==wf)return hold("PARENT_UNVERIFIED");
  const snapshot=await runtime.getExecution(request.source_execution_id);
  const e=snapshot.execution,ctx=await loadContext(snapshot,request);
  const plan=planIemBatch({envelope:e.next_action_envelope,context:ctx,request});
  const action=e.next_action_envelope?.available_actions.find(a=>a.command===command);
  if(plan.state!=="PLAN_READY"||action?.target_workflow_id!==wf||action.autonomy!=="A0"||action.requires_approval!==false)
    return hold("OPERATION_NOT_QUALIFIED");
  const prior=await store.get(request);
  if(prior&&prior.fingerprint!==plan.fingerprint)return hold("REPLAY_CONFLICT");
  prepared.push({o,request,plan});
 }
 const results=[];
 for(const {o,request,plan} of prepared){
  if(!await available())return hold("BATCH_HELD",results);
  let receipt=await store.get(request);
  if(!receipt){
   const out=await dispatchIemDiagnostic({runtime,store,request,loadContext:async(p,r)=>{
    const ctx=await loadContext(p,r);return await available()?ctx:{...ctx,hold:true};
   }});
   receipt=out.state==="EXISTING_RECEIPT"?out.receipt:out;
  }
  if(receipt?.state!=="COMPLETED"||receipt.fingerprint!==plan.fingerprint||receipt.cancel_requested||
     !valid(receipt.child_execution_id))return hold("OPERATION_UNRESOLVED",results);
  const child=await history.getByExecutionId(receipt.child_execution_id),e=child?.execution;
  if(e?.scope_key!==scope||e.execution_id!==receipt.child_execution_id||e.parent_execution_id!==request.source_execution_id||
    e.mode!=="LIVE"||e.workflow_id!==wf||e.status!=="COMPLETED"||e.authority_state!=="execution_truth"||
    e.input?.iem_selection_id!==request.selection_id||e.output?.diagnostic!=="PASS"||
    !child.events?.length||child.events.at(-1).status!=="COMPLETED")return hold("CHILD_EVIDENCE_UNVERIFIED",results);
  results.push({id:o.id,selection_id:request.selection_id,child_execution_id:e.execution_id,state:"COMPLETED"});
 }
 return {state:"COMPLETED",batch_id:manifest.batch_id,digest,operations:results,verification:"DIAGNOSTIC_PASS_ONLY"};
}
