import assert from "node:assert/strict";
import test from "node:test";
import {Miniflare} from "miniflare";
import {createIemCandidateRuntime} from "../server/workflows/iem-runtime-factory.ts";
import {executionHistorySchemaStatements} from "../server/workflows/d1-execution-history-store.ts";
import {internalRuntimeDiagnosticCapability} from "../server/capabilities/native-definitions.ts";
import {iemReservationSchema} from "../server/workflows/iem-reservation-store.mjs";
import {IemManifestStore,iemManifestSchema} from "../server/workflows/iem-manifest-store.mjs";
import {IemCandidateService} from "../server/workflows/iem-candidate-service.mjs";
import {createIemDiagnosticContext} from "../server/workflows/iem-executor-binding.mjs";
import {createIemCandidateControls} from "../server/workflows/iem-candidate-controls.mjs";
import {compileIemDiagnosticManifest} from "../server/workflows/iem-multi-dispatch.mjs";
const scope="scope-a",wf="internal-runtime-diagnostic",cmd="RERUN_DIAGNOSTIC";
async function fixture(fn){
 const mf=new Miniflare({modules:true,script:"export default {fetch(){return new Response('ok')}}",d1Databases:{DB:"iem-controls"}});
 try{
  const db=await mf.getD1Database("DB");
  for(const ddl of [...executionHistorySchemaStatements,...iemReservationSchema,iemManifestSchema])await db.prepare(ddl).run();
  const resolver=id=>id===wf?"cap:internal-runtime-diagnostic":null;
  const runtimeBundle=await createIemCandidateRuntime(db,resolver),{runtime,store}=runtimeBundle;
  const menu=[];
  for(const id of ["a","b"]){
   const p=await runtime.createExecution({workflow_id:wf,scope_key:scope,mode:"LIVE",input:{fixture:true}});
   await runtime.runToCompletion(p.execution.execution_id);
   menu.push({id,requires:id==="b"?["a"]:[],request:{schema_version:1,source_execution_id:p.execution.execution_id,scope_key:scope,matrix_id:"m",registry_revision:"r",handoff_revision:"h",state_fingerprint:"f",explicit_ids:[cmd],confirmed_ids:[cmd],strategy:"Adaptive",budget:"Balanced",failure_policy:"Pivot"}});
  }
  const manifest={scope_key:scope,batch_id:"batch",operations:menu};
  const compiled=compileIemDiagnosticManifest(manifest),manifests=new IemManifestStore(db);
  let revoked=false,held=false,afterFirst=null;
  const authorize=async p=>({...p,approved:!revoked&&p.digest===compiled.digest,approval_ref:"approval-1"});
  const checkApproval=async p=>!revoked&&p.scope_key===scope&&p.digest===compiled.digest&&p.approval_ref==="approval-1";
  const readHold=async s=>{
   if(afterFirst&&(await store.get(compiled.members[0]))?.state==="COMPLETED"){const hook=afterFirst;afterFirst=null;await hook();}
   return held||s!==scope;
  };
  const make=async bundle=>new IemCandidateService({...bundle,manifests:new IemManifestStore(db),authorize,checkApproval,readHold,
   loadContext:createIemDiagnosticContext({runtime:bundle.runtime,listCapabilities:()=>[internalRuntimeDiagnosticCapability],
    readAdmission:async ({scope_key,parent_id})=>({scope_verified:scope_key===scope,scope_key,parent_id,executor_id:"server-diagnostic",executor_available:true,hold:held,cancelled:false,matrix_id:"m",registry_revision:"r",handoff_revision:"h",state_fingerprint:"f",expires_at:new Date(Date.now()+60000).toISOString(),active_locks:[],budgets:["Balanced"]})})});
  const service=await make(runtimeBundle),session={scope_key:scope,batch_id:"batch",csrf:"test-csrf"};
  const controls=createIemCandidateControls({service,authenticate:async req=>req.headers.get("x-test-session")==="authenticated"?session:null,getMenu:async()=>menu});
  const post=(action,ids=[],csrf="test-csrf")=>controls(new Request("http://localhost/iem",{method:"POST",headers:{"x-test-session":"authenticated","content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams([["action",action],["csrf",csrf],...ids.map(x=>["operation",x])])}));
  const count=async()=> (await db.prepare("SELECT COUNT(*) AS n FROM workflow_executions WHERE parent_execution_id IS NOT NULL").first()).n;
  await fn({service,manifest,manifests,controls,post,count,compiled,makeFresh:async()=>make(await createIemCandidateRuntime(db,resolver)),setHeld:()=>held=true,revoke:()=>revoked=true,onFirst:f=>afterFirst=f});
 }finally{await mf.dispose()}
}
test("rendered candidate forms select, prepare, execute, refresh and replay actual durable workflow receipts",()=>fixture(async f=>{
 assert.equal((await f.controls(new Request("http://localhost/iem"))).status,403);
 const page=await f.controls(new Request("http://localhost/iem",{headers:{"x-test-session":"authenticated"}}));
 assert.match(await page.text(),/type="checkbox".*Prepare selected operations/);
 assert.equal((await f.post("prepare",["a","b"],"wrong")).status,403);
 assert.equal((await f.post("prepare",["b"])).status,400);
 assert.match(await (await f.post("prepare",["a","b"])).text(),/Batch state: <strong>READY/);
 assert.equal(await f.count(),0);
 const html=await (await f.post("execute")).text();
 assert.match(html,/Batch state: <strong>COMPLETED/);assert.match(html,/Verified diagnostics: 2 \/ 2/);
 assert.equal(await f.count(),2);
 const fresh=await f.makeFresh(),status=await fresh.execute(scope,"batch");
 assert.equal(status.verified_count,2);assert.equal(await f.count(),2);
 assert.equal(await fresh.status("scope-b","batch"),null);
 assert.match(await (await f.post("refresh")).text(),/Verified diagnostics: 2 \/ 2/);
 assert.ok(!JSON.stringify(status).includes("owner_token"));assert.ok(!JSON.stringify(status).includes("input_sha256"));
}));
test("cancel before execution is durable and prevents every child",()=>fixture(async f=>{
 await f.post("prepare",["a","b"]);assert.match(await (await f.post("cancel")).text(),/Batch state: <strong>CANCELLED/);
 await f.post("execute");assert.equal(await f.count(),0);
 assert.equal((await (await f.makeFresh()).status(scope,"batch")).cancel_requested,true);
}));
test("cancel after verified prerequisite preserves its child and stops successor",()=>fixture(async f=>{
 await f.service.prepare(f.manifest);
 f.onFirst(()=>f.manifests.cancel(scope,"batch"));
 const out=await f.service.execute(scope,"batch");
 assert.equal(out.state,"CANCELLED");assert.equal(out.verified_count,1);assert.equal(out.operations[1].state,"NOT_STARTED");
 assert.equal(await f.count(),1);assert.equal((await (await f.makeFresh()).execute(scope,"batch")).state,"CANCELLED");
 assert.equal(await f.count(),1);
}));
test("new resource hold after prerequisite blocks successor and records partial completion",()=>fixture(async f=>{
 await f.service.prepare(f.manifest);f.onFirst(async()=>f.setHeld());
 const out=await f.service.execute(scope,"batch");assert.equal(out.state,"BLOCKED");assert.equal(out.verified_count,1);assert.equal(await f.count(),1);
}));
test("revoked approval prevents execution of prepared selection",()=>fixture(async f=>{
 await f.service.prepare(f.manifest);f.revoke();assert.equal((await f.service.execute(scope,"batch")).code,"APPROVAL_OR_HOLD");assert.equal(await f.count(),0);
}));
