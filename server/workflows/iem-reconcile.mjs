// Read authoritative durable history only. No execution, retry or owner takeover.
const wf="internal-runtime-diagnostic";
const hold=code=>({state:"RECONCILE_REQUIRED",code});
function valid(bundle,scope,id){
 const e=bundle?.execution,events=bundle?.events;
 return e?.execution_id===id&&e.scope_key===scope&&e.mode==="LIVE"&&e.workflow_id===wf&&
   e.authority_state==="execution_truth"&&Array.isArray(events)&&events.length>0&&
   events.every((v,i)=>v.execution_id===id&&v.scope_key===scope&&v.workflow_id===wf&&v.sequence===i+1)&&
   events.at(-1).status===e.status;
}
export async function reconcileIemDiagnostic({store,history,id}){
 const r=await store.get(id);
 if(!r)return hold("RESERVATION_NOT_FOUND");
 if(r.state!=="RECONCILE_REQUIRED")return {state:r.state,receipt:r};
 if(history.getBackendState().state!=="DURABLE_AVAILABLE")return hold("HISTORY_UNAVAILABLE");
 const p=await history.getByExecutionId(id.source_execution_id);
 if(!valid(p,id.scope_key,id.source_execution_id)||p.execution.status!=="COMPLETED")return hold("PARENT_UNVERIFIED");
 const links=p.links?.filter(l=>l.link_id==="runtime-state:"+id.source_execution_id&&l.scope_key===id.scope_key&&l.metadata?.kind==="KERNEL_STATE")??[];
 const s=links.length===1?links[0].metadata.selected_next_action:null;
 if(s?.command!=="RERUN_DIAGNOSTIC"||s.target_workflow_id!==wf||!s.child_execution_id)return hold("CHILD_LINK_UNVERIFIED");
 const childId=s.child_execution_id;
 if(r.child_execution_id&&r.child_execution_id!==childId)return hold("CHILD_ID_CONFLICT");
 const c=await history.getByExecutionId(childId);
 if(!valid(c,id.scope_key,childId)||c.execution.parent_execution_id!==id.source_execution_id||
   c.execution.input?.iem_selection_id!==id.selection_id||
   c.execution.input?.follow_up?.parent_execution_id!==id.source_execution_id||
   c.execution.input?.follow_up?.command!=="RERUN_DIAGNOSTIC")return hold("CHILD_UNVERIFIED");
 const outcome=c.execution.status==="CANCELLED"?"CANCELLED":
   c.execution.status==="COMPLETED"&&c.execution.output?.diagnostic==="PASS"&&!r.cancel_requested?"COMPLETED":null;
 if(!outcome||history.getBackendState().state!=="DURABLE_AVAILABLE")return hold("TERMINAL_EVIDENCE_INSUFFICIENT");
 return await store.settle(id,r,childId,outcome)??hold("CONCURRENT_CHANGE");
}
