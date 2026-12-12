import test from "node:test";
import assert from "node:assert/strict";
import {reconcileIemDiagnostic} from "../server/workflows/iem-reconcile.mjs";
function fixture(){
 const id={scope_key:"scope-a",source_execution_id:"parent",selection_id:"s"};
 const r={state:"RECONCILE_REQUIRED",cancel_requested:false,child_execution_id:null,fingerprint:"f",updated_at:"t"};
 const mk=(id,extra)=>({execution:{execution_id:id,scope_key:"scope-a",mode:"LIVE",workflow_id:"internal-runtime-diagnostic",authority_state:"execution_truth",status:"COMPLETED",...extra},events:[{execution_id:id,scope_key:"scope-a",workflow_id:"internal-runtime-diagnostic",sequence:1,status:"COMPLETED"}]});
 const parent=mk("parent",{});parent.links=[{link_id:"runtime-state:parent",scope_key:"scope-a",metadata:{kind:"KERNEL_STATE",selected_next_action:{command:"RERUN_DIAGNOSTIC",target_workflow_id:"internal-runtime-diagnostic",child_execution_id:"child"}}}];
 const child=mk("child",{parent_execution_id:"parent",input:{iem_selection_id:"s",follow_up:{parent_execution_id:"parent",command:"RERUN_DIAGNOSTIC"}},output:{diagnostic:"PASS"}});
 let settled=0;
 const store={get:async()=>r,settle:async(_id,_r,childId,state)=>{settled++;return {state,child_execution_id:childId}}};
 const history={getBackendState:()=>({state:"DURABLE_AVAILABLE"}),getByExecutionId:async id=>id==="parent"?parent:child};
 return {id,r,parent,child,store,history,count:()=>settled};
}
test("response-loss recovery binds original terminal child",async()=>{const f=fixture();assert.equal((await reconcileIemDiagnostic(f)).state,"COMPLETED");assert.equal(f.count(),1)});
test("wrong selection, scope, parent or child id cannot settle",async()=>{for(const key of ["selection","scope","parent","child"]){const f=fixture();if(key==="selection")f.child.execution.input.iem_selection_id="other";if(key==="scope")f.child.execution.scope_key="other";if(key==="parent")f.child.execution.parent_execution_id="other";if(key==="child")f.r.child_execution_id="other";assert.equal((await reconcileIemDiagnostic(f)).state,"RECONCILE_REQUIRED");assert.equal(f.count(),0)}});
test("running owner never taken over",async()=>{const f=fixture();f.r.state="RUNNING";assert.equal((await reconcileIemDiagnostic(f)).state,"RUNNING");assert.equal(f.count(),0)});
test("cancel intent cannot be overwritten by successful child",async()=>{const f=fixture();f.r.cancel_requested=true;assert.equal((await reconcileIemDiagnostic(f)).state,"RECONCILE_REQUIRED");assert.equal(f.count(),0);f.child.execution.status=f.child.events[0].status="CANCELLED";assert.equal((await reconcileIemDiagnostic(f)).state,"CANCELLED")});
test("missing link, invalid event sequence and unavailable history hold",async()=>{for(const key of ["link","event","history"]){const f=fixture();if(key==="link")f.parent.links=[];if(key==="event")f.child.events[0].sequence=2;if(key==="history")f.history.getBackendState=()=>({state:"DURABLE_UNAVAILABLE"});assert.equal((await reconcileIemDiagnostic(f)).state,"RECONCILE_REQUIRED");assert.equal(f.count(),0)}});
test("concurrent settlement returns explicit hold",async()=>{const f=fixture();f.store.settle=async()=>null;assert.equal((await reconcileIemDiagnostic(f)).code,"CONCURRENT_CHANGE")});
