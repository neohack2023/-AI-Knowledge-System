// Server-owned admission binding. Only the existing in-process diagnostic
// handler is supported. A host being online does not confer execution authority.
const wf="internal-runtime-diagnostic",cmd="RERUN_DIAGNOSTIC";
export function createIemDiagnosticContext({runtime,listCapabilities,readAdmission}){
 if(typeof listCapabilities!=="function"||typeof readAdmission!=="function")throw Error("ADMISSION_PROVIDER_REQUIRED");
 return async(snapshot,request)=>{
  const e=snapshot.execution,s=e.scope_key;
  const a=await readAdmission({scope_key:s,parent_id:e.execution_id});
  const c=(await listCapabilities()).filter(x=>x.capability_id==="cap:internal-runtime-diagnostic");
  const h=runtime.listLiveWorkflows().filter(x=>x.workflow_id===wf);
  const scopeAllowed=(xs)=>Array.isArray(xs)&&(xs.includes("*")||xs.includes(s));
  const now=Date.now(),expires=Date.parse(a?.expires_at);
  const cap=c.length===1?c[0]:null,handler=h.length===1?h[0]:null;
  const ready=a?.scope_verified===true&&a.scope_key===s&&a.parent_id===e.execution_id&&
    a.executor_id==="server-diagnostic"&&a.executor_available===true&&a.hold===false&&a.cancelled===false&&
    Number.isFinite(expires)&&expires>now&&Array.isArray(a.active_locks)&&Array.isArray(a.budgets)&&
    e.mode==="LIVE"&&e.status==="COMPLETED"&&e.workflow_id===wf&&
    cap?.status==="ACTIVE"&&cap.workflow_id===wf&&cap.autonomy_band==="A0"&&cap.approval_required===false&&
    cap.trust_level==="INTERNAL_NATIVE"&&cap.data_access==="EXECUTION_LOCAL"&&cap.execution_modes?.includes("LIVE")&&
    cap.health?.status==="VERIFIED"&&(cap.health.expires_at===null||Date.parse(cap.health.expires_at)>now)&&
    scopeAllowed(cap.scope_allowlist)&&Array.isArray(cap.scope_denylist)&&!cap.scope_denylist.includes(s)&&!cap.scope_denylist.includes("*")&&
    handler?.supports_cancel===true&&scopeAllowed(handler.allowed_scope_keys);
  return {scope_verified:ready===true,scope_key:s,source_execution_id:e.execution_id,
    matrix_id:a?.matrix_id,registry_revision:a?.registry_revision,handoff_revision:a?.handoff_revision,state_fingerprint:a?.state_fingerprint,
    mode:e.mode,parent_status:e.status,cancelled:a?.cancelled,hold:!ready,now:new Date(now).toISOString(),expires_at:a?.expires_at,
    active_locks:a?.active_locks??[],operations:ready?[{command:cmd,target_workflow_id:wf,scope_key:s,available:true,executor_id:"server-diagnostic",prerequisites:[],locks:["diagnostic-cpu"]}]:[],
    hosts:ready?[{id:"server-diagnostic",available:true,hold:false,allowed_scopes:[s],budgets:a.budgets}]:[]};
 };
}
