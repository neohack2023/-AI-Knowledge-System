import assert from "node:assert/strict";
import test from "node:test";
import {DatabaseSync} from "node:sqlite";
import {compileIemDiagnosticManifest} from "../server/workflows/iem-multi-dispatch.mjs";
import {IemManifestStore,iemManifestSchema} from "../server/workflows/iem-manifest-store.mjs";
function fixture(){
 const sql=new DatabaseSync(":memory:");sql.exec(iemManifestSchema);
 const db={prepare:q=>({bind:(...v)=>({first:async()=>sql.prepare(q).get(...v)??null})})};
 const manifest={batch_id:"batch",scope_key:"scope-a",operations:["a","b"].map(id=>({id,requires:id==="b"?["a"]:[],request:{schema_version:1,scope_key:"scope-a",source_execution_id:id,matrix_id:"m",registry_revision:"r",handoff_revision:"h",state_fingerprint:"f",strategy:"Adaptive",budget:"Balanced",failure_policy:"Pivot",explicit_ids:["RERUN_DIAGNOSTIC"],confirmed_ids:["RERUN_DIAGNOSTIC"],private_note:"must-not-persist"}}))};
 const c=compileIemDiagnosticManifest(manifest),approval={approved:true,batch_id:"batch",scope_key:"scope-a",digest:c.digest,approval_ref:"approval"};
 return {sql,db,store:new IemManifestStore(db),c,approval,manifest};
}
test("manifest is canonical, minimal and immutable",async()=>{
 const f=fixture();assert.equal(f.c.state,"READY");assert.equal(compileIemDiagnosticManifest({...f.manifest,operations:[...f.manifest.operations].reverse()}).digest,f.c.digest);
 await f.store.create(f.c,f.approval);assert.equal((await new IemManifestStore(f.db).read("scope-a","batch")).compiled.digest,f.c.digest);
 assert.ok(!f.sql.prepare("SELECT manifest_json FROM iem_batch_manifests").get().manifest_json.includes("must-not-persist"));
 assert.equal(await f.store.read("scope-b","batch"),null);
 await assert.rejects(()=>f.store.create(f.c,{...f.approval,digest:"other"}));
 const changed=structuredClone(f.manifest);changed.operations[1].requires=[];
 const c2=compileIemDiagnosticManifest(changed);await assert.rejects(()=>f.store.create(c2,{...f.approval,digest:c2.digest}),/MANIFEST_CONFLICT/);
});
test("atomic batch claim and persistent cancellation",async()=>{
 const f=fixture();await f.store.create(f.c,f.approval);
 const s=new IemManifestStore(f.db);
 const cs=await Promise.all([f.store.claim("scope-a","batch",f.c.digest),s.claim("scope-a","batch",f.c.digest)]);
 assert.equal(cs.filter(Boolean).length,1);const owner=cs.find(Boolean);
 const cancelled=await s.cancel("scope-a","batch");assert.equal(cancelled.state,"CANCEL_REQUESTED");
 assert.equal((await f.store.finish("scope-a","batch",owner.token,"COMPLETED")).state,"RECONCILE_REQUIRED");
 assert.equal((await s.read("scope-a","batch")).cancel_requested,true);assert.equal(await s.claim("scope-a","batch",f.c.digest),null);
});
test("cancel before dispatch blocks claim and scope substitution",async()=>{
 const f=fixture();await f.store.create(f.c,f.approval);
 assert.equal(await f.store.cancel("scope-b","batch"),null);assert.equal((await f.store.cancel("scope-a","batch")).state,"CANCELLED");
 assert.equal(await f.store.claim("scope-a","batch",f.c.digest),null);
});
