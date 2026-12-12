import assert from "node:assert/strict";
import test from "node:test";
import {planIemBatch,projectIemReceipt,iemTextMenu} from "../server/workflows/iem-planner.mjs";
const t="2026-01-01T00:00:00Z";
function fixture(scope="scope-a") {
  const action=(command,autonomy="A0")=>({command,label:command,description:"fixture",target_workflow_id:"wf-"+command,autonomy,requires_approval:false});
  const envelope={execution_id:"parent",scope_key:scope,workflow_id:"root",current_state:"COMPLETED",result_class:"READY",authority_context:{write_authorized:false},generated_at:t,recommended_action:"a",available_actions:[action("a"),action("b"),action("c"),action("d","A3")],blocked_actions:[{...action("z"),blocked_reason:"unavailable"}]};
  const operations=envelope.available_actions.map(a=>({command:a.command,target_workflow_id:a.target_workflow_id,scope_key:scope,available:true,executor_id:"host",prerequisites:a.command==="b"?["a"]:[],locks:[a.command==="c"?"disk":"cpu"]}));
  const context={scope_verified:true,scope_key:scope,source_execution_id:"parent",matrix_id:"matrix",registry_revision:"r",handoff_revision:"h",state_fingerprint:"f",parent_status:"COMPLETED",mode:"LIVE",cancelled:false,hold:false,now:t,expires_at:"2026-01-01T01:00:00Z",operations,hosts:[{id:"host",available:true,hold:false,allowed_scopes:[scope],budgets:["Balanced"]}],active_locks:[]};
  const request={schema_version:1,selection_id:"s",scope_key:scope,source_execution_id:"parent",matrix_id:"matrix",registry_revision:"r",handoff_revision:"h",state_fingerprint:"f",strategy:"Parallel",budget:"Balanced",failure_policy:"Pivot",explicit_ids:["b","c"],confirmed_ids:["a","b","c"]};
  return {envelope,context,request};
}
const checks=[
 ["dependency closure and parallel disjoint locks",x=>assert.deepEqual(planIemBatch(x).waves,[["a","c"],["b"]])],
 ["deterministic order",x=>{const a=planIemBatch(x);x.request.explicit_ids.reverse();assert.equal(planIemBatch(x).fingerprint,a.fingerprint)}],
 ["unconfirmed dependency",x=>{x.request.confirmed_ids=["b","c"];assert.equal(planIemBatch(x).state,"CONFIRM_DEPENDENCIES")}],
 ["scope mismatch",x=>{x.request.scope_key="scope-b";assert.equal(planIemBatch(x).code,"SCOPE_OR_PARENT_MISMATCH")}],
 ["second scope stays isolated",()=>{const a=planIemBatch(fixture("scope-b"));assert.equal(a.scope_key,"scope-b");assert.equal(a.dispatch,false)}],
 ["unknown scope",x=>{x.context.scope_verified=false;assert.equal(planIemBatch(x).code,"SCOPE_OR_PARENT_MISMATCH")}],
 ["unknown action",x=>{x.request.explicit_ids=["unknown"];assert.equal(planIemBatch(x).code,"OPERATION_NOT_ELIGIBLE")}],
 ["blocked action",x=>{x.request.explicit_ids=["z"];assert.equal(planIemBatch(x).code,"OPERATION_NOT_ELIGIBLE")}],
 ["cycle",x=>{x.context.operations[0].prerequisites=["b"];assert.equal(planIemBatch(x).code,"DEPENDENCY_CYCLE")}],
 ["stale registry",x=>{x.context.registry_revision="r2";assert.equal(planIemBatch(x).code,"STALE_SELECTION")}],
 ["expiry",x=>{x.context.now=x.context.expires_at;assert.equal(planIemBatch(x).code,"EXPIRED_OR_INVALID_TIME")}],
 ["cancel hold",x=>{x.context.cancelled=true;assert.equal(planIemBatch(x).code,"ACTIVE_OR_UNKNOWN_HOLD")}],
 ["unknown hold fails closed",x=>{delete x.context.hold;assert.equal(planIemBatch(x).code,"ACTIVE_OR_UNKNOWN_HOLD")}],
 ["host hold",x=>{x.context.hosts[0].hold=true;assert.equal(planIemBatch(x).code,"EXECUTOR_NOT_ELIGIBLE")}],
 ["host wrong scope",x=>{x.context.hosts[0].allowed_scopes=["scope-b"];assert.equal(planIemBatch(x).code,"EXECUTOR_NOT_ELIGIBLE")}],
 ["resource busy",x=>{x.context.active_locks=["disk"];assert.equal(planIemBatch(x).code,"RESOURCE_BUSY")}],
 ["resource conflict serialized",x=>{x.context.operations[2].locks=["cpu"];assert.deepEqual(planIemBatch(x).waves,[["a"],["b"],["c"]])}],
 ["A3 even when flag false",x=>{x.request.explicit_ids=x.request.confirmed_ids=["d"];const r=planIemBatch(x);assert.equal(r.state,"APPROVAL_REQUIRED");assert.equal(r.dispatch,false)}],
 ["simulation rejected",x=>{x.context.mode="SIMULATION";assert.equal(planIemBatch(x).code,"PARENT_NOT_ELIGIBLE")}],
 ["replay comparison",x=>{const p=planIemBatch(x);x.prior={selection_id:"s",fingerprint:p.fingerprint,scope_key:"scope-a",source_execution_id:"parent",receipt_id:"receipt"};assert.equal(planIemBatch(x).state,"EXISTING_RECEIPT");x.request.strategy="Sequential";assert.equal(planIemBatch(x).code,"REPLAY_CONFLICT")}],
 ["terminal remains single action",x=>{x.envelope.available_actions[0].terminal=true;assert.equal(planIemBatch(x).code,"OPERATION_NOT_ELIGIBLE")}],
 ["menu excludes blocked",x=>assert.equal(iemTextMenu(x.envelope).find(a=>a.id==="z").selectable,false)],
 ["receipt privacy and observed completion",()=>{const e={execution_id:"child",parent_execution_id:"parent",scope_key:"scope-a",workflow_id:"wf-a",status:"COMPLETED",mode:"LIVE",created_at:t,input:{secret:"hidden"}};const event={event_id:"e",execution_id:"child",scope_key:"scope-a",workflow_id:"wf-a",sequence:1,status:"COMPLETED",emitted_at:t,data:{secret:"hidden"}};const s={execution:e,events:[event]};const r=projectIemReceipt(s,"scope-a","parent");assert.equal(r.verification,"NOT_ESTABLISHED_BY_EXECUTION_STATUS");assert.ok(!JSON.stringify(r).includes("hidden"));assert.equal(projectIemReceipt(s,"scope-b","parent"),null);s.events.push(event);assert.equal(projectIemReceipt(s,"scope-a","parent"),null)}]
];
for(const [name,fn] of checks)test(name,()=>fn(fixture()));
