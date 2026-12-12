import assert from "node:assert/strict";
import test from "node:test";
import {Miniflare} from "miniflare";
import {createIemCandidateRuntime} from "../server/workflows/iem-runtime-factory.ts";
import {executionHistorySchemaStatements} from "../server/workflows/d1-execution-history-store.ts";
import {iemReservationSchema} from "../server/workflows/iem-reservation-store.mjs";
import {executeIemDiagnosticBatch} from "../server/workflows/iem-multi-dispatch.mjs";
const wf="internal-runtime-diagnostic",cmd="RERUN_DIAGNOSTIC",scope="scope-a";
test("real kernel executes two dependent operations in local D1 with replay and scope isolation",async()=>{
 const mf=new Miniflare({modules:true,script:"export default {fetch(){return new Response('ok')}}",d1Databases:{DB:"iem-multi"}});
 try{
  const db=await mf.getD1Database("DB");
  for(const ddl of [...executionHistorySchemaStatements,...iemReservationSchema])await db.prepare(ddl).run();
  const resolver=id=>id===wf?"cap:internal-runtime-diagnostic":null;
  const {runtime,store,history}=await createIemCandidateRuntime(db,resolver);
  const ops=[];
  for(const id of ["a","b"]){
   const p=await runtime.createExecution({workflow_id:wf,scope_key:scope,mode:"LIVE",input:{fixture:true}});
   await runtime.runToCompletion(p.execution.execution_id);
   ops.push({id,requires:id==="b"?["a"]:[],request:{schema_version:1,source_execution_id:p.execution.execution_id,scope_key:scope,matrix_id:"m",registry_revision:"r",handoff_revision:"h",state_fingerprint:"f",explicit_ids:[cmd],confirmed_ids:[cmd],strategy:"Adaptive",budget:"Balanced",failure_policy:"Pivot"}});
  }
  const loadContext=async(parent,r)=>({scope_verified:true,source_execution_id:r.source_execution_id,scope_key:scope,matrix_id:"m",registry_revision:"r",handoff_revision:"h",state_fingerprint:"f",mode:"LIVE",parent_status:"COMPLETED",cancelled:false,hold:false,now:new Date().toISOString(),expires_at:new Date(Date.now()+60000).toISOString(),active_locks:[],operations:[{command:cmd,target_workflow_id:wf,scope_key:scope,available:true,executor_id:"test",prerequisites:[],locks:["cpu"]}],hosts:[{id:"test",available:true,hold:false,allowed_scopes:[scope],budgets:["Balanced"]}]});
  let approved=null,held=false;
  const authorizeManifest=async p=>{approved??=p.digest;return p.digest===approved};
  const args={runtime,store,history,loadContext,manifest:{batch_id:"batch",scope_key:scope,operations:[...ops].reverse()},authorizeManifest,readBatchHold:async()=>held};
  const count=async()=> (await db.prepare("SELECT COUNT(*) AS n FROM workflow_executions WHERE parent_execution_id IS NOT NULL").first()).n;
  assert.equal((await executeIemDiagnosticBatch({...args,authorizeManifest:async()=>false})).code,"MANIFEST_UNAUTHORIZED");
  assert.equal(await count(),0);
  held=true;assert.equal((await executeIemDiagnosticBatch(args)).code,"BATCH_HELD");held=false;
  const out=await executeIemDiagnosticBatch(args);assert.equal(out.state,"COMPLETED");
  assert.deepEqual(out.operations.map(o=>o.id),["a","b"]);assert.equal(await count(),2);
  const fresh=await createIemCandidateRuntime(db,resolver);
  const replay=await executeIemDiagnosticBatch({...args,...fresh});
  assert.deepEqual(replay.operations,out.operations);assert.equal(await count(),2);
  assert.equal((await executeIemDiagnosticBatch({...args,manifest:{...args.manifest,scope_key:"scope-b"}})).code,"INVALID_OPERATION");
  assert.equal((await executeIemDiagnosticBatch({...args,manifest:{...args.manifest,operations:ops.map(o=>({...o,requires:o.id==="a"?["b"]:["a"]}))}})).code,"DEPENDENCY_INVALID");
  assert.equal(await count(),2);
 }finally{await mf.dispose()}
});
