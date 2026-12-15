import test from "node:test";
import assert from "node:assert/strict";
import {matrixDigest} from "../server/experiment-matrix/matrix.mjs";
import {compileIemExperiments,evaluateIemCampaign} from "../server/workflows/iem-experimental.mjs";
import {planIemBatch} from "../server/workflows/iem-planner.mjs";
import {compileIemDiagnosticManifest} from "../server/workflows/iem-multi-dispatch.mjs";
import {dispatchIemDiagnostic} from "../server/workflows/iem-dispatcher.mjs";
const input=Array.from({length:128},(_,i)=>[i,"item-"+i]);
const queries=[127,2,40,999,0,88,12];
const input_digest=matrixDigest({input,queries});
const spec=()=>({command:"lookup",scope_key:"scope-a",executor_id:"host-a",target_workflow_id:"lookup-wf",unit:"work",per_trial_budget:1024,minimum_distinct:2,repetitions:1,baseline_id:"scan",verifier_id:"independent-oracle",handler_ids:["scan","index","broken"],
 input_digest,objectives:[{name:"correct",direction:"MAX"},{name:"work",direction:"MIN"}],
 approaches:[{id:"scan",handler_id:"scan",settings:{},axes:{}},{id:"index",handler_id:"index",settings:{},axes:{chunk:[16,32]}}],
 controls:[{id:"positive",role:"POSITIVE_CONTROL",handler_id:"scan",settings:{}},{id:"negative",role:"NEGATIVE_CONTROL",handler_id:"broken",settings:{}}]});
const policy=()=>({limits:{Balanced:{max_trials:8,total_budget:8192,unit:"work"}},specs:[spec()]});
const op={command:"lookup",target_workflow_id:"lookup-wf",scope_key:"scope-a",executor_id:"host-a",available:true,prerequisites:[],locks:["read"]};
const compile=(p=policy())=>compileIemExperiments({scope_key:"scope-a",operations:[op],explicit_ids:["lookup"],budget:"Balanced",policy:p});
function planner(){
 const t="2026-01-01T00:00:00Z";
 const envelope={scope_key:"scope-a",execution_id:"parent",generated_at:t,available_actions:[{command:"lookup",target_workflow_id:"lookup-wf",autonomy:"A0",requires_approval:false}],blocked_actions:[]};
 const context={scope_verified:true,scope_key:"scope-a",source_execution_id:"parent",matrix_id:"m",registry_revision:"r",handoff_revision:"h",state_fingerprint:"f",parent_status:"COMPLETED",mode:"LIVE",cancelled:false,hold:false,now:t,expires_at:"2026-01-01T01:00:00Z",operations:[op],hosts:[{id:"host-a",available:true,hold:false,allowed_scopes:["scope-a"],budgets:["Balanced"]}],active_locks:[],experimental:policy()};
 const request={schema_version:1,selection_id:"s",scope_key:"scope-a",source_execution_id:"parent",matrix_id:"m",registry_revision:"r",handoff_revision:"h",state_fingerprint:"f",strategy:"Experimental",budget:"Balanced",failure_policy:"Pivot",explicit_ids:["lookup"],confirmed_ids:["lookup"]};
 return {envelope,context,request};
}
function runtime(campaign,{badControl=false,holdAfter=Infinity,wrongReceipt=false}={}){
 const claimed=new Set(),records=new Map(),outputs=new Map();let invoked=0;
 const run=()=>evaluateIemCampaign({campaign,
  readAdmission:async identity=>({...identity,authorized:true,hold:invoked>=holdAfter,cancelled:false,prerequisites_verified:true,expires_at:new Date(Date.now()+60000).toISOString()}),
  claimTrial:async identity=>{const state=claimed.has(identity.run_id)?"EXISTING":"CLAIMED_NEW";claimed.add(identity.run_id);return {...identity,state}},
  executeTrial:async({identity,run})=>{
   invoked++;let work=0,output;
   const {handler_id,parameters}=run.effective_settings;
   if(handler_id==="scan"){output=queries.map(q=>{for(const [k,v] of input){work++;if(k===q)return v;}return null;});}
   else if(handler_id==="index"){const index=new Map();for(let i=0;i<input.length;i+=parameters.chunk)for(const [k,v] of input.slice(i,i+parameters.chunk)){index.set(k,v);work++;}output=queries.map(q=>{work++;return index.get(q)??null;});}
   else {output=queries.map(()=>null);work=queries.length;}
   const artifact_digest=matrixDigest(output);outputs.set(identity.run_id,{output,work});
   return {...identity,execution_status:"COMPLETED",artifact_digest,used_budget:work};
  },
  verifyTrial:async({identity,observation})=>{
   const x=outputs.get(identity.run_id),expected=queries.map(q=>q>=0&&q<128?"item-"+q:null);
   const correct=x.output.filter((v,i)=>v===expected[i]).length;
   const verdict=badControl&&identity.handler_id==="broken"?"PASS":correct===queries.length?"PASS":"FAIL";
   assert.equal(matrixDigest(x.output),observation.artifact_digest);
   return {...identity,artifact_digest:observation.artifact_digest,verdict,metrics:{correct,work:x.work},receipt_digest:matrixDigest([identity,correct,x.work,verdict])};
  },
  recordTrial:async({identity,row})=>{records.set(identity.run_id,row);return {...identity,state:"RECORDED",row_digest:wrongReceipt?matrixDigest("bad"):matrixDigest(row)}}
 });
 return {run,records,get invoked(){return invoked}};
}
test("automatically expands distinct registered approaches and matched controls",()=>{
 const r=compile();assert.equal(r.state,"READY");assert.equal(r.trials,5);assert.equal(r.reserved_budget,5120);assert.equal(r.campaigns[0].matrix.runs.filter(x=>x.role==="EXPERIMENT").length,3);assert.deepEqual(compile(),r);
});
test("aggregate budget and invalid baseline or scope fail closed",()=>{
 for(const mutate of [p=>p.limits.Balanced.total_budget=4096,p=>p.specs[0].scope_key="other",p=>p.specs[0].baseline_id="missing",p=>p.specs[0].controls.pop(),p=>p.specs[0].approaches[1].handler_id="unregistered"]){const p=policy();mutate(p);assert.equal(compile(p).state,"BLOCKED")}
});
test("Experimental never masquerades as PLAN_READY; exact campaign is fingerprint-bound",()=>{
 const x=planner();const a=planIemBatch(x);assert.equal(a.state,"EXPERIMENT_READY");assert.equal(a.dispatch,false);
 x.context.experimental.specs[0].approaches[1].axes.chunk=[8,16];assert.notEqual(planIemBatch(x).fingerprint,a.fingerprint);
 delete x.context.experimental;assert.equal(planIemBatch(x).code,"EXPERIMENT_DEFINITION_REQUIRED");
 x.request.strategy="Adaptive";assert.equal(planIemBatch(x).state,"PLAN_READY");
});
test("actual algorithms compared against independent oracle, controls and measured work",async()=>{
 const campaign=compile().campaigns[0],r=runtime(campaign),out=await r.run();
 assert.equal(out.state,"COMPARISON_READY");assert.equal(r.invoked,5);assert.equal(r.records.size,5);assert.equal(out.summary.controls_matched,true);
 const winners=out.summary.reported_pass_metric_winners.find(x=>x.objective==="work").run_ids;
 assert.equal(winners.length,2);assert.ok(winners.every(id=>campaign.matrix.runs.find(x=>x.run_id===id).effective_settings.handler_id==="index"));
 assert.equal(out.summary.acceptance,"NOT_GRANTED");
 console.log("EXPERIMENT_WITNESS "+JSON.stringify({trials:r.invoked,controls:out.summary.controls_matched,rows:out.summary.rows.map(x=>({label:x.label,correct:x.metrics.correct,work:x.metrics.work,gate:x.reported_gate})),pareto:out.summary.reported_pass_pareto.length}));
 assert.equal((await r.run()).code,"TRIAL_ALREADY_CLAIMED_OR_UNVERIFIED");assert.equal(r.invoked,5);
});
test("control mismatch, hold and unconfirmed receipt stop further trials",async()=>{
 const c=compile().campaigns[0];
 for(const [options,code,max] of [[{badControl:true},"EXPERIMENT_CONTROL_FAILED",2],[{holdAfter:1},"EXPERIMENT_ADMISSION_CHANGED",1],[{wrongReceipt:true},"TRIAL_RECEIPT_UNCONFIRMED",1]]){
  const r=runtime(c,options),out=await r.run();assert.equal(out.code,code);assert.equal(r.invoked,max);assert.deepEqual(out.summary.reported_pass_pareto,[]);
 }
});
test("old diagnostic paths cannot run comparative selection as a normal batch",async()=>{
 assert.equal(compileIemDiagnosticManifest({batch_id:"b",scope_key:"scope-a",operations:[{request:{strategy:"Experimental"}},{request:{}}]}).code,"EXPERIMENT_DISPATCH_NOT_QUALIFIED");
 assert.equal((await dispatchIemDiagnostic({request:{strategy:"Experimental"}})).code,"EXPERIMENT_DISPATCH_NOT_QUALIFIED");
});
