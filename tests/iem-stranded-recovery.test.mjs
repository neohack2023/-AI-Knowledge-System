import assert from "node:assert/strict";
import test from "node:test";
import {DatabaseSync} from "node:sqlite";
import {IemReservationStore,iemReservationSchema} from "../server/workflows/iem-reservation-store.mjs";
import {IemParentFence} from "../server/workflows/iem-parent-fence.mjs";
import {recoverStrandedIem,recoverStrandedLegacy} from "../server/workflows/iem-stranded-recovery.mjs";
import {createHash} from "node:crypto";
function fixture(){
 const sql=new DatabaseSync(":memory:");for(const ddl of iemReservationSchema)sql.exec(ddl);
 sql.exec("CREATE TABLE workflow_executions (parent_execution_id TEXT)");
 const db={prepare:q=>({bind:(...v)=>({first:async()=>sql.prepare(q).get(...v)??null})})};
 const id={state:"PLAN_READY",scope_key:"scope-a",source_execution_id:"parent",selection_id:"s",fingerprint:"a".repeat(64)};
 const p={execution:{execution_id:"parent",scope_key:"scope-a",status:"COMPLETED",mode:"LIVE",authority_state:"execution_truth"},events:[{event_id:"event1"}],links:[{link_id:"runtime-state:parent",scope_key:"scope-a",metadata:{kind:"KERNEL_STATE",selected_next_action:null}}]};
 const history={getBackendState:()=>({state:"DURABLE_AVAILABLE"}),getByExecutionId:async()=>p};
 const proof=(kind,token,version)=>({kind,scope_key:"scope-a",parent_id:"parent",owner_digest:createHash("sha256").update(token).digest("hex"),version,owner_terminated:true,all_writers_quiesced:true,approval_verified:true,proof_ref:"proof-1",parent_event_id:"event1"});
 return {sql,store:new IemReservationStore(db),fence:new IemParentFence(db),id,p,history,proof};
}
test("stranded IEM retires exact dead owner, never reclaims or dispatches",async()=>{
 const x=fixture();await x.store.reserve(x.id);const c=await x.store.claim(x.id);
 const p=x.proof("IEM",c.token,c.receipt.updated_at);
 const r=await recoverStrandedIem({...x,withVerifiedQuiescence:fn=>fn(p)});
 assert.equal(r.state,"RECONCILE_REQUIRED");assert.equal(r.recovery_ref,"proof-1");assert.equal(await x.store.claim(x.id),null);
 assert.equal(await x.fence.owns("scope-a","parent",c.token),false);
});
test("missing, stale, wrong-scope or unapproved evidence leaves owner",async()=>{
 const x=fixture();await x.store.reserve(x.id);const c=await x.store.claim(x.id);
 const p=x.proof("IEM",c.token,c.receipt.updated_at);
 for(const bad of [{owner_terminated:false},{all_writers_quiesced:false},{approval_verified:false},{version:"stale"},{scope_key:"other"},{parent_event_id:"old"}]){
  assert.equal((await recoverStrandedIem({...x,withVerifiedQuiescence:fn=>fn({...p,...bad})})).state,"RECOVERY_HELD");
 }
 assert.equal((await recoverStrandedIem(x)).state,"RECOVERY_HELD");assert.equal(await x.fence.owns("scope-a","parent",c.token),true);
});
test("cancel intent survives stranded recovery",async()=>{
 const x=fixture();await x.store.reserve(x.id);const c=await x.store.claim(x.id);await x.store.cancel(x.id);
 const r=await x.store.get(x.id);
 const out=await recoverStrandedIem({...x,withVerifiedQuiescence:fn=>fn(x.proof("IEM",c.token,r.updated_at))});
 assert.equal(out.state,"RECONCILE_REQUIRED");assert.equal(out.cancel_requested,true);assert.equal(await x.store.settle(x.id,out,"child","COMPLETED"),null);
});
test("legacy retirement retains audit row and allows new owner only after proof",async()=>{
 const x=fixture();const token=await x.fence.acquire("scope-a","parent");
 const raw=x.sql.prepare("SELECT * FROM iem_parent_fences").get();
 const p=x.proof("LEGACY",token,raw.created_at);
 const args={...x,scope:"scope-a",parent:"parent",withVerifiedQuiescence:fn=>fn(p)};
 x.p.links[0].metadata.selected_next_action={command:"x"};assert.equal((await recoverStrandedLegacy(args)).state,"RECOVERY_HELD");
 x.p.links[0].metadata.selected_next_action=null;
 x.sql.exec("INSERT INTO workflow_executions VALUES('parent')");assert.equal((await recoverStrandedLegacy(args)).state,"RECOVERY_HELD");
 x.sql.exec("DELETE FROM workflow_executions");
 assert.equal((await recoverStrandedLegacy(args)).state,"LEGACY_RETIRED");
 assert.equal(x.sql.prepare("SELECT recovery_ref FROM iem_parent_fences").get().recovery_ref,"proof-1");
 const next=await x.fence.acquire("scope-a","parent");assert.ok(next&&next!==token);
 assert.equal(await x.fence.release("scope-a","parent",token),false);
 assert.equal((await recoverStrandedLegacy(args)).state,"RECOVERY_HELD");
});
