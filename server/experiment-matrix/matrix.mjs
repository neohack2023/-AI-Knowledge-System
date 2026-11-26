import { createHash } from "node:crypto";

const requireThat = (ok, message) => { if (!ok) throw new TypeError(message); };
const nonempty = v => typeof v === "string" && v.trim().length > 0;
const digest = v => typeof v === "string" && /^sha256:[0-9a-f]{64}$/.test(v);
const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const roles = ["EXPERIMENT", "POSITIVE_CONTROL", "NEGATIVE_CONTROL"];
function canonical(v, stack = new Set()) {
  if (v === null || typeof v === "string" || typeof v === "boolean") return JSON.stringify(v);
  if (typeof v === "number") {
    requireThat(Number.isFinite(v), "nonfinite number");
    return JSON.stringify(v);
  }
  requireThat(v && typeof v === "object" && !stack.has(v), "invalid JSON or cycle");
  stack.add(v);
  let out;
  if (Array.isArray(v)) {
    requireThat(Object.keys(v).length === v.length && Array.from({length:v.length}, (_,i)=>Object.hasOwn(v,i)).every(Boolean), "invalid array");
    out = "[" + v.map(x => canonical(x, stack)).join(",") + "]";
  } else {
    requireThat(Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null, "invalid object");
    out = "{" + Object.keys(v).sort(cmp).map(k => JSON.stringify(k)+":"+canonical(v[k],stack)).join(",") + "}";
  }
  stack.delete(v);
  return out;
}
const clone = v => JSON.parse(canonical(v));
export const matrixDigest = v => "sha256:" + createHash("sha256").update(canonical(v)).digest("hex");

// Effective settings must be normalized by the domain adapter; do not encode
// display labels or random seeds in them. The budget is a shared proposal cap.
export function buildMatrixPlan({scope_key,input_digest,budget,objectives,cases,minimum_distinct=20}) {
  requireThat(nonempty(scope_key)&&digest(input_digest),"scope/input identity");
  requireThat(Number.isSafeInteger(budget)&&budget>0,"budget");
  requireThat(Number.isSafeInteger(minimum_distinct)&&minimum_distinct>0,"minimum");
  requireThat(Array.isArray(objectives)&&objectives.length>0,"objectives");
  const names = new Set();
  const metrics = objectives.map(({name,direction})=>{
    requireThat(nonempty(name)&&!names.has(name)&&["MIN","MAX"].includes(direction),"objective identity");
    names.add(name); return {name,direction};
  });
  requireThat(Array.isArray(cases)&&cases.length>0,"cases");
  const labels=new Set(), ids=new Set(), settings=new Set();
  const runs=cases.map(({label,role,effective_settings,seed})=>{
    requireThat(nonempty(label)&&!labels.has(label)&&roles.includes(role),"case identity");
    requireThat(Number.isSafeInteger(seed)&&seed>=0,"seed");
    requireThat(effective_settings&&typeof effective_settings==="object"&&!Array.isArray(effective_settings),"settings");
    const normalized=clone(effective_settings), settings_digest=matrixDigest(normalized);
    const run_id=matrixDigest({scope_key,input_digest,budget,role,settings_digest,seed});
    requireThat(!ids.has(run_id),"duplicate effective run");
    ids.add(run_id); labels.add(label);
    if(role==="EXPERIMENT") settings.add(settings_digest);
    return {label,role,effective_settings:normalized,settings_digest,seed,run_id};
  });
  requireThat(settings.size>=minimum_distinct,"insufficient distinct settings");
  requireThat(runs.some(r=>r.role==="POSITIVE_CONTROL")&&runs.some(r=>r.role==="NEGATIVE_CONTROL"),"matched controls required");
  const body={contract:"ExperimentMatrixPlan/0.1",scope_key,input_digest,budget,minimum_distinct,objectives:metrics,runs};
  return {...body,plan_digest:matrixDigest(body),authority_effect:"NONE",auto_execute:false};
}
const value=(r,o)=>o.direction==="MAX"?r.metrics[o.name]:-r.metrics[o.name];
function winners(rows, objectives) {
  return objectives.map(o=>{
    const ordered=[...rows].sort((a,b)=>cmp(value(b,o),value(a,o))||cmp(a.run_id,b.run_id));
    return {objective:o.name,run_ids:ordered.length?ordered.filter(r=>value(r,o)===value(ordered[0],o)).map(r=>r.run_id):[]};
  });
}
function pareto(rows, objectives) {
  return rows.filter(r=>!rows.some(s=>s.run_id!==r.run_id&&objectives.every(o=>value(s,o)>=value(r,o))&&objectives.some(o=>value(s,o)>value(r,o)))).map(r=>r.run_id).sort(cmp);
}

// Shape/identity checks are not cryptographic authentication of a verifier.
// All gate claims remain reported assertions. No reward or acceptance issued.
export function summarizeMatrix(plan, results) {
  const rebuilt=buildMatrixPlan({...plan,cases:plan.runs});
  requireThat(canonical(rebuilt)===canonical(plan),"plan drift");
  requireThat(Array.isArray(results),"results");
  const expected=new Map(plan.runs.map(r=>[r.run_id,r])), seen=new Set();
  const rows=results.map(r=>{
    const run=expected.get(r.run_id);
    requireThat(run&&!seen.has(r.run_id),"unknown or duplicate result");
    requireThat(r.scope_key===plan.scope_key&&r.plan_digest===plan.plan_digest,"scope or plan mismatch");
    requireThat(digest(r.artifact_digest),"artifact digest");
    requireThat(Number.isSafeInteger(r.used_budget)&&r.used_budget>=0&&r.used_budget<=plan.budget,"budget exceeded");
    requireThat(["COMPLETED","FAILED"].includes(r.execution_status),"execution status");
    const e=r.gate_evidence;
    if(e!=null) requireThat(e.scope_key===plan.scope_key&&e.plan_digest===plan.plan_digest&&e.run_id===r.run_id&&e.subject_digest===r.artifact_digest&&nonempty(e.verifier_id)&&digest(e.receipt_digest)&&["PASS","FAIL","HOLD"].includes(e.verdict),"gate identity mismatch");
    const reported_gate=e?.verdict??"HOLD";
    requireThat(r.execution_status!=="FAILED"||reported_gate!=="PASS","failed execution cannot pass");
    if(r.execution_status==="COMPLETED") {
      requireThat(r.metrics&&typeof r.metrics==="object"&&!Array.isArray(r.metrics),"metrics");
      for(const o of plan.objectives) requireThat(Object.hasOwn(r.metrics,o.name)&&Number.isFinite(r.metrics[o.name]),"invalid metric");
    }
    seen.add(r.run_id);
    return {run_id:r.run_id,label:run.label,role:run.role,settings_digest:run.settings_digest,artifact_digest:r.artifact_digest,used_budget:r.used_budget,execution_status:r.execution_status,reported_gate,metrics:clone(r.metrics??{}),gate_evidence:e==null?null:clone(e)};
  }).sort((a,b)=>cmp(a.run_id,b.run_id));
  const controls=plan.runs.filter(r=>r.role!=="EXPERIMENT").map(r=>{
    const row=rows.find(x=>x.run_id===r.run_id), expected=r.role==="POSITIVE_CONTROL"?"PASS":"FAIL";
    return {run_id:r.run_id,expected,reported:row?.reported_gate??"HOLD",matched:row?.execution_status==="COMPLETED"&&row.reported_gate===expected};
  });
  const complete=rows.length===plan.runs.length, controls_matched=controls.every(c=>c.matched);
  const experiments=rows.filter(r=>r.role==="EXPERIMENT"), diagnostic=experiments.filter(r=>r.execution_status==="COMPLETED");
  const eligible=complete&&controls_matched?diagnostic.filter(r=>r.reported_gate==="PASS"):[];
  return {contract:"ExperimentMatrixSummary/0.1",scope_key:plan.scope_key,plan_digest:plan.plan_digest,
    planned_runs:plan.runs.length,received_runs:rows.length,complete,controls,controls_matched,rows,
    effective_settings_count:new Set(plan.runs.filter(r=>r.role==="EXPERIMENT").map(r=>r.settings_digest)).size,
    experimental_runs:plan.runs.filter(r=>r.role==="EXPERIMENT").length,
    diagnostic_metric_winners:winners(diagnostic,plan.objectives),
    reported_pass_metric_winners:winners(eligible,plan.objectives),reported_pass_pareto:pareto(eligible,plan.objectives),
    evidence_candidates:experiments.map(r=>({run_id:r.run_id,scope_key:plan.scope_key,plan_digest:plan.plan_digest,artifact_digest:r.artifact_digest,receipt_digest:r.gate_evidence?.receipt_digest??null,
      relation_hint:!complete||!controls_matched?"REQUIRES":r.reported_gate==="PASS"?"SUPPORTS":r.reported_gate==="FAIL"?"INHIBITS":"REQUIRES",
      state:"CANDIDATE_ONLY",reward:0,requires_external_verifier:true})),
    authority_effect:"NONE",auto_execute:false,acceptance:"NOT_GRANTED"};
}
