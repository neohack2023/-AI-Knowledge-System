import { createHash } from "node:crypto";
import {compileIemExperiments} from "./iem-experimental.mjs";

// Planning only. All context except request must come from trusted registry,
// parent execution, authorization, resource and receipt stores. No dispatch.
const strategies = new Set(["Sequential","Parallel","Adaptive","Experimental"]);
const budgets = new Set(["Light","Balanced","Intensive"]);
const failures = new Set(["Stop","Retry bounded","Pivot","Continue independent"]);
const gated = new Set(["A3","A4","A5"]);
const statuses = new Set(["QUEUED","RUNNING","WAITING","APPROVAL_REQUIRED","PAUSED","COMPLETED","FAILED","CANCELLED"]);
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const nonempty = x => typeof x === "string" && x.length > 0;
const fail = code => ({state:"BLOCKED",code,authority:"NONE",dispatch:false});
const distinct = xs => Array.isArray(xs) && xs.every(nonempty) && new Set(xs).size === xs.length;
const sorted = xs => [...xs].sort();

export function planIemBatch({envelope,context,request,prior=null}) {
  if (!envelope || !context || !request || request.schema_version!==1) return fail("UNSUPPORTED_CONTRACT");
  if (!nonempty(context.matrix_id) || !nonempty(context.registry_revision) || !nonempty(context.handoff_revision) ||
      !nonempty(context.state_fingerprint) || !nonempty(request.selection_id)) return fail("MISSING_IDENTITY");
  if (context.scope_verified!==true || request.scope_key!==context.scope_key ||
      envelope.scope_key!==context.scope_key || request.source_execution_id!==envelope.execution_id ||
      context.source_execution_id!==envelope.execution_id) return fail("SCOPE_OR_PARENT_MISMATCH");
  if (context.mode!=="LIVE" || context.parent_status!=="COMPLETED") return fail("PARENT_NOT_ELIGIBLE");
  if (context.cancelled!==false || context.hold!==false) return fail("ACTIVE_OR_UNKNOWN_HOLD");
  if (request.matrix_id!==context.matrix_id || request.registry_revision!==context.registry_revision ||
      request.handoff_revision!==context.handoff_revision || request.state_fingerprint!==context.state_fingerprint)
    return fail("STALE_SELECTION");
  const now=Date.parse(context.now),expires=Date.parse(context.expires_at),generated=Date.parse(envelope.generated_at);
  if (![now,expires,generated].every(Number.isFinite) || generated>now || now>=expires || expires<=generated)
    return fail("EXPIRED_OR_INVALID_TIME");
  if (!strategies.has(request.strategy) || !budgets.has(request.budget) || !failures.has(request.failure_policy) ||
      !distinct(request.explicit_ids) || request.explicit_ids.length===0 ||
      !distinct(request.confirmed_ids)) return fail("INVALID_SELECTION");
  if (!Array.isArray(envelope.available_actions) || !Array.isArray(envelope.blocked_actions) ||
      !Array.isArray(context.operations) || !Array.isArray(context.hosts) || !distinct(context.active_locks))
    return fail("MISSING_TRUSTED_REGISTRY");
  const sourceMode=context.source_options!==undefined;
  if(sourceMode&&(!Array.isArray(context.source_options)||!distinct(context.source_options.map(r=>r.id))||!distinct(request.selected_sources)))return fail("INVALID_SOURCE_SELECTION");
  if(!sourceMode&&request.selected_sources!==undefined)return fail("SOURCE_DISCOVERY_REQUIRED");
  const selectedSources=sourceMode?sorted(request.selected_sources):[];
  if(sourceMode&&selectedSources.some(id=>!context.source_options.some(r=>r.id===id&&r.selectable===true)))return fail("SOURCE_NOT_ELIGIBLE");
  const allowed=new Map(envelope.available_actions.map(a=>[a.command,a]));
  const blocked=new Set(envelope.blocked_actions.map(a=>a.command));
  const metadata=new Map(context.operations.map(a=>[a.command,a]));
  const hosts=new Map(context.hosts.map(h=>[h.id,h]));
  if (allowed.size!==envelope.available_actions.length || metadata.size!==context.operations.length ||
      hosts.size!==context.hosts.length || [...allowed.keys()].some(k=>blocked.has(k))) return fail("AMBIGUOUS_REGISTRY");
  const seen=new Set(), visiting=new Set(), ordered=[];
  let error=null;
  function visit(id) {
    if (error || seen.has(id)) return;
    if (visiting.has(id)) {error="DEPENDENCY_CYCLE";return;}
    const a=allowed.get(id), m=metadata.get(id);
    if (blocked.has(id) || !a || !m || a.terminal || !a.target_workflow_id ||
        !["A0","ADV","A3","A4","A5"].includes(a.autonomy) || typeof a.requires_approval!=="boolean" ||
        m.target_workflow_id!==a.target_workflow_id || m.scope_key!==context.scope_key ||
        m.available!==true || !distinct(m.prerequisites) || !distinct(m.locks) || m.locks.length===0) {
      error="OPERATION_NOT_ELIGIBLE";return;
    }
    const h=hosts.get(m.executor_id);
    if (!h || h.available!==true || h.hold!==false || !Array.isArray(h.allowed_scopes) ||
        !h.allowed_scopes.includes(context.scope_key) || !Array.isArray(h.budgets) ||
        !h.budgets.includes(request.budget)) {error="EXECUTOR_NOT_ELIGIBLE";return;}
    if((m.required_sources!==undefined&&(!sourceMode||!distinct(m.required_sources)||m.required_sources.some(s=>!selectedSources.includes(s))))) {error="REQUIRED_SOURCE_NOT_SELECTED";return;}
    if (m.locks.some(l=>context.active_locks.includes(l))) {error="RESOURCE_BUSY";return;}
    visiting.add(id);sorted(m.prerequisites).forEach(visit);visiting.delete(id);
    if (!error) {seen.add(id);ordered.push(id);}
  }
  sorted(request.explicit_ids).forEach(visit);
  if (error) return fail(error);
  const explicit=sorted(request.explicit_ids),resolved=sorted(ordered);
  const approval_ids=ordered.filter(id=>allowed.get(id).requires_approval || gated.has(allowed.get(id).autonomy));
  const experiment=request.strategy==="Experimental"?compileIemExperiments({scope_key:context.scope_key,operations:context.operations,explicit_ids:explicit,budget:request.budget,policy:context.experimental}):null;
  if(experiment&&experiment.state!=="READY")return experiment;
  const fingerprint=digest([request.schema_version,context.matrix_id,context.scope_key,envelope.execution_id,
    context.registry_revision,context.handoff_revision,context.state_fingerprint,explicit,resolved,
    request.strategy,request.budget,request.failure_policy,...(experiment?[experiment.campaigns.map(c=>c.campaign_digest),experiment.reserved_budget,experiment.unit]:[]),...(sourceMode?[selectedSources]:[]),ordered.map(id=>{
      const a=allowed.get(id),m=metadata.get(id);
      return [id,a.target_workflow_id,a.autonomy,a.requires_approval,m.executor_id,sorted(m.prerequisites),sorted(m.locks)];
    })]);
  if (!same(sorted(request.confirmed_ids),resolved)) return {
    state:"CONFIRM_DEPENDENCIES",resolved_ids:ordered,added_ids:ordered.filter(id=>!explicit.includes(id)),
    approval_ids,plan_fingerprint:fingerprint,authority:"NONE",dispatch:false
  };
  // This is a replay comparison, not an atomic reservation. Production must
  // supply a persisted, unique selection record before dispatch can exist.
  if (prior) {
    if (prior.selection_id!==request.selection_id || prior.fingerprint!==fingerprint ||
        prior.scope_key!==context.scope_key || prior.source_execution_id!==envelope.execution_id ||
        !nonempty(prior.receipt_id)) return fail("REPLAY_CONFLICT");
    return {state:"EXISTING_RECEIPT",receipt_id:prior.receipt_id,authority:"NONE",dispatch:false};
  }
  const pending=new Set(ordered),done=new Set(),waves=[];
  while(pending.size) {
    const wave=[],locks=new Set();
    for(const id of ordered) {
      if (!pending.has(id)) continue;
      const m=metadata.get(id);
      if (m.prerequisites.some(d=>!done.has(d)) || m.locks.some(l=>locks.has(l))) continue;
      wave.push(id);m.locks.forEach(l=>locks.add(l));
      if(request.strategy==="Sequential") break;
    }
    if(!wave.length) return fail("UNSCHEDULABLE");
    wave.forEach(id=>{pending.delete(id);done.add(id);});waves.push(wave);
  }
  return {state:approval_ids.length?"APPROVAL_REQUIRED":experiment?"EXPERIMENT_READY":"PLAN_READY",selection_id:request.selection_id,
    source_execution_id:envelope.execution_id,scope_key:context.scope_key,explicit_ids:explicit,
    resolved_ids:ordered,approval_ids,waves,fingerprint,...(experiment?{experiment}:{}),...(sourceMode?{selected_sources:selectedSources}:{}),authority:"NONE",dispatch:false};
}

// Snapshot projection only: do not carry input/output, errors, raw event data,
// free-text notes or invented progress. Caller must authenticate the receipt.
export function projectIemReceipt(snapshot,expectedScope,expectedParent) {
  const e=snapshot?.execution;
  if (!e || e.scope_key!==expectedScope || e.parent_execution_id!==expectedParent ||
      !nonempty(e.execution_id) || !nonempty(e.workflow_id) || e.mode!=="LIVE" ||
      !statuses.has(e.status) || !Number.isFinite(Date.parse(e.created_at))) return null;
  const events=[];let prev=0;
  if (!Array.isArray(snapshot.events)) return null;
  for(const event of snapshot.events) {
    if(event.execution_id!==e.execution_id || event.scope_key!==e.scope_key ||
       event.workflow_id!==e.workflow_id || !Number.isInteger(event.sequence) ||
       event.sequence!==prev+1 || !nonempty(event.event_id) ||
       !statuses.has(event.status) || !Number.isFinite(Date.parse(event.emitted_at))) return null;
    prev=event.sequence;
    events.push({event_id:event.event_id,sequence:event.sequence,status:event.status,emitted_at:event.emitted_at});
  }
  if (!events.length || events.at(-1).status!==e.status) return null;
  return {execution_id:e.execution_id,parent_execution_id:e.parent_execution_id,scope_key:e.scope_key,
    workflow_id:e.workflow_id,status:e.status,created_at:e.created_at,events,
    verification:"NOT_ESTABLISHED_BY_EXECUTION_STATUS"};
}

export function iemTextMenu(envelope) {
  return [...envelope.available_actions.map(a=>({id:a.command,label:a.label,selectable:!a.terminal&&!!a.target_workflow_id,
    approval_required:a.requires_approval||gated.has(a.autonomy)})),
    ...envelope.blocked_actions.map(a=>({id:a.command,label:a.label,selectable:false,reason:a.blocked_reason}))];
}
