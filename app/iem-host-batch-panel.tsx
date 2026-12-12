"use client";
import { useState } from "react";
import { hostSelectionRequest, resolveHostSelection } from "../shared/iem-host-selection.mjs";
import type { IemHostProjection, HostSelectionRequest } from "../shared/iem-host-selection.mjs";

// The parent supplies a server-owned projection for the connected host.
// This renderer never creates an execution or chooses another executor.
export function IemHostBatchPanel({projection,onPlan}:{
  projection:IemHostProjection;
  onPlan?:(executorId:string,request:HostSelectionRequest)=>void;
}) {
  const [selected,setSelected]=useState<string[]>([]);
  const [confirmed,setConfirmed]=useState(false);
  const [strategy,setStrategy]=useState("Adaptive");
  const [budget,setBudget]=useState(projection.budgets[0]??"");
  const [failure,setFailure]=useState("Pivot");
  const [message,setMessage]=useState("");
  const [sources,setSources]=useState<string[]>([]);
  const closure=resolveHostSelection(projection,selected);
  const additions=closure.state==="READY"?closure.added_ids:[];
  const eligible=projection.rows.filter(r=>r.selectable);
  const experimentalReady=selected.length>0&&selected.every(id=>projection.experimental_options?.some(o=>o.id===id&&o.budget===budget));
  const change=(ids:string[])=>{setSelected(ids);setConfirmed(false);setMessage("");};
  const submit=()=>{
    if(closure.state!=="READY")return;
    const result=hostSelectionRequest(projection,{
      selection_id:globalThis.crypto.randomUUID(),explicit_ids:selected,
      confirmed_ids:confirmed?closure.resolved_ids:selected,
      strategy,budget,failure_policy:failure,...(projection.source_options?{selected_sources:sources}:{}),
    });
    if(result.state==="BLOCKED"){setMessage(result.code+" — refresh the host matrix.");return;}
    if(result.state==="CONFIRM_DEPENDENCIES"){setMessage("Confirm required prerequisites.");return;}
    if(onPlan)onPlan(projection.executor_id,result.request);
    else setMessage("Preview only: "+result.request.confirmed_ids.join(", ")+"; no planner transport is connected.");
  };
  return <section className="iem-batch-preview" aria-label="Host-aware engineering matrix">
    <h3>Interactive Engineering Matrix</h3>
    <p>{projection.executor_id} · {projection.scope_key}</p>
    <small>Observed {projection.observed_at} · refresh required after {projection.expires_at}</small>
    <div className="iem-preview-controls">
      <button type="button" onClick={()=>change(eligible.map(r=>r.id))}>Select eligible</button>
      <button type="button" onClick={()=>change([])}>Clear</button>
      <span>{selected.length} selected · {projection.rows.length-eligible.length} blocked</span>
    </div>
    {projection.rows.map(r=><label key={r.id} className="iem-preview-operation">
      <input type="checkbox" disabled={!r.selectable} checked={selected.includes(r.id)}
        onChange={e=>change(e.target.checked?[...selected,r.id]:selected.filter(id=>id!==r.id))}/>
      <span><strong>{r.label}</strong><small>{r.id} | {r.autonomy}{r.approval_required?" | Approval required":""}</small>
        <span>{r.description}</span>
        <small>Requires: {r.capability_ids.join(", ")||"none"} · Dependencies: {r.prerequisites.join(", ")||"none"}</small>
        {!r.selectable&&<small>Blocked: {r.reason??"Unavailable"}</small>}
      </span>
    </label>)}
    {additions.length>0&&<label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>
      Include prerequisites: {additions.join(", ")}</label>}
    {closure.state==="READY"&&closure.approval_ids.length>0&&<p>Separate approval required: {closure.approval_ids.join(", ")}</p>}
    {projection.source_options&&<fieldset><legend>Integrations for this batch</legend>
      <button type="button" onClick={()=>setSources(projection.source_options!.filter(r=>r.selectable).map(r=>r.id))}>Select eligible integrations</button>
      <button type="button" onClick={()=>setSources([])}>Clear integrations</button>
      {projection.source_options.map(r=><label key={r.id} className="iem-preview-operation"><input type="checkbox" disabled={!r.selectable} checked={sources.includes(r.id)} onChange={e=>{setSources(old=>e.target.checked?[...old,r.id]:old.filter(id=>id!==r.id));setMessage("");}}/><span>{r.label}<small>{r.provider} | {r.operation} | Read only{r.selectable?"":" | "+r.reason}</small></span></label>)}
      {closure.state==="READY"&&<small>Required integrations: {[...new Set(projection.rows.filter(r=>closure.resolved_ids.includes(r.id)).flatMap(r=>r.required_sources??[]))].join(", ")||"none"}</small>}
      <small>Selection grants no permission or connection. Sources are rechecked by the server.</small></fieldset>}
    <label>Strategy <select value={strategy} onChange={e=>setStrategy(e.target.value)}>
      {["Sequential","Parallel","Adaptive","Experimental"].map(s=><option key={s} disabled={s==="Experimental"&&!experimentalReady}>{s}</option>)}
    </select></label>
    {strategy==="Experimental"&&<p>{experimentalReady?"Matched comparative trials; server validates the aggregate budget and controls.":"No eligible comparative definition for the current selection and budget."}</p>}
    <label>Available budget <select value={budget} onChange={e=>setBudget(e.target.value)}>
      {projection.budgets.map(b=><option key={b}>{b}</option>)}
    </select></label>
    <label>Failure handling <select value={failure} onChange={e=>setFailure(e.target.value)}>
      {["Stop","Retry bounded","Pivot","Continue independent"].map(f=><option key={f}>{f}</option>)}
    </select></label>
    <button type="button" disabled={!selected.length||!budget||(strategy==="Experimental"&&!experimentalReady)||closure.state!=="READY"||(additions.length>0&&!confirmed)}
      onClick={submit}>{onPlan?"Validate selected batch":"Preview selected batch"}</button>
    <p role="status">{message}</p><small>Selection does not grant execution authority. Host state is revalidated by the planner.</small>
  </section>;
}
