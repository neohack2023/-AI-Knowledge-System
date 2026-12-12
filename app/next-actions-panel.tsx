"use client";

import { useState } from "react";

import { ArrowRight, Ban, Check, LockKeyhole, Route, X } from "lucide-react";
import type { NextActionDefinition, NextActionEnvelope } from "../shared/next-actions";
import { IemHostBatchPanel } from "./iem-host-batch-panel";
import type { IemHostProjection, HostSelectionRequest } from "../shared/iem-host-selection.mjs";

export function NextActionsPanel({
  envelope,
  selectedCommand,
  onSelect,
  hostProjection,
  onHostPlan,
}: {
  envelope: NextActionEnvelope;
  selectedCommand?: string;
  onSelect: (action: NextActionDefinition) => void;
  hostProjection?: IemHostProjection;
  onHostPlan?: (executorId: string, request: HostSelectionRequest) => void;
}) {
  return (
    <section className="next-actions-panel panel-cut" aria-label="Available next workflow actions">
      <div className="next-actions-head">
        <div className="next-actions-mark"><Route size={17} /></div>
        <div>
          <span className="mini-label">REGISTRY-BACKED NEXT ACTIONS</span>
          <h3>{envelope.result_class.replaceAll("_", " ")}</h3>
          <p>{envelope.current_state} · {envelope.scope_key}</p>
        </div>
        <div className="next-actions-summary">
          <span>{envelope.available_actions.length} AVAILABLE</span>
          <span>{envelope.blocked_actions.length} BLOCKED</span>
        </div>
      </div>

      <div className="next-actions-grid">
        {envelope.available_actions.map((action) => {
          const recommended = action.command === envelope.recommended_action;
          const selected = action.command === selectedCommand;
          return (
            <button
              key={action.command}
              className={`next-action-card${recommended ? " recommended" : ""}${selected ? " selected" : ""}`}
              onClick={() => onSelect(action)}
            >
              <div className="next-action-title">
                {action.requires_approval ? <LockKeyhole size={14} /> : <ArrowRight size={14} />}
                <strong>{action.label}</strong>
                {recommended && <b>RECOMMENDED</b>}
              </div>
              <p>{action.description}</p>
              <div className="next-action-meta">
                <span>{action.autonomy}</span>
                <code>{action.command}</code>
                {action.target_workflow_id && <em>→ {action.target_workflow_id}</em>}
                {action.terminal && <em>TERMINAL</em>}
              </div>
            </button>
          );
        })}
      </div>

      {hostProjection ? (hostProjection.scope_key === envelope.scope_key && hostProjection.source_execution_id === envelope.execution_id ?
        <IemHostBatchPanel key={`${hostProjection.executor_id}:${hostProjection.state_fingerprint}`} projection={hostProjection} onPlan={onHostPlan} /> :
        <p role="status">Host projection does not match this workflow. Refresh required.</p>) :
        <IemBatchPreview key={`${envelope.scope_key}:${envelope.execution_id}:${envelope.generated_at}`} envelope={envelope} />}
      

      {envelope.blocked_actions.length > 0 && (
        <div className="blocked-actions">
          <span className="mini-label">BLOCKED TRANSITIONS</span>
          {envelope.blocked_actions.map((action) => (
            <div key={action.command}>
              <Ban size={13} />
              <strong>{action.label}</strong>
              <code>{action.command}</code>
              <span>{action.blocked_reason}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function NextActionApprovalPanel({
  action,
  scopeKey,
  onApprove,
  onReject,
}: {
  action: NextActionDefinition;
  scopeKey: string;
  onApprove: () => void;
  onReject: () => void;
}) {
  return (
    <section className="next-action-approval panel-cut" aria-label="Next action approval gate">
      <div>
        <span className="mini-label">FOLLOW-UP GOVERNANCE GATE</span>
        <h3><LockKeyhole size={17} /> Approve selected transition</h3>
        <p>The workflow result is complete. This approval authorizes only the selected transition, not a durable destination write.</p>
      </div>
      <dl>
        <div><dt>Command</dt><dd><code>{action.command}</code></dd></div>
        <div><dt>Target</dt><dd>{action.target_workflow_id ?? "No target workflow"}</dd></div>
        <div><dt>Scope</dt><dd>{scopeKey}</dd></div>
        <div><dt>Autonomy</dt><dd>{action.autonomy} · approval required</dd></div>
      </dl>
      <div className="next-action-approval-buttons">
        <button className="reject-btn" onClick={onReject}><X size={14} />Reject transition</button>
        <button className="approve-btn" onClick={onApprove}><Check size={14} />Approve transition</button>
      </div>
    </section>
  );
}

function IemBatchPreview({ envelope }: { envelope: NextActionEnvelope }) {
  const eligible = envelope.available_actions.filter(a => !a.terminal && !!a.target_workflow_id && a.autonomy !== "ADV");
  const [selected, setSelected] = useState<string[]>([]);
  const [strategy, setStrategy] = useState("Adaptive");
  const [preview, setPreview] = useState(false);
  const actions = eligible.filter(a => selected.includes(a.command));
  if (!eligible.length) return null;
  return (
    <details className="iem-batch-preview">
      <summary>Interactive batch selection (preview only)</summary>
      <p>No connected-host projection was supplied. Select operations for an advisory preview only; host availability is not established.</p>
      <div className="iem-preview-controls">
        <button type="button" onClick={() => {setSelected(eligible.map(a=>a.command));setPreview(false);}}>Select all</button>
        <button type="button" onClick={() => {setSelected([]);setPreview(false);}}>Clear</button>
        <span>{actions.length} selected</span>
      </div>
      {eligible.map(a => (
        <label key={a.command} className="iem-preview-operation">
          <input type="checkbox" checked={selected.includes(a.command)} onChange={e=>{
            setSelected(old=>e.target.checked?[...new Set([...old,a.command])]:old.filter(id=>id!==a.command));
            setPreview(false);
          }}/>
          <span><strong>{a.label}</strong><small>{a.command} | {a.autonomy}{(a.requires_approval || ["A3","A4","A5"].includes(a.autonomy))?" | Approval required":""}</small><span>{a.description}</span></span>
        </label>
      ))}
      <label>Execution strategy
        <select value={strategy} onChange={e=>{setStrategy(e.target.value);setPreview(false);}}>
          {["Sequential","Parallel","Adaptive","Experimental"].map(s=><option key={s} disabled={s==="Experimental"}>{s}</option>)}
        </select>
      </label>
      <button type="button" disabled={!actions.length} onClick={()=>setPreview(true)}>Preview proposed batch</button>
      {preview && actions.length>0 && <div role="status">
        <strong>Proposed only — server validation and approvals required</strong>
        <p>{strategy}: {actions.map(a=>a.command).join(", ")}</p>
        <p>Scope: {envelope.scope_key}. Parent: {envelope.execution_id}.</p>
        <p>Prerequisites, host availability, holds and resource locks must be resolved by the server before dispatch.</p>
      </div>}
    </details>
  );
}
