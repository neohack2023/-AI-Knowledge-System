import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { IemReservationStore, iemReservationSchema } from "../server/workflows/iem-reservation-store.mjs";
import { dispatchIemDiagnostic } from "../server/workflows/iem-dispatcher.mjs";

function database(){
  const sql=new DatabaseSync(":memory:");
  for(const ddl of iemReservationSchema) sql.exec(ddl);
  return {prepare(query){return {bind(...values){return {async first(){return sql.prepare(query).get(...values)??null}}}}}};
}
function fixture(){
 const db=database(),store=new IemReservationStore(db);
 const p={state:"PLAN_READY",selection_id:"s",scope_key:"scope-a",source_execution_id:"parent",fingerprint:"a".repeat(64)};
 return {db,store,p};
}
test("atomic reservation and replay across store instances",async()=>{
 const {db,store,p}=fixture(),other=new IemReservationStore(db);
 const rows=await Promise.all([store.reserve(p),other.reserve(p)]);
 assert.deepEqual(rows.map(x=>x.state).sort(),["EXISTING_RECEIPT","RESERVED_NEW"]);
 assert.equal((await other.reserve({...p,fingerprint:"b".repeat(64)})).state,"RESERVATION_CONFLICT");
 assert.equal((await other.reserve({...p,selection_id:"other"})).state,"RESERVATION_CONFLICT");
 assert.equal(await other.get({...p,scope_key:"scope-b"}),null);
 assert.equal((await other.reserve({...p,scope_key:"scope-b"})).state,"RESERVATION_CONFLICT");
 const claims=await Promise.all([store.claim(p),other.claim(p)]);
 assert.equal(claims.filter(Boolean).length,1);
 const owner=claims.find(Boolean);
 await assert.rejects(()=>store.recordChild(p,"wrong","child"));
 await store.recordChild(p,owner.token,"child");
 assert.equal((await other.get(p)).child_execution_id,"child");
 assert.ok(!JSON.stringify(await other.get(p)).includes(owner.token));
 assert.equal((await store.finish(p,owner.token,"COMPLETED")).state,"COMPLETED");
 assert.equal(await other.claim(p),null);
});
test("cancellation before and after atomic claim",async()=>{
 const {store,p}=fixture();await store.reserve(p);assert.equal((await store.cancel(p)).state,"CANCELLED");
 assert.equal(await store.claim(p),null);
 const p2={...p,selection_id:"s2",source_execution_id:"parent2"};await store.reserve(p2);
 const c=await store.claim(p2);assert.equal((await store.cancel(p2)).state,"CANCEL_REQUESTED");
 assert.equal((await store.finish(p2,c.token,"COMPLETED")).state,"RECONCILE_REQUIRED");
});
test("uncertain execution blocks other IEM dispatch, no automatic retry",async()=>{
 const {store,p}=fixture();await store.reserve(p);const c=await store.claim(p);
 const q={...p,selection_id:"s2",source_execution_id:"parent2"};await store.reserve(q);
 assert.equal(await store.claim(q),null);await store.finish(p,c.token,"RECONCILE_REQUIRED","AMBIGUOUS_EXECUTION");
 assert.equal(await store.claim(q),null);assert.equal((await store.reserve(p)).state,"EXISTING_RECEIPT");
});
function dispatchFixture(){
 const {store}=fixture(),scope="scope-a",parent="parent",cmd="RERUN_DIAGNOSTIC",wf="internal-runtime-diagnostic";
 const e={execution_id:parent,scope_key:scope,workflow_id:wf,status:"COMPLETED",mode:"LIVE",selected_next_action:null,next_action_envelope:{execution_id:parent,scope_key:scope,generated_at:"2026-01-01T00:00:00Z",available_actions:[{command:cmd,target_workflow_id:wf,autonomy:"A0",requires_approval:false}],blocked_actions:[]}};
 let created=0,started=0,unavailable=false,hold=false,cancelOnSpawn=false,failSpawn=false;
 const child={execution_id:"child",parent_execution_id:parent,scope_key:scope,workflow_id:wf,status:"QUEUED",mode:"LIVE"};
 const runtime={getBackendState:()=>({state:unavailable?"DURABLE_UNAVAILABLE":"DURABLE_AVAILABLE"}),listLiveWorkflows:()=>[{workflow_id:wf,supports_cancel:true}],
 getExecution:async id=>({execution:structuredClone(id===parent?e:child)}),
 selectNextAction:async()=>{e.selected_next_action={command:cmd,decision:"SELECTED",child_execution_id:null};return {execution:structuredClone(e)}},
 spawnSelectedNextAction:async()=>{created++;if(failSpawn)throw Error("ambiguous");if(cancelOnSpawn)await store.cancel(request);return {execution:structuredClone(child)}},
 start:async()=>{started++;child.status="RUNNING";return {execution:structuredClone(child)}},
 advance:async()=>{child.status="COMPLETED";child.output={diagnostic:"PASS"};return {execution:structuredClone(child)}},
 cancel:async()=>{child.status="CANCELLED";return {execution:structuredClone(child)}}};
 const request={schema_version:1,selection_id:"s",source_execution_id:parent,scope_key:scope,matrix_id:"m",registry_revision:"r",handoff_revision:"h",state_fingerprint:"f",explicit_ids:[cmd],confirmed_ids:[cmd],strategy:"Adaptive",budget:"Balanced",failure_policy:"Pivot"};
 const loadContext=async()=>({scope_verified:true,source_execution_id:parent,scope_key:scope,matrix_id:"m",registry_revision:"r",handoff_revision:"h",state_fingerprint:"f",mode:"LIVE",parent_status:"COMPLETED",cancelled:false,hold,now:"2026-01-01T00:01:00Z",expires_at:"2026-01-01T01:00:00Z",active_locks:[],operations:[{command:cmd,target_workflow_id:wf,scope_key:scope,available:true,executor_id:"host",prerequisites:[],locks:["cpu"]}],hosts:[{id:"host",available:true,hold:false,allowed_scopes:[scope],budgets:["Balanced"]}]});
 return {store,runtime,request,loadContext,e,counts:()=>[created,started],setHold:()=>hold=true,setUnavailable:()=>unavailable=true,setCancelOnSpawn:()=>cancelOnSpawn=true,setFailSpawn:()=>failSpawn=true};
}
test("guarded diagnostic dispatch and duplicate submission",async()=>{
 const f=dispatchFixture();const results=await Promise.all([dispatchIemDiagnostic(f),dispatchIemDiagnostic(f)]);
 assert.ok(results.some(r=>r.state==="COMPLETED"));assert.deepEqual(f.counts(),[1,1]);
 assert.equal((await dispatchIemDiagnostic(f)).state,"EXISTING_RECEIPT");assert.deepEqual(f.counts(),[1,1]);
});
test("approval, host hold, unavailable history and legacy selection do not spawn",async()=>{
 for(const kind of ["approval","hold","history","legacy"]){
  const f=dispatchFixture();
  if(kind==="approval")f.e.next_action_envelope.available_actions[0].requires_approval=true;
  if(kind==="hold")f.setHold();if(kind==="history")f.setUnavailable();if(kind==="legacy")f.e.selected_next_action={command:"other"};
  const r=await dispatchIemDiagnostic(f);assert.ok(["BLOCKED","APPROVAL_REQUIRED"].includes(r.state));assert.deepEqual(f.counts(),[0,0]);
 }
});
test("cancellation during spawn cancels queued child before start",async()=>{
 const f=dispatchFixture();f.setCancelOnSpawn();const r=await dispatchIemDiagnostic(f);
 assert.equal(r.state,"CANCELLED");assert.deepEqual(f.counts(),[1,0]);
});
test("ambiguous spawn is never retried",async()=>{
 const f=dispatchFixture();f.setFailSpawn();const r=await dispatchIemDiagnostic(f);
 assert.equal(r.state,"RECONCILE_REQUIRED");assert.equal((await dispatchIemDiagnostic(f)).state,"EXISTING_RECEIPT");assert.deepEqual(f.counts(),[1,0]);
});

test("hold introduced after reservation stops dispatch before spawn",async()=>{
 const f=dispatchFixture(),select=f.runtime.selectNextAction;
 f.runtime.selectNextAction=async(...args)=>{const r=await select(...args);f.setHold();return r};
 const r=await dispatchIemDiagnostic(f);assert.equal(r.state,"RECONCILE_REQUIRED");assert.deepEqual(f.counts(),[0,0]);
});
test("cancel after selection but before spawn leaves explicit reconciliation hold",async()=>{
 const f=dispatchFixture(),select=f.runtime.selectNextAction;
 f.runtime.selectNextAction=async(...args)=>{const r=await select(...args);await f.store.cancel(f.request);return r};
 const r=await dispatchIemDiagnostic(f);assert.equal(r.state,"RECONCILE_REQUIRED");assert.deepEqual(f.counts(),[0,0]);
});
