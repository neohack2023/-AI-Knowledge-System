import { planIemBatch } from "./iem-planner.mjs";

// Narrow internal adapter, not an HTTP endpoint. loadContext is trusted,
// server-owned registry/hold resolution, never request-body fields.
// No external effects, approval transitions, or arbitrary input are supported.
const diagnostic="internal-runtime-diagnostic";
const command="RERUN_DIAGNOSTIC";
const durable = runtime => runtime.getBackendState()?.state==="DURABLE_AVAILABLE";
const blocked=code=>({state:"BLOCKED",code,authority:"NONE"});
const childMatches=(s,p)=>s?.execution?.scope_key===p.scope_key &&
  s.execution.parent_execution_id===p.source_execution_id &&
  s.execution.workflow_id===diagnostic && s.execution.mode==="LIVE";

export async function dispatchIemDiagnostic({runtime,store,loadContext,request}) {
  if(request?.strategy==="Experimental")return blocked("EXPERIMENT_DISPATCH_NOT_QUALIFIED");
  if(request&&Object.hasOwn(request,"selected_sources"))return blocked("SOURCE_DISPATCH_NOT_QUALIFIED");
  if(!durable(runtime)) return blocked("DURABILITY_REQUIRED");
  const readPlan=async()=>{
    if(!durable(runtime)) return {result:blocked("DURABILITY_REQUIRED")};
    const parent=await runtime.getExecution(request.source_execution_id);
    const e=parent.execution;
    if(!durable(runtime)||e.scope_key!==request.scope_key||e.status!=="COMPLETED"||
       e.mode!=="LIVE"||!e.next_action_envelope) return {result:blocked("PARENT_NOT_ELIGIBLE")};
    const context=await loadContext(parent,request);
    const plan=planIemBatch({envelope:e.next_action_envelope,context,request});
    if(plan.state!=="PLAN_READY") return {result:plan};
    // Use existing single-action kernel only for its currently qualified
    // diagnostic transition; never overwrite an existing selected slot.
    const a=e.next_action_envelope.available_actions.find(a=>a.command===command);
    if(e.workflow_id!==diagnostic||plan.resolved_ids.length!==1||plan.resolved_ids[0]!==command||
      a?.target_workflow_id!==diagnostic||a.autonomy!=="A0"||a.requires_approval!==false||
      !runtime.listLiveWorkflows().some(w=>w.workflow_id===diagnostic&&w.supports_cancel))
      return {result:blocked("DISPATCH_HANDLER_NOT_QUALIFIED")};
    return {plan,parent};
  };
  const first=await readPlan();
  if(first.result) return first.result;
  const p=first.plan;
  const reservation=await store.reserve(p);
  if(reservation.state!=="RESERVED_NEW") return reservation;
  const claim=await store.claim(p);
  if(!claim) return {state:"RESERVED_NOT_DISPATCHED",receipt:await store.get(p)};
  const token=claim.token;
  let childId=null,selectedCommitted=false;
  const finish=(s,r=null)=>store.finish(p,token,s,r);
  const cancelled=async()=> (await store.get(p))?.state==="CANCEL_REQUESTED";
  const stopChild=async()=>{
    if(!childId) return selectedCommitted?finish("RECONCILE_REQUIRED","AMBIGUOUS_EXECUTION"):finish("CANCELLED");
    const s=await runtime.getExecution(childId);
    if(!childMatches(s,p)||!durable(runtime)) return finish("RECONCILE_REQUIRED","CHILD_CANCEL_UNCONFIRMED");
    if(s.execution.status==="CANCELLED") return finish("CANCELLED");
    if(["COMPLETED","FAILED"].includes(s.execution.status)) return finish("RECONCILE_REQUIRED","CHILD_CANCEL_UNCONFIRMED");
    const c=await runtime.cancel(childId,token);
    return childMatches(c,p)&&c.execution.status==="CANCELLED"&&durable(runtime)
      ?finish("CANCELLED"):finish("RECONCILE_REQUIRED","CHILD_CANCEL_UNCONFIRMED");
  };
  try {
    if(await cancelled()) return await stopChild();
    const fresh=await readPlan();
    if(!fresh.plan||fresh.plan.fingerprint!==p.fingerprint) return await finish("BLOCKED","FRESHNESS_OR_HOLD");
    if(fresh.parent.execution.selected_next_action!==null) return await finish("BLOCKED","LEGACY_SELECTION_EXISTS");
    if(await cancelled()) return await stopChild();
    const selected=await runtime.selectNextAction(p.source_execution_id,command,token);
    selectedCommitted=true;
    const s=selected.execution.selected_next_action;
    if(!durable(runtime)||s?.command!==command||s.decision!=="SELECTED"||s.child_execution_id!==null)
      return await finish("RECONCILE_REQUIRED","AMBIGUOUS_EXECUTION");
    if(await cancelled()) return await stopChild();
    const beforeSpawn=await readPlan();
    if(!beforeSpawn.plan||beforeSpawn.plan.fingerprint!==p.fingerprint)
      return await finish("RECONCILE_REQUIRED","FRESHNESS_OR_HOLD");
    if(await cancelled()) return await stopChild();
    const child=await runtime.spawnSelectedNextAction(p.source_execution_id,{iem_selection_id:p.selection_id},token);
    childId=child.execution.execution_id;
    if(!childMatches(child,p)||child.execution.status!=="QUEUED"||!durable(runtime))
      return await finish("RECONCILE_REQUIRED","CHILD_NOT_QUEUED");
    await store.recordChild(p,token,childId);
    if(await cancelled()) return await stopChild();
    const beforeStart=await readPlan();
    if(!beforeStart.plan||beforeStart.plan.fingerprint!==p.fingerprint) return await stopChild();
    if(await cancelled()) return await stopChild();
    let state=await runtime.start(childId,token);
    for(let i=0;state.execution.status==="RUNNING"&&i<8;i++){
      if(await cancelled()) return await stopChild();
      if(!durable(runtime)||!childMatches(state,p)) return await finish("RECONCILE_REQUIRED","DURABILITY_LOST");
      const beforeAdvance=await readPlan();
      if(!beforeAdvance.plan||beforeAdvance.plan.fingerprint!==p.fingerprint) return await stopChild();
      if(await cancelled()) return await stopChild();
      state=await runtime.advance(childId,token);
    }
    if(await cancelled()) return await stopChild();
    if(!durable(runtime)||!childMatches(state,p)||state.execution.status!=="COMPLETED"||
       state.execution.output?.diagnostic!=="PASS") return await finish("RECONCILE_REQUIRED","CHILD_NOT_COMPLETED");
    return await finish("COMPLETED");
  }catch{
    // Never auto-retry a possibly committed child or transition.
    // If even this write fails, RUNNING remains durable and prevents new work.
    return await finish("RECONCILE_REQUIRED","AMBIGUOUS_EXECUTION");
  }
}
