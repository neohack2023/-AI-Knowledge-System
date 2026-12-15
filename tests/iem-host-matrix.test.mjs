import test from "node:test";
import assert from "node:assert/strict";
import {createIemHostMatrix} from "../server/workflows/iem-host-matrix.mjs";
const now=Date.parse("2026-01-01T00:00:30Z");
const observed_at=new Date(now-1000).toISOString(),expires_at=new Date(now+20000).toISOString();
function fixture(scope="project-a",host="executor-a"){
 const action=(command,autonomy="A0")=>({command,label:command,description:"Synthetic task",target_workflow_id:"workflow-"+command,autonomy,requires_approval:false});
 const envelope={scope_key:scope,execution_id:"parent",generated_at:observed_at,available_actions:[action("audit"),action("render"),action("release","A3")],blocked_actions:[action("denied")]};
 const operation=(command,cap,prerequisites=[],minimum_resources={})=>({command,target_workflow_id:"workflow-"+command,executor_id:host,capability_ids:[cap],prerequisites,locks:[command],minimum_resources,handler_available:true,authorized:true});
 const binding={scope_key:scope,source_execution_id:"parent",executor_id:host,connection_id:"session-a",scope_verified:true,registry_revision:"r",handoff_revision:"h",matrix_id:"matrix",state_fingerprint:"parent-state",allowed_scopes:[scope],operations:[operation("audit","inspect"),operation("render","gpu",["audit"],{gpu_bytes:1024}),operation("release","inspect",["audit"])],active_locks:[],budgets:["Balanced","Light"],mode:"LIVE",parent_status:"COMPLETED",cancelled:false,hold:false,observed_at,expires_at};
 const cap=capability_id=>({capability_id,version:"1",functionality:"OPERATIONAL",verification:"VERIFIED",evidence_ref:"probe-receipt"});
 const snapshot={executor_id:host,connection_id:"session-a",scope_key:scope,authenticated:true,online:true,hold:false,observed_at,expires_at,capabilities:[cap("inspect"),cap("gpu")],resources:{gpu_bytes:2048},active_locks:[],budgets:["Balanced"]};
 let probes=0;
 const adapter=createIemHostMatrix({clock:()=>now,readBinding:async()=>binding,probeHost:async q=>{probes++;return {...snapshot,challenge:q.challenge}}});
 return {envelope,binding,snapshot,adapter,host,get probes(){return probes}};
}
const resolve=f=>f.adapter.resolve({envelope:f.envelope,executor_id:f.host});
const row=(r,k)=>r.projection.rows.find(x=>x.id===k);
const req=(r,ids)=>({...Object.fromEntries(["matrix_id","scope_key","source_execution_id","registry_revision","handoff_revision","state_fingerprint"].map(k=>[k,r.projection[k]])),schema_version:1,selection_id:"selection",strategy:"Adaptive",budget:"Balanced",failure_policy:"Pivot",explicit_ids:ids,confirmed_ids:ids});
test("two hosts in arbitrary projects discover different eligible capabilities",async()=>{
 const a=fixture(),b=fixture("project-b","executor-b");b.snapshot.capabilities.pop();
 const x=await resolve(a),y=await resolve(b);
 assert.equal(row(x,"render").selectable,true);assert.equal(row(y,"render").reason,"CAPABILITY_NOT_OPERATIONAL");
 assert.equal(row(y,"audit").selectable,true);assert.equal(row(y,"denied").selectable,false);
 assert.equal(x.projection.dispatch,false);assert.deepEqual(x.projection.budgets,["Balanced"]);
});
test("connect and selection refresh; unchanged facts retain fingerprint; prerequisites required",async()=>{
 const f=fixture(),r=await resolve(f),q=req(r,["render"]);
 let p=await f.adapter.plan({envelope:f.envelope,executor_id:f.host,request:q});
 assert.equal(p.state,"CONFIRM_DEPENDENCIES");assert.deepEqual(p.added_ids,["audit"]);
 q.confirmed_ids=["audit","render"];p=await f.adapter.plan({envelope:f.envelope,executor_id:f.host,request:q});
 assert.equal(p.state,"PLAN_READY");assert.deepEqual(p.waves,[["audit"],["render"]]);assert.equal(f.probes,3);assert.equal(p.dispatch,false);
});
test("reconnect, resource drift, and capability change invalidate previous selection",async()=>{
 for(const mutate of [f=>{f.binding.connection_id=f.snapshot.connection_id="session-b"},f=>{f.snapshot.resources.gpu_bytes=1},f=>{f.snapshot.capabilities[0].version="2"}]){
 const f=fixture(),r=await resolve(f),q=req(r,["audit"]);mutate(f);
 const p=await f.adapter.plan({envelope:f.envelope,executor_id:f.host,request:q});assert.equal(p.code,"STALE_SELECTION");
 }
});
test("approval remains independent of verified functionality",async()=>{
 const f=fixture(),r=await resolve(f),q=req(r,["audit","release"]);
 const p=await f.adapter.plan({envelope:f.envelope,executor_id:f.host,request:q});
 assert.equal(p.state,"APPROVAL_REQUIRED");assert.deepEqual(p.approval_ids,["release"]);
});
test("offline, stale, unauthenticated, scope mismatch, unknown hold and duplicate capability fail closed",async()=>{
 for(const mutate of [f=>f.snapshot.online=false,f=>f.snapshot.expires_at=observed_at,f=>f.snapshot.authenticated=false,
 f=>f.snapshot.scope_key="other",f=>delete f.snapshot.hold,f=>f.snapshot.capabilities.push(f.snapshot.capabilities[0]),
 f=>f.binding.allowed_scopes=["other"],f=>f.binding.cancelled=true]){
 const f=fixture();mutate(f);assert.equal((await resolve(f)).state,"BLOCKED");
 }
});
test("missing authorization, busy resources and failed dependencies remain visible",async()=>{
 const f=fixture();f.binding.operations[0].authorized=false;
 let r=await resolve(f);assert.equal(row(r,"audit").reason,"HANDLER_OR_PERMISSION_UNAVAILABLE");assert.equal(row(r,"render").selectable,false);
 f.binding.operations[0].authorized=true;f.snapshot.active_locks=["render"];
 r=await resolve(f);assert.equal(row(r,"render").reason,"RESOURCE_BUSY");
});
test("dependency cycles are not selectable",async()=>{
 const f=fixture();f.binding.operations[0].prerequisites=["render"];
 const r=await resolve(f);assert.equal(row(r,"audit").selectable,false);assert.equal(row(r,"render").selectable,false);
});
test("transport challenge must match; projection excludes evidence pointers and raw probe fields",async()=>{
 const f=fixture();f.snapshot.secret="private-fixture";const r=await resolve(f);
 assert.ok(!JSON.stringify(r.projection).includes("private-fixture"));assert.ok(!JSON.stringify(r.projection).includes("probe-receipt"));
 const bad=createIemHostMatrix({clock:()=>now,readBinding:async()=>f.binding,probeHost:async()=>({...f.snapshot,challenge:"wrong"})});
 assert.equal((await bad.resolve({envelope:f.envelope,executor_id:f.host})).code,"HOST_NOT_VERIFIED");
});
