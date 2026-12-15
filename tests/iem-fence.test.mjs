import assert from "node:assert/strict";
import test from "node:test";
import {DatabaseSync} from "node:sqlite";
import {IemReservationStore,iemReservationSchema} from "../server/workflows/iem-reservation-store.mjs";
import {IemParentFence} from "../server/workflows/iem-parent-fence.mjs";
function fixture(){
 const sql=new DatabaseSync(":memory:");for(const ddl of iemReservationSchema)sql.exec(ddl);
 const db={prepare:q=>({bind:(...v)=>({first:async()=>sql.prepare(q).get(...v)??null})})};
 return {sql,store:new IemReservationStore(db),fence:new IemParentFence(db),p:{state:"PLAN_READY",selection_id:"s",scope_key:"scope-a",source_execution_id:"parent",fingerprint:"a".repeat(64)}};
}
test("legacy excludes IEM and wrong token cannot release",async()=>{
 const {store,fence,p}=fixture(),token=await fence.acquire(p.scope_key,p.source_execution_id);
 assert.ok(token);assert.equal((await store.reserve(p)).state,"RESERVATION_CONFLICT");
 assert.equal(await fence.release(p.scope_key,p.source_execution_id,"wrong"),false);
 assert.equal(await fence.release(p.scope_key,p.source_execution_id,token),true);
 assert.equal((await store.reserve(p)).state,"RESERVED_NEW");
 assert.equal(await fence.acquire(p.scope_key,p.source_execution_id),null);
});
test("competing admission admits one",async()=>{
 const {store,fence,p}=fixture();const [r,t]=await Promise.all([store.reserve(p),fence.acquire(p.scope_key,p.source_execution_id)]);
 assert.equal(Number(r.state==="RESERVED_NEW")+Number(!!t),1);
});
test("cancellation revokes owner except cancellation itself",async()=>{
 const {store,fence,p}=fixture();await store.reserve(p);const c=await store.claim(p);
 assert.equal(await fence.owns(p.scope_key,p.source_execution_id,c.token),true);
 await store.cancel(p);assert.equal(await fence.owns(p.scope_key,p.source_execution_id,c.token),false);
 assert.equal(await fence.owns(p.scope_key,p.source_execution_id,c.token,true),true);
 await store.finish(p,c.token,"RECONCILE_REQUIRED","AMBIGUOUS_EXECUTION");const r=await store.get(p);
 assert.equal(r.cancel_requested,true);assert.equal(await store.settle(p,r,"child","COMPLETED"),null);
 assert.equal((await store.settle(p,r,"child","CANCELLED")).state,"CANCELLED");
});
test("reconciliation CAS rejects stale version and repeated settlement",async()=>{
 const {store,p}=fixture();await store.reserve(p);const c=await store.claim(p);await store.finish(p,c.token,"RECONCILE_REQUIRED","AMBIGUOUS_EXECUTION");
 const r=await store.get(p);assert.equal(await store.settle(p,{...r,updated_at:"stale"},"child","COMPLETED"),null);
 assert.equal((await store.settle(p,r,"child","COMPLETED")).state,"COMPLETED");
 assert.equal(await store.settle(p,r,"child","COMPLETED"),null);
});
test("additive migration rollback preserves baseline rows",()=>{
 const db=new DatabaseSync(":memory:");db.exec("CREATE TABLE workflow_executions(id TEXT PRIMARY KEY);INSERT INTO workflow_executions VALUES('baseline')");
 for(const ddl of iemReservationSchema)db.exec(ddl);db.exec("DROP TABLE iem_parent_fences;DROP TABLE iem_batch_reservations");
 assert.equal(db.prepare("SELECT id FROM workflow_executions").get().id,"baseline");
});
