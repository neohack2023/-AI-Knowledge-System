import test from "node:test";
import assert from "node:assert/strict";
import {hybridDigest} from "../server/coding-harness/hybrid-verification.mjs";
import {createIemCandidateControls} from "../server/workflows/iem-candidate-controls.mjs";
import {createIemHostMatrix} from "../server/workflows/iem-host-matrix.mjs";
import {compileIemDiagnosticManifest} from "../server/workflows/iem-multi-dispatch.mjs";
import {dispatchIemDiagnostic} from "../server/workflows/iem-dispatcher.mjs";
function fixture(){
 const now=Date.now(),observed_at=new Date(now-1000).toISOString(),expires_at=new Date(now+30000).toISOString();
 const scope_key="project-a",executor_id="host-a",source_execution_id="parent",connection_id="session-a";
 const common={scope_key,executor_id,source_execution_id,observed_at,expires_at};
 const envelope={execution_id:source_execution_id,scope_key,generated_at:observed_at,available_actions:[{command:"inspect",label:"Inspect",description:"Read-only check",autonomy:"A0",requires_approval:false,target_workflow_id:"inspect-wf"}],blocked_actions:[]};
 const binding={...common,connection_id,scope_verified:true,registry_revision:"r",handoff_revision:"h",matrix_id:"m",state_fingerprint:"f",allowed_scopes:[scope_key],operations:[{command:"inspect",target_workflow_id:"inspect-wf",executor_id,capability_ids:["probe"],required_sources:["records.read"],prerequisites:[],locks:["read"],minimum_resources:{},handler_available:true,authorized:true}],active_locks:[],budgets:["Balanced"],mode:"LIVE",parent_status:"COMPLETED",cancelled:false,hold:false};
 const host={...common,connection_id,authenticated:true,online:true,hold:false,capabilities:[{capability_id:"probe",version:"v1",functionality:"OPERATIONAL",verification:"VERIFIED",evidence_ref:"evidence"}],resources:{},active_locks:[],budgets:["Balanced"]};
 const source={...common,id:"records.read",provider:"records",operation:"read",version:"v1",label:"Records",access:"READ",connection:"CONNECTED",connection_revision:"connection-v1",authorized:true,handler_available:true};
 const matrix=createIemHostMatrix({readBinding:async()=>binding,probeHost:async q=>({...host,challenge:q.challenge}),listSources:async q=>({...common,authenticated:true,challenge:q.challenge,sources:[source]})});
 const session={scope_key,batch_id:"batch",csrf:"csrf-a"};
 const snapshot={execution:{scope_key,parent_execution_id:source_execution_id,execution_id:"child",workflow_id:"inspect-wf",mode:"LIVE",status:"COMPLETED",created_at:observed_at,input:{secret:"private-payload"}},events:[{scope_key,execution_id:"child",workflow_id:"inspect-wf",sequence:1,event_id:"event",status:"COMPLETED",emitted_at:observed_at}]};
 const job={repository:"example/repo",head_sha:"a".repeat(40),scope_key,obligation_id:"ci",bundle_digest:"b".repeat(64),origin:"OWNER_ADMITTED",platform:"win32",capabilities:["probe"],cpu_threads:1,ram_bytes:1,gpu_bytes:0,write_bytes:0,max_seconds:20,mandatory:true,requires_independent_cloud:false};
 const sample={...common,authenticated:true,online:true,hold:false,cancelled:false,connection_id,platform:"win32",logical_cpus:4,idle_thread_estimate:3.5,free_ram_bytes:2**30,free_gpu_bytes:0,free_storage_bytes:12*2**30,storage_floor_bytes:10*2**30,volume_id:"workspace",verified_capabilities:["probe"]};
 const packet={...common,authenticated:true,hold:false,cancelled:false,job,samples:[sample],cloud_hosts:[],locks:[],admissions:[],policy:{...job,...common,authenticated:true,hold:false,cancelled:false,scope_verified:true,authorized:true,job_digest:hybridDigest(job),storage_floor_bytes:10*2**30,max_seconds:30},finding:{...job,severity:"S0",priority:"P0",origin:"IMPLEMENTATION",confidence:"VERIFIED",freshness:"CURRENT",result:"FAIL",stage:"DEVELOPMENT",evidence_digest:"c".repeat(64)}};
 const route=createIemCandidateControls({authenticate:async()=>session,getHybridVerification:async()=>packet,hostMatrix:matrix,getHostContext:async()=>({envelope,executor_id}),getHostReceipts:async()=>[snapshot,{...snapshot,execution:{...snapshot.execution,scope_key:"other",execution_id:"wrong-child"}}]});
 const get=()=>route(new Request("http://example.invalid/iem"));
 const form=async()=>{const p=(await matrix.resolve({envelope,executor_id})).projection;return new URLSearchParams({...Object.fromEntries(["matrix_id","registry_revision","handoff_revision","state_fingerprint","source_execution_id","executor_id","expires_at"].map(k=>[k,p[k]])),csrf:"csrf-a",action:"plan",operation:"inspect",source:"records.read",strategy:"Adaptive",budget:"Balanced",failure_policy:"Pivot"})};
 const post=f=>route(new Request("http://example.invalid/iem",{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:f}));
 return {host,source,session,get,form,post,packet,sample};
}
test("existing candidate controls render dynamic host and provider choices, and scoped receipts",async()=>{
 const f=fixture();const a=await f.get(),html=await a.text();assert.equal(a.status,200);
 assert.match(html,/name="operation" value="inspect">/);assert.match(html,/name="source" value="records.read">/);
 assert.match(html,/child — COMPLETED/);assert.doesNotMatch(html,/wrong-child|private-payload/);
 f.host.capabilities[0].functionality="UNKNOWN";const b=await (await f.get()).text();assert.match(b,/value="inspect" disabled/);
 f.source.connection="AUTH_REQUIRED";const c=await (await f.get()).text();assert.match(c,/value="records.read" disabled/);
});
test("candidate form validates plan, source omission, stale selection, and csrf",async()=>{
 const f=fixture();const a=await f.post(await f.form());assert.equal(a.status,200);assert.match(await a.text(),/PLAN_READY/);
 const omitted=await f.form();omitted.delete("source");const b=await f.post(omitted);assert.equal(b.status,409);assert.match(await b.text(),/REQUIRED_SOURCE_NOT_SELECTED/);
 const stale=await f.form();f.source.connection_revision="connection-v2";const c=await f.post(stale);assert.equal(c.status,409);assert.match(await c.text(),/STALE_SELECTION/);
 const bad=await f.form();bad.set("csrf","wrong");assert.equal((await f.post(bad)).status,403);
});
test("host session scope mismatch cannot project",async()=>{
 const f=fixture();f.session.scope_key="other";assert.equal((await f.get()).status,403);
});
test("legacy diagnostic dispatch cannot discard selected sources",async()=>{
 const manifest={batch_id:"b",scope_key:"s",operations:[{request:{selected_sources:[]}},{request:{}}]};
 assert.equal(compileIemDiagnosticManifest(manifest).code,"SOURCE_DISPATCH_NOT_QUALIFIED");
 assert.equal((await dispatchIemDiagnostic({request:{selected_sources:["records.read"]}})).code,"SOURCE_DISPATCH_NOT_QUALIFIED");
});

test("hybrid panel reflects fresh measured resources, isolation and lock holds; stale evidence is not displayed",async()=>{
 const f=fixture();const html=await (await f.get()).text();
 assert.match(html,/Hybrid CI verification/);assert.match(html,/Route: <strong>HOLD/);assert.match(html,/S0 \/ P0/);assert.match(html,/Required obligation unresolved/);assert.match(html,/UNKNOWN_OR_CONFLICT/);
 f.sample.free_storage_bytes=9*2**30;assert.match(await (await f.get()).text(),/RESOURCE_RESERVE/);
 f.packet.scope_key="other";const bad=await (await f.get()).text();assert.match(bad,/Current scoped verification evidence unavailable/);assert.doesNotMatch(bad,/S0 \/ P0/);
});
