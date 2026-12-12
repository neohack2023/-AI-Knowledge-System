import { createHash, randomUUID } from "node:crypto";
import { planIemBatch } from "./iem-planner.mjs";
import { discoverIemSources } from "./iem-provider-sources.mjs";
import {compileIemExperiments} from "./iem-experimental.mjs";

// Provider functions are installed by a trusted runtime, never by a request.
// Discovery and projection grant no execution or durable-write authority.
const id = x => typeof x === "string" && /^[A-Za-z0-9_.:-]{1,180}$/.test(x);
const unique = xs => Array.isArray(xs) && xs.every(id) && new Set(xs).size === xs.length;
const sort = xs => [...xs].sort();
const canon = x => Array.isArray(x) ? x.map(canon) : x && typeof x === "object" ?
  Object.fromEntries(Object.keys(x).sort().map(k => [k,canon(x[k])])) : x;
const digest = x => createHash("sha256").update(JSON.stringify(canon(x))).digest("hex");
const time = x => typeof x === "string" ? Date.parse(x) : NaN;
const fresh = (o,n,max) => Number.isFinite(time(o?.observed_at)) &&
  Number.isFinite(time(o?.expires_at)) && time(o.observed_at)<=n &&
  n-time(o.observed_at)<=max && n<time(o.expires_at);
const blocked = code => ({state:"BLOCKED",code,authority:"NONE",dispatch:false});
const validQuantities = x => x && typeof x==="object" && !Array.isArray(x) &&
  Object.entries(x).every(([k,v])=>id(k)&&Number.isFinite(v)&&v>=0);
const validCapability = c => id(c?.capability_id)&&id(c.version)&&
  ["OPERATIONAL","DEGRADED","UNAVAILABLE","UNKNOWN"].includes(c.functionality)&&
  ["VERIFIED","UNVERIFIED"].includes(c.verification)&&id(c.evidence_ref);
const validOperation = o => id(o?.command)&&id(o.target_workflow_id)&&id(o.executor_id)&&
  unique(o.capability_ids)&&o.capability_ids.length>0&&unique(o.prerequisites)&&
  unique(o.locks)&&o.locks.length>0&&validQuantities(o.minimum_resources)&&
  typeof o.handler_available==="boolean"&&typeof o.authorized==="boolean"&&
  (o.required_sources===undefined||unique(o.required_sources));
const distinct = (xs,key) => Array.isArray(xs)&&new Set(xs.map(x=>x?.[key])).size===xs.length;

// Each connection refresh reads the exact scope and parent from authoritative
// bindings, then probes only the registered executor. The provider must
// authenticate the device/session and bind the challenge to actual observations.
// A claimed response from an untrusted client is not an attestation.
export function createIemHostMatrix({readBinding,probeHost,listSources,clock=Date.now,maxAgeMs=60000}){
  if(typeof readBinding!=="function"||typeof probeHost!=="function"||
     (listSources!==undefined&&typeof listSources!=="function")||typeof clock!=="function"||!Number.isSafeInteger(maxAgeMs)||maxAgeMs<1)
    throw Error("HOST_PROVIDERS_REQUIRED");
  async function resolve({envelope,executor_id}){
    if(!id(executor_id)||!id(envelope?.scope_key)||!id(envelope?.execution_id)||
       !Array.isArray(envelope.available_actions)||!Array.isArray(envelope.blocked_actions)||
       !distinct([...envelope.available_actions,...envelope.blocked_actions],"command")||
       ![...envelope.available_actions,...envelope.blocked_actions].every(a=>id(a.command)))
      return blocked("INVALID_MATRIX_IDENTITY");
    const scope=envelope.scope_key,parent=envelope.execution_id;
    let b,s,rawSources; const challenge=randomUUID();
    try {
      b=await readBinding({scope_key:scope,source_execution_id:parent,executor_id});
      if(!b||b.scope_key!==scope||b.source_execution_id!==parent||b.executor_id!==executor_id||
        b.scope_verified!==true||!id(b.registry_revision)||!id(b.handoff_revision)||
        !id(b.matrix_id)||!id(b.state_fingerprint)||!id(b.connection_id)||
        !unique(b.allowed_scopes)||!b.allowed_scopes.includes(scope)||
        !distinct(b.operations,"command")||!b.operations.every(validOperation)||
        !unique(b.active_locks)||!unique(b.budgets)||b.budgets.length===0||
        b.mode!=="LIVE"||b.parent_status!=="COMPLETED"||b.cancelled!==false||b.hold!==false)
        return blocked("BINDING_NOT_ELIGIBLE");
      s=await probeHost({executor_id,connection_id:b.connection_id,scope_key:scope,challenge});
      if(listSources)rawSources=await listSources({scope_key:scope,source_execution_id:parent,executor_id,challenge});
    } catch { return blocked("HOST_DISCOVERY_UNAVAILABLE"); }
    const n=clock();
    if(!Number.isFinite(n)||!fresh(b,n,maxAgeMs))return blocked("BINDING_STALE");
    if(!s||s.executor_id!==executor_id||s.connection_id!==b.connection_id||
       s.scope_key!==scope||s.challenge!==challenge||s.authenticated!==true||
       s.online!==true||s.hold!==false||!fresh(s,n,maxAgeMs)||
       !distinct(s.capabilities,"capability_id")||!s.capabilities.every(validCapability)||
       !validQuantities(s.resources)||!unique(s.active_locks)||!unique(s.budgets))
      return blocked("HOST_NOT_VERIFIED");
    const sourceInfo=listSources?discoverIemSources(rawSources,{scope_key:scope,source_execution_id:parent,executor_id,challenge,now:n,maxAgeMs}):null;
    if(listSources&&!sourceInfo)return blocked("SOURCE_DISCOVERY_INVALID");
    const eligibleSources=new Set(sourceInfo?.rows.filter(r=>r.selectable).map(r=>r.id)??[]);
    const caps=new Map(s.capabilities.map(c=>[c.capability_id,c]));
    const bindings=new Map(b.operations.map(o=>[o.command,o]));
    const active_locks=sort([...new Set([...b.active_locks,...s.active_locks])]);
    const budgets=sort(b.budgets.filter(x=>s.budgets.includes(x)));
    const rows=envelope.available_actions.map(a=>{
      const o=bindings.get(a.command);
      let reason=null;
      if(a.terminal||!a.target_workflow_id||a.autonomy==="ADV")reason="NOT_BATCH_OPERATION";
      else if(!o||o.executor_id!==executor_id||o.target_workflow_id!==a.target_workflow_id)reason="NO_EXECUTOR_BINDING";
      else if(!o.handler_available||!o.authorized)reason="HANDLER_OR_PERMISSION_UNAVAILABLE";
      else if((o.required_sources??[]).some(k=>!eligibleSources.has(k)))reason="REQUIRED_SOURCE_UNAVAILABLE";
      else if(o.capability_ids.some(k=>caps.get(k)?.functionality!=="OPERATIONAL"||
        caps.get(k)?.verification!=="VERIFIED"))reason="CAPABILITY_NOT_OPERATIONAL";
      else if(Object.entries(o.minimum_resources).some(([k,v])=>!Number.isFinite(s.resources[k])||
        s.resources[k]<v)||!budgets.length)reason="RESOURCE_REQUIREMENT_UNMET";
      else if(o.locks.some(k=>active_locks.includes(k)))reason="RESOURCE_BUSY";
      return {id:a.command,label:a.label,description:a.description,autonomy:a.autonomy,
        approval_required:a.requires_approval||["A3","A4","A5"].includes(a.autonomy),
        executor_id,selectable:reason===null,reason,prerequisites:sort(o?.prerequisites??[]),
        capability_ids:sort(o?.capability_ids??[]),...(sourceInfo?{required_sources:sort(o?.required_sources??[])}:{})};
    });
    // A row with a blocked prerequisite is itself blocked. Detect cycles as well.
    const byId=new Map(rows.map(r=>[r.id,r]));
    const done=new Set(), visiting=new Set();
    function eligible(r){
      if(!r||!r.selectable)return false;
      if(done.has(r.id))return r.selectable;
      if(visiting.has(r.id))return false;
      visiting.add(r.id);
      if(r.prerequisites.some(k=>!eligible(byId.get(k)))){
        r.selectable=false;r.reason="PREREQUISITE_UNAVAILABLE_OR_CYCLE";
      }
      visiting.delete(r.id);done.add(r.id);return r.selectable;
    }
    rows.forEach(eligible);
    for(const a of envelope.blocked_actions)rows.push({id:a.command,label:a.label,
      description:a.description,autonomy:a.autonomy,approval_required:a.requires_approval,
      executor_id,selectable:false,reason:"REGISTRY_BLOCKED",prerequisites:[],capability_ids:[]});
    const operations=rows.filter(r=>r.selectable).map(r=>{
      const o=bindings.get(r.id);
      return {command:r.id,target_workflow_id:o.target_workflow_id,scope_key:scope,
        available:true,executor_id,prerequisites:r.prerequisites,locks:sort(o.locks),...(sourceInfo?{required_sources:sort(o.required_sources??[])}:{})};
    });
    // Expose only experiment availability/counts; never publish private settings or input digests.
    const experimental_options=operations.flatMap(o=>budgets.flatMap(budget=>{
      const r=compileIemExperiments({scope_key:scope,operations,explicit_ids:[o.command],budget,policy:b.experimental});
      return r.state==="READY"?[{id:o.command,budget,trials:r.trials}]:[];
    }));
    // Bind decision-relevant state, not probe timestamps or arbitrary free text.
    // Identical eligibility may be refreshed without invalidating a selection.
    const state_fingerprint=digest({scope,parent,executor_id,connection_id:b.connection_id,
      ...(sourceInfo?{sources:sourceInfo.fingerprint_rows}:{}),
      experimental:b.experimental??null,
      parent_fingerprint:b.state_fingerprint,registry_revision:b.registry_revision,
      handoff_revision:b.handoff_revision,budgets,active_locks,
      capabilities:[...caps.values()].sort((a,b)=>a.capability_id.localeCompare(b.capability_id))
        .map(c=>[c.capability_id,c.version,c.functionality,c.verification]),
      bindings:[...b.operations].sort((a,b)=>a.command.localeCompare(b.command)),
      rows:rows.map(r=>[r.id,r.selectable,r.reason,r.prerequisites,r.capability_ids]).sort((a,b)=>a[0].localeCompare(b[0]))});
    const expires_at=new Date(Math.min(time(b.expires_at),time(s.expires_at),
      time(b.observed_at)+maxAgeMs,time(s.observed_at)+maxAgeMs,sourceInfo?.expires_ms??Infinity)).toISOString();
    const context={scope_verified:true,scope_key:scope,source_execution_id:parent,
      matrix_id:b.matrix_id,registry_revision:b.registry_revision,handoff_revision:b.handoff_revision,
      state_fingerprint,parent_status:b.parent_status,mode:b.mode,cancelled:false,hold:false,
      now:new Date(n).toISOString(),expires_at,active_locks,operations,experimental:b.experimental,
      ...(sourceInfo?{source_options:sourceInfo.rows}:{}),
      hosts:[{id:executor_id,available:true,hold:false,allowed_scopes:[scope],budgets}]};
    const projection={schema_version:1,scope_key:scope,source_execution_id:parent,
      executor_id,matrix_id:b.matrix_id,registry_revision:b.registry_revision,
      handoff_revision:b.handoff_revision,state_fingerprint,observed_at:context.now,expires_at,
      budgets,rows,experimental_options,...(sourceInfo?{source_options:sourceInfo.rows}:{}),authority:"NONE",dispatch:false};
    return {state:"READY",projection,context,authority:"NONE",dispatch:false};
  }
  // Never trust a client-supplied projection or context. Resolve again at
  // selection; the existing planner checks scope, revision, dependencies and approval.
  async function plan({envelope,executor_id,request,prior=null}){
    const r=await resolve({envelope,executor_id});
    if(r.state!=="READY")return r;
    return planIemBatch({envelope,context:r.context,request,prior});
  }
  return {resolve,plan};
}
