import assert from "node:assert/strict";
import test from "node:test";
import { WorkflowExecutionKernel } from "../server/workflows/kernel.ts";
import { planIemBatch, projectIemReceipt, iemTextMenu } from "../server/workflows/iem-planner.mjs";

test("IEM plans from real kernel envelopes and projects existing child receipts without dispatch", async () => {
  const kernel = new WorkflowExecutionKernel();
  const workflow = "internal-runtime-diagnostic";
  for (const scope of ["scope-a","scope-b"]) {
    let snapshot = kernel.createExecution({workflow_id:workflow,scope_key:scope,mode:"LIVE",input:{fixture:true}});
    const id = snapshot.execution.execution_id;
    snapshot = await kernel.start(id);
    while (snapshot.execution.status==="RUNNING") snapshot=await kernel.advance(id);
    assert.equal(snapshot.execution.status,"COMPLETED");
    const envelope=snapshot.execution.next_action_envelope;
    assert.deepEqual(iemTextMenu(envelope).filter(a=>a.selectable).map(a=>a.id),["RERUN_DIAGNOSTIC"]);
    const context={matrix_id:"matrix",registry_revision:"fixture-r",handoff_revision:"fixture-h",state_fingerprint:"fixture-f",scope_verified:true,scope_key:scope,source_execution_id:id,mode:"LIVE",parent_status:"COMPLETED",cancelled:false,hold:false,now:new Date().toISOString(),expires_at:new Date(Date.now()+60000).toISOString(),active_locks:[],operations:[{command:"RERUN_DIAGNOSTIC",target_workflow_id:workflow,scope_key:scope,available:true,executor_id:"fixture",prerequisites:[],locks:["cpu"]}],hosts:[{id:"fixture",available:true,hold:false,allowed_scopes:[scope],budgets:["Balanced"]}]};
    const request={schema_version:1,selection_id:"selection",scope_key:scope,source_execution_id:id,matrix_id:"matrix",registry_revision:"fixture-r",handoff_revision:"fixture-h",state_fingerprint:"fixture-f",explicit_ids:["RERUN_DIAGNOSTIC"],confirmed_ids:["RERUN_DIAGNOSTIC"],strategy:"Adaptive",budget:"Balanced",failure_policy:"Pivot"};
    const plan=planIemBatch({envelope,context,request});
    assert.equal(plan.state,"PLAN_READY");
    assert.equal(plan.dispatch,false);
    assert.equal(kernel.snapshot(id).execution.selected_next_action,null);
    // Existing authorized single-action transition is the control; IEM has not dispatched it.
    kernel.selectNextAction(id,"RERUN_DIAGNOSTIC");
    const child=kernel.spawnSelectedNextAction(id,{fixture:true});
    assert.equal(child.execution.parent_execution_id,id);
    const projection=projectIemReceipt(child,scope,id);
    assert.equal(projection.status,"QUEUED");
    assert.equal(projectIemReceipt(child,scope==="scope-a"?"scope-b":"scope-a",id),null);
    const cancelled=kernel.cancel(child.execution.execution_id);
    assert.equal(projectIemReceipt(cancelled,scope,id).status,"CANCELLED");
  }
});
