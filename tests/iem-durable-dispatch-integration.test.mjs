import assert from "node:assert/strict";
import test from "node:test";
import { Miniflare } from "miniflare";
import { WorkflowExecutionKernel } from "../server/workflows/kernel.ts";
import { DurableWorkflowRuntime } from "../server/workflows/durable-runtime.ts";
import { D1ExecutionHistoryStore, executionHistorySchemaStatements } from "../server/workflows/d1-execution-history-store.ts";
import { IemReservationStore, iemReservationSchema } from "../server/workflows/iem-reservation-store.mjs";
import { dispatchIemDiagnostic } from "../server/workflows/iem-dispatcher.mjs";
import { readFile } from "node:fs/promises";
import { reconcileIemDiagnostic } from "../server/workflows/iem-reconcile.mjs";
import { IemParentFence } from "../server/workflows/iem-parent-fence.mjs";
import { createIemCandidateRuntime } from "../server/workflows/iem-runtime-factory.ts";
const wf="internal-runtime-diagnostic",cmd="RERUN_DIAGNOSTIC",scope="scope-a";
for(const loseCompletion of [false,true])test(loseCompletion?"lost completion response reconciles original child in local D1":"candidate reserves and runs one real diagnostic through durable runtime and local D1",async()=>{
 const mf=new Miniflare({modules:true,script:"export default {fetch(){return new Response('ok')}}",d1Databases:{DB:"iem-test"}});
 try {
  const db=await mf.getD1Database("DB");
  const staged=await readFile(new URL("../db/iem/0001_candidate.sql",import.meta.url),"utf8");
  const statements=staged.split("--> statement-breakpoint").map(s=>s.trim().replace(/;$/,""));
  assert.deepEqual(statements,iemReservationSchema);
  for(const ddl of executionHistorySchemaStatements)await db.prepare(ddl).run();
  const resolver=id=>id===wf?"cap:internal-runtime-diagnostic":null;
  await assert.rejects(()=>createIemCandidateRuntime(db,resolver));
  for(const ddl of statements)await db.prepare(ddl).run();
  const {runtime}=await createIemCandidateRuntime(db,resolver);
  const created=await runtime.createExecution({workflow_id:wf,scope_key:scope,mode:"LIVE",input:{fixture:true}});
  const parent=await runtime.runToCompletion(created.execution.execution_id);
  assert.equal(parent.execution.status,"COMPLETED");
  const parentId=parent.execution.execution_id;
  const request={schema_version:1,selection_id:"test-selection",source_execution_id:parentId,scope_key:scope,matrix_id:"m",registry_revision:"r",handoff_revision:"h",state_fingerprint:"f",explicit_ids:[cmd],confirmed_ids:[cmd],strategy:"Adaptive",budget:"Balanced",failure_policy:"Pivot"};
  const loadContext=async()=>({scope_verified:true,source_execution_id:parentId,scope_key:scope,matrix_id:"m",registry_revision:"r",handoff_revision:"h",state_fingerprint:"f",mode:"LIVE",parent_status:"COMPLETED",cancelled:false,hold:false,now:new Date().toISOString(),expires_at:new Date(Date.now()+60000).toISOString(),active_locks:[],operations:[{command:cmd,target_workflow_id:wf,scope_key:scope,available:true,executor_id:"test",prerequisites:[],locks:["cpu"]}],hosts:[{id:"test",available:true,hold:false,allowed_scopes:[scope],budgets:["Balanced"]}]});
  const store=new IemReservationStore(db);
  if(loseCompletion){
    const finish=store.finish.bind(store);
    store.finish=async(id,token,outcome,reason)=>{
      if(outcome==="COMPLETED")throw Error("synthetic lost completion response before reservation update");
      return finish(id,token,outcome,reason);
    };
  }
  let result=await dispatchIemDiagnostic({runtime,store,loadContext,request});
  if(loseCompletion){
    assert.equal(result.state,"RECONCILE_REQUIRED");
    const history=await new D1ExecutionHistoryStore(db).initialize();
    result=await reconcileIemDiagnostic({store:new IemReservationStore(db),history,id:request});
  }
  assert.equal(result.state,"COMPLETED");
  const freshRuntime=new DurableWorkflowRuntime(new WorkflowExecutionKernel(),await new D1ExecutionHistoryStore(db).initialize(),id=>id===wf?"cap:internal-runtime-diagnostic":null,new IemParentFence(db));
  const receipt=await new IemReservationStore(db).get(request);
  assert.equal(receipt.child_execution_id,result.child_execution_id);
  const child=await freshRuntime.getExecution(receipt.child_execution_id);
  assert.equal(child.execution.output.diagnostic,"PASS");assert.equal(child.execution.parent_execution_id,parentId);
  assert.equal((await dispatchIemDiagnostic({runtime:freshRuntime,store:new IemReservationStore(db),loadContext,request})).state,"EXISTING_RECEIPT");
  const count=await db.prepare("SELECT COUNT(*) AS n FROM workflow_executions WHERE parent_execution_id=?").bind(parentId).first();
  assert.equal(count.n,1);
  await assert.rejects(()=>freshRuntime.selectNextAction(parentId,cmd),e=>e.code==="IEM_FENCE_CONFLICT");
  await assert.rejects(()=>freshRuntime.start(receipt.child_execution_id),e=>e.code==="IEM_FENCE_CONFLICT");
 }finally{await mf.dispose();}
});
