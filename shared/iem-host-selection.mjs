// The same pure selection model is usable by cockpit, mobile or text adapters.
// No selection is an execution authorization; the server must rediscover and plan.
export function resolveHostSelection(projection, explicitIds) {
  if(projection?.schema_version!==1||!Array.isArray(projection.rows)||
     !Array.isArray(explicitIds)||new Set(explicitIds).size!==explicitIds.length)
    return {state:"BLOCKED",code:"INVALID_SELECTION"};
  const rows=new Map(projection.rows.map(r=>[r.id,r]));
  if(rows.size!==projection.rows.length)return {state:"BLOCKED",code:"DUPLICATE_ROW"};
  const seen=new Set(),visiting=new Set(),ordered=[];
  function visit(id){
    if(seen.has(id))return true;
    const r=rows.get(id);
    if(visiting.has(id)||r?.selectable!==true||!Array.isArray(r.prerequisites))return false;
    visiting.add(id);
    for(const dep of [...r.prerequisites].sort())if(!visit(dep))return false;
    visiting.delete(id);seen.add(id);ordered.push(id);return true;
  }
  for(const id of [...explicitIds].sort())if(!visit(id))return {state:"BLOCKED",code:"INELIGIBLE_OR_CYCLIC"};
  return {state:"READY",explicit_ids:[...explicitIds].sort(),resolved_ids:ordered,
    added_ids:ordered.filter(id=>!explicitIds.includes(id)),
    approval_ids:ordered.filter(id=>rows.get(id).approval_required===true)};
}
export function hostSelectionRequest(projection,input,now=Date.now()){
  const p=projection;
  if(!Number.isFinite(Date.parse(p?.expires_at))||!Number.isFinite(now)||now>=Date.parse(p.expires_at))
    return {state:"BLOCKED",code:"PROJECTION_EXPIRED"};
  const closure=resolveHostSelection(p,input.explicit_ids);
  if(closure.state!=="READY")return closure;
  const strategies=["Sequential","Parallel","Adaptive","Experimental"];
  const failures=["Stop","Retry bounded","Pivot","Continue independent"];
  if(!closure.explicit_ids.length||!p.budgets?.includes(input.budget)||
     !strategies.includes(input.strategy)||!failures.includes(input.failure_policy)||
     typeof input.selection_id!=="string"||!input.selection_id||
     !Array.isArray(input.confirmed_ids)||new Set(input.confirmed_ids).size!==input.confirmed_ids.length)
    return {state:"BLOCKED",code:"INVALID_SELECTION"};
  if(input.strategy==="Experimental"&&closure.explicit_ids.some(id=>!p.experimental_options?.some(o=>o.id===id&&o.budget===input.budget)))return {state:"BLOCKED",code:"EXPERIMENT_DEFINITION_REQUIRED"};
  const hasSources=p.source_options!==undefined;
  if(hasSources){
    const picked=input.selected_sources;
    if(!Array.isArray(p.source_options)||!Array.isArray(picked)||new Set(picked).size!==picked.length||picked.some(id=>!p.source_options.some(r=>r.id===id&&r.selectable===true)))return {state:"BLOCKED",code:"SOURCE_NOT_ELIGIBLE"};
    if(closure.resolved_ids.some(id=>(p.rows.find(r=>r.id===id)?.required_sources??[]).some(s=>!picked.includes(s))))return {state:"BLOCKED",code:"REQUIRED_SOURCE_NOT_SELECTED"};
  }else if(input.selected_sources!==undefined)return {state:"BLOCKED",code:"SOURCE_DISCOVERY_REQUIRED"};
  if(JSON.stringify([...input.confirmed_ids].sort())!==JSON.stringify([...closure.resolved_ids].sort()))
    return {...closure,state:"CONFIRM_DEPENDENCIES"};
  return {state:"READY",request:{schema_version:1,selection_id:input.selection_id,
    matrix_id:p.matrix_id,scope_key:p.scope_key,source_execution_id:p.source_execution_id,
    registry_revision:p.registry_revision,handoff_revision:p.handoff_revision,state_fingerprint:p.state_fingerprint,
    explicit_ids:closure.explicit_ids,confirmed_ids:closure.resolved_ids,
    budget:input.budget,strategy:input.strategy,failure_policy:input.failure_policy,...(hasSources?{selected_sources:[...input.selected_sources].sort()}: {})}};
}
