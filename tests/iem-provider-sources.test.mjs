import test from "node:test";
import assert from "node:assert/strict";
import {createIemHostMatrix} from "../server/workflows/iem-host-matrix.mjs";
import {hostSelectionRequest} from "../shared/iem-host-selection.mjs";
const now=Date.parse("2026-01-01T00:00:30Z"),observed_at=new Date(now-1000).toISOString(),expires_at=new Date(now+20000).toISOString();
function fixture(){
 const scope_key="scope-a",source_execution_id="parent",executor_id="host-a",connection_id="session-a";
 const common={scope_key,source_execution_id,executor_id,observed_at,expires_at};
 const envelope={scope_key,execution_id:source_execution_id,generated_at:observed_at,available_actions:[{command:"audit",label:"Audit",description:"Bounded",target_workflow_id:"wf",autonomy:"A0",requires_approval:false}],blocked_actions:[]};
 const b={...common,connection_id,scope_verified:true,registry_revision:"r",handoff_revision:"h",matrix_id:"m",state_fingerprint:"f",allowed_scopes:[scope_key],operations:[{command:"audit",target_workflow_id:"wf",executor_id,capability_ids:["inspect"],required_sources:["records.read"],prerequisites:[],locks:["inspect"],minimum_resources:{},handler_available:true,authorized:true}],active_locks:[],budgets:["Balanced"],mode:"LIVE",parent_status:"COMPLETED",cancelled:false,hold:false};
 const s={...common,connection_id,authenticated:true,online:true,hold:false,capabilities:[{capability_id:"inspect",version:"1",functionality:"OPERATIONAL",verification:"VERIFIED",evidence_ref:"probe"}],resources:{},active_locks:[],budgets:["Balanced"]};
 const row=(id,provider)=>({id,provider,operation:"read",version:"1",label:id,scope_key,access:"READ",connection:"CONNECTED",connection_revision:"revision-a",authorized:true,handler_available:true,observed_at,expires_at});
 const sources=[row("records.read","records"),row("research.read","research")];
 const adapter=createIemHostMatrix({clock:()=>now,readBinding:async()=>b,probeHost:async q=>({...s,challenge:q.challenge}),listSources:async q=>({...common,authenticated:true,challenge:q.challenge,sources})});
 const resolve=()=>adapter.resolve({envelope,executor_id});
 const request=async(selected_sources)=>{const r=await resolve();return hostSelectionRequest(r.projection,{selection_id:"sel",explicit_ids:["audit"],confirmed_ids:["audit"],strategy:"Adaptive",budget:"Balanced",failure_policy:"Pivot",selected_sources},now)};
 const plan=(request,prior)=>adapter.plan({envelope,executor_id,request,prior});
 return {sources,resolve,request,plan};
}
test("source choices are projected and required sources cannot be silently omitted",async()=>{
 const f=fixture(),r=await f.resolve();assert.equal(r.projection.source_options.length,2);assert.ok(!JSON.stringify(r.projection).includes("revision-a"));
 assert.equal((await f.request([])).code,"REQUIRED_SOURCE_NOT_SELECTED");
 const q=await f.request(["records.read"]);assert.equal(q.state,"READY");assert.equal((await f.plan(q.request)).state,"PLAN_READY");
 assert.equal((await f.plan({...q.request,selected_sources:[]})).code,"REQUIRED_SOURCE_NOT_SELECTED");
});
test("source availability, permission, scope and expiry fail closed",async()=>{
 for(const mutate of [s=>s.connection="AUTH_REQUIRED",s=>s.authorized=false,s=>s.expires_at=observed_at]){
  const f=fixture();mutate(f.sources[0]);const r=await f.resolve();assert.equal(r.projection.rows[0].reason,"REQUIRED_SOURCE_UNAVAILABLE");assert.equal(r.projection.source_options[0].selectable,false);
 }
 const f=fixture();f.sources[0].scope_key="other";assert.equal((await f.resolve()).code,"SOURCE_DISCOVERY_INVALID");
});
test("source changes invalidate selection; selected source set participates in replay identity",async()=>{
 const f=fixture(),q=(await f.request(["records.read"])).request,p=await f.plan(q);
 const prior={selection_id:q.selection_id,source_execution_id:q.source_execution_id,scope_key:q.scope_key,fingerprint:p.fingerprint,receipt_id:"receipt"};
 assert.equal((await f.plan(q,prior)).state,"EXISTING_RECEIPT");
 assert.equal((await f.plan({...q,selected_sources:["records.read","research.read"]},prior)).code,"REPLAY_CONFLICT");
 f.sources[0].connection_revision="revision-b";assert.equal((await f.plan(q)).code,"STALE_SELECTION");
});
test("unknown, duplicate, write and unauthorized source choices are rejected",async()=>{
 const f=fixture(),q=(await f.request(["records.read"])).request;
 for(const ids of [["unknown"],["records.read","records.read"]])assert.equal((await f.plan({...q,selected_sources:ids})).state,"BLOCKED");
 f.sources[0].access="WRITE";assert.equal((await f.resolve()).code,"SOURCE_DISCOVERY_INVALID");
});
