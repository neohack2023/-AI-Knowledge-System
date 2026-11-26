import test from "node:test";
import assert from "node:assert/strict";
import { buildMatrixPlan, matrixDigest, summarizeMatrix } from "../server/experiment-matrix/matrix.mjs";
const config=()=>({scope_key:"synthetic-matrix",input_digest:matrixDigest("input"),budget:50,
 objectives:[{name:"quality",direction:"MAX"},{name:"cost",direction:"MIN"}],
 cases:[...Array.from({length:20},(_,i)=>({label:"case-"+i,role:"EXPERIMENT",effective_settings:{approach:i},seed:1})),
 {label:"positive",role:"POSITIVE_CONTROL",effective_settings:{control:"positive"},seed:1},
 {label:"negative",role:"NEGATIVE_CONTROL",effective_settings:{control:"negative"},seed:1}]});
function row(p,r,verdict,quality=1,cost=1){
 const artifact_digest=matrixDigest(["artifact",r.run_id]);
 return {run_id:r.run_id,scope_key:p.scope_key,plan_digest:p.plan_digest,artifact_digest,used_budget:p.budget,execution_status:"COMPLETED",metrics:{quality,cost},
 gate_evidence:{scope_key:p.scope_key,plan_digest:p.plan_digest,run_id:r.run_id,subject_digest:artifact_digest,verifier_id:"synthetic-verifier",receipt_digest:matrixDigest([r.run_id,verdict]),verdict}};
}
const all=p=>p.runs.map((r,i)=>row(p,r,r.role==="NEGATIVE_CONTROL"?"FAIL":"PASS",i,i+1));
test("twenty approaches, two controls, seed replicate counted separately",()=>{
 const c=config();c.cases.push({...c.cases[0],label:"repeat",seed:2});
 const s=summarizeMatrix(buildMatrixPlan(c),[]);
 assert.equal(s.effective_settings_count,20);assert.equal(s.experimental_runs,21);assert.equal(s.planned_runs,23);
});
test("duplicate label-only approach rejected",()=>{const c=config();c.cases.push({...c.cases[0],label:"alias"});assert.throws(()=>buildMatrixPlan(c),/duplicate effective/);});
test("seed-only repetition cannot meet distinct minimum",()=>{const c=config();c.cases[1].effective_settings=c.cases[0].effective_settings;c.cases[1].seed++;assert.throws(()=>buildMatrixPlan(c),/insufficient distinct/);});
test("canonical JSON identity and invalid input",()=>{assert.equal(matrixDigest({a:1,b:2}),matrixDigest({b:2,a:1}));assert.throws(()=>matrixDigest(NaN),/nonfinite/);assert.throws(()=>matrixDigest(new Array(2)),/invalid array/);});
test("both controls required",()=>{const c=config();c.cases.pop();assert.throws(()=>buildMatrixPlan(c),/controls required/);});
test("failed scalar winner excluded; complementary alternatives retained",()=>{
 const p=buildMatrixPlan(config()),r=all(p);r[19]=row(p,p.runs[19],"FAIL",100,0);
 const s=summarizeMatrix(p,r);
 assert.equal(s.controls_matched,true);assert.deepEqual(s.diagnostic_metric_winners[0].run_ids,[p.runs[19].run_id]);
 assert.deepEqual(s.reported_pass_metric_winners[0].run_ids,[p.runs[18].run_id]);
 assert.deepEqual(s.reported_pass_metric_winners[1].run_ids,[p.runs[0].run_id]);assert.equal(s.reported_pass_pareto.length,19);
 assert.equal(s.evidence_candidates.find(x=>x.run_id===p.runs[19].run_id).relation_hint,"INHIBITS");
});
test("control failure suppresses candidate selection",()=>{const p=buildMatrixPlan(config()),r=all(p);r[21]=row(p,p.runs[21],"PASS");const s=summarizeMatrix(p,r);assert.equal(s.controls_matched,false);assert.deepEqual(s.reported_pass_pareto,[]);assert.ok(s.evidence_candidates.every(x=>x.relation_hint==="REQUIRES"));});
test("partial run does not grant eligible ranking",()=>{const p=buildMatrixPlan(config()),s=summarizeMatrix(p,all(p).slice(0,4));assert.equal(s.complete,false);assert.deepEqual(s.reported_pass_pareto,[]);});
test("scope and artifact binding",()=>{const p=buildMatrixPlan(config()),r=all(p)[0];assert.throws(()=>summarizeMatrix(p,[{...r,scope_key:"sibling"}]),/scope or plan/);assert.throws(()=>summarizeMatrix(p,[{...r,artifact_digest:matrixDigest("wrong")}]),/gate identity/);});
test("plan drift, duplicate result, budget and metric checks",()=>{const p=buildMatrixPlan(config()),r=all(p)[0];assert.throws(()=>summarizeMatrix({...p,budget:100},[]),/plan drift/);assert.throws(()=>summarizeMatrix(p,[r,r]),/duplicate result/);assert.throws(()=>summarizeMatrix(p,[{...r,used_budget:51}]),/budget exceeded/);assert.throws(()=>summarizeMatrix(p,[{...r,metrics:{quality:1}}]),/invalid metric/);});
test("missing verifier evidence remains hold; no automatic reward or execution",()=>{const p=buildMatrixPlan(config()),r=all(p);r[0].gate_evidence=null;const s=summarizeMatrix(p,r);assert.equal(s.rows.find(x=>x.run_id===r[0].run_id).reported_gate,"HOLD");assert.ok(s.evidence_candidates.every(x=>x.reward===0&&x.state==="CANDIDATE_ONLY"&&x.requires_external_verifier));assert.equal(s.acceptance,"NOT_GRANTED");assert.equal(s.auto_execute,false);assert.equal(s.authority_effect,"NONE");});
test("failed execution cannot assert pass",()=>{const p=buildMatrixPlan(config()),r=all(p)[0];assert.throws(()=>summarizeMatrix(p,[{...r,execution_status:"FAILED"}]),/failed execution/);});
test("arrival order does not affect summary",()=>{const p=buildMatrixPlan(config()),r=all(p);assert.deepEqual(summarizeMatrix(p,r),summarizeMatrix(p,[...r].reverse()));});
