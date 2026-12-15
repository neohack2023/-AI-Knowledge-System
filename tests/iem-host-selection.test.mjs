import test from "node:test";
import assert from "node:assert/strict";
import {resolveHostSelection,hostSelectionRequest} from "../shared/iem-host-selection.mjs";
const row=(id,prerequisites=[],selectable=true,approval_required=false)=>({id,prerequisites,selectable,approval_required});
const projection={schema_version:1,scope_key:"project-a",source_execution_id:"parent",executor_id:"executor-a",matrix_id:"matrix",registry_revision:"r",handoff_revision:"h",state_fingerprint:"f",expires_at:"2026-01-01T01:00:00Z",budgets:["Light"],rows:[row("inspect"),row("build",["inspect"]),row("release",["build"],true,true),row("render",[],false)]};
const now=Date.parse("2026-01-01T00:00:00Z");
const input={selection_id:"s",explicit_ids:["release"],confirmed_ids:["release"],strategy:"Adaptive",budget:"Light",failure_policy:"Pivot"};
test("same host projection drives dependency and approval preview",()=>{
 const r=resolveHostSelection(projection,["release"]);
 assert.deepEqual(r.resolved_ids,["inspect","build","release"]);
 assert.deepEqual(r.approval_ids,["release"]);
 assert.deepEqual(r.added_ids,["inspect","build"]);
});
test("selection cannot include unavailable row, unknown row or cycle",()=>{
 assert.equal(resolveHostSelection(projection,["render"]).state,"BLOCKED");
 assert.equal(resolveHostSelection(projection,["unknown"]).state,"BLOCKED");
 const p={...projection,rows:[row("a",["b"]),row("b",["a"])]};
 assert.equal(resolveHostSelection(p,["a"]).state,"BLOCKED");
});
test("request retains host-derived revision bindings, requires confirmation and expiry",()=>{
 assert.equal(hostSelectionRequest(projection,input,now).state,"CONFIRM_DEPENDENCIES");
 const r=hostSelectionRequest(projection,{...input,confirmed_ids:["release","inspect","build"]},now);
 assert.equal(r.state,"READY");assert.equal(r.request.state_fingerprint,"f");
 assert.equal(r.request.scope_key,"project-a");
 assert.equal(hostSelectionRequest(projection,{...input,budget:"Intensive"},now).state,"BLOCKED");
 assert.equal(hostSelectionRequest(projection,input,Date.parse(projection.expires_at)).code,"PROJECTION_EXPIRED");
});
