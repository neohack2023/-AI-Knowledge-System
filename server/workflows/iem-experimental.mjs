import {buildMatrixPlan,matrixDigest,summarizeMatrix} from "../experiment-matrix/matrix.mjs";
const id=x=>typeof x==="string"&&/^[A-Za-z0-9_.:-]{1,120}$/.test(x);
const integer=x=>Number.isSafeInteger(x)&&x>0;
const fail=code=>({state:"BLOCKED",code,authority:"NONE",dispatch:false});
const distinct=x=>Array.isArray(x)&&x.every(id)&&new Set(x).size===x.length;
// Compile a bounded, reproducible comparison from trusted domain bindings.
// No model-generated executable code, paths or commands enter this boundary.
// A domain adapter defines normalized settings, actual handler identities and
// matched controls; the existing matrix handles deduplication and ranking.
export function compileIemExperiments({scope_key,operations,explicit_ids,budget,policy}){
 try{
  const limits=policy?.limits?.[budget];
  if(!id(scope_key)||!distinct(explicit_ids)||!explicit_ids.length||
     !integer(limits?.max_trials)||limits.max_trials>64||
     !integer(limits.total_budget)||!id(limits.unit)||!Array.isArray(policy.specs))return fail("EXPERIMENT_DEFINITION_REQUIRED");
  if(new Set(policy.specs.map(s=>s.command)).size!==policy.specs.length)return fail("AMBIGUOUS_EXPERIMENT_DEFINITION");
  let trials=0,reserved_budget=0;const campaigns=[];
  for(const command of [...explicit_ids].sort()){
   const op=operations.find(o=>o.command===command),spec=policy.specs.find(s=>s.command===command);
   if(!op||!spec||spec.scope_key!==scope_key||spec.executor_id!==op.executor_id||
      spec.target_workflow_id!==op.target_workflow_id||spec.unit!==limits.unit||
      !integer(spec.per_trial_budget)||!integer(spec.minimum_distinct)||spec.minimum_distinct<2||
      !Array.isArray(spec.approaches)||!Array.isArray(spec.controls)||!distinct(spec.handler_ids)||
      !id(spec.verifier_id)||!id(spec.baseline_id)||!integer(spec.repetitions)||spec.repetitions>5)
     return fail("EXPERIMENT_DEFINITION_REQUIRED");
   const cases=[],approachIds=new Set();
   const add=(label,role,effective_settings,seed)=>{
    if(++trials>limits.max_trials||trials>64)throw Error("trial limit");
    reserved_budget+=spec.per_trial_budget;
    if(!Number.isSafeInteger(reserved_budget)||reserved_budget>limits.total_budget)throw Error("total budget");
    cases.push({label,role,effective_settings,seed});
   };
   for(const a of spec.approaches){
    if(!id(a.id)||approachIds.has(a.id)||!spec.handler_ids.includes(a.handler_id)||
       !a.settings||typeof a.settings!=="object"||Array.isArray(a.settings)||
       !a.axes||typeof a.axes!=="object"||Array.isArray(a.axes))throw Error("approach");
    approachIds.add(a.id);
    const keys=Object.keys(a.axes).sort();let grids=[{}];
    for(const k of keys){
     if(!id(k)||Object.hasOwn(a.settings,k)||!Array.isArray(a.axes[k])||!a.axes[k].length||
        a.axes[k].length>16||grids.length*a.axes[k].length>limits.max_trials)throw Error("axis");
     grids=grids.flatMap(g=>a.axes[k].map(v=>({...g,[k]:v})));
    }
    for(const [i,g] of grids.entries())for(let seed=0;seed<spec.repetitions;seed++)
      add(a.id+":"+i+":"+seed,"EXPERIMENT",{handler_id:a.handler_id,parameters:{...a.settings,...g}},seed);
   }
   if(!approachIds.has(spec.baseline_id))return fail("EXPERIMENT_BASELINE_REQUIRED");
   // Controls are matched to the same input and metrics, not candidates.
   for(const c of spec.controls){
    if(!id(c.id)||!["POSITIVE_CONTROL","NEGATIVE_CONTROL"].includes(c.role)||
       !spec.handler_ids.includes(c.handler_id)||!c.settings||typeof c.settings!=="object"||Array.isArray(c.settings))throw Error("control");
    add("control:"+c.id,c.role,{handler_id:c.handler_id,parameters:c.settings},0);
   }
   const matrix=buildMatrixPlan({scope_key,input_digest:spec.input_digest,budget:spec.per_trial_budget,
      minimum_distinct:spec.minimum_distinct,objectives:spec.objectives,cases});
   const body={command,executor_id:op.executor_id,target_workflow_id:op.target_workflow_id,
     baseline_id:spec.baseline_id,verifier_id:spec.verifier_id,unit:spec.unit,matrix};
   campaigns.push({...body,campaign_digest:matrixDigest(body)});
  }
  return {state:"READY",campaigns,trials,reserved_budget,unit:limits.unit,authority:"NONE",dispatch:false};
 }catch{return fail("EXPERIMENT_DEFINITION_OR_BUDGET_INVALID")}
}
// Bounded isolated evaluation adapter. The embedding executor owns durable
// claims, real cancellation/resource/permission checks and isolated handlers.
// Every claim and verification must bind the exact campaign and run identity.
// No automatic retry after an ambiguous claim or execution. No promotion.
export async function evaluateIemCampaign({campaign,readAdmission,claimTrial,executeTrial,verifyTrial,recordTrial,clock=Date.now}){
 if([readAdmission,claimTrial,executeTrial,verifyTrial,recordTrial,clock].some(f=>typeof f!=="function"))return fail("EXPERIMENT_PROVIDERS_REQUIRED");
 let plan;
 try{
  const {campaign_digest,...body}=campaign;
  if(matrixDigest(body)!==campaign_digest||!id(body.executor_id)||!id(body.verifier_id))return fail("EXPERIMENT_IDENTITY_INVALID");
  plan=body.matrix;summarizeMatrix(plan,[]);
 }catch{return fail("EXPERIMENT_IDENTITY_INVALID")}
 const rows=[];let used_budget=0;
 const result=(state,code)=>({state,code,used_budget,summary:summarizeMatrix(plan,rows),authority:"NONE",dispatch:false});
 // Run controls first; a failed control invalidates the comparison.
 const order=[...plan.runs.filter(r=>r.role!=="EXPERIMENT"),...plan.runs.filter(r=>r.role==="EXPERIMENT")];
 for(const run of order){
  const key={scope_key:plan.scope_key,executor_id:campaign.executor_id,campaign_digest:campaign.campaign_digest,
    plan_digest:plan.plan_digest,run_id:run.run_id,input_digest:plan.input_digest,
    settings_digest:run.settings_digest,handler_id:run.effective_settings.handler_id,verifier_id:campaign.verifier_id};
  const matches=x=>x&&Object.entries(key).every(([k,v])=>x[k]===v);
  const admitted=a=>matches(a)&&a.authorized===true&&a.hold===false&&a.cancelled===false&&a.prerequisites_verified===true&&
    Number.isFinite(clock())&&Number.isFinite(Date.parse(a.expires_at))&&Date.parse(a.expires_at)>clock();
  let claim,row;
  try{
   if(!admitted(await readAdmission(key)))return result("HELD","EXPERIMENT_ADMISSION_BLOCKED");
   claim=await claimTrial(key);
   if(!matches(claim)||claim.state!=="CLAIMED_NEW")return result("HELD","TRIAL_ALREADY_CLAIMED_OR_UNVERIFIED");
   if(!admitted(await readAdmission(key)))return result("HELD","EXPERIMENT_ADMISSION_CHANGED");
   const observation=await executeTrial({identity:key,run,budget:plan.budget,unit:campaign.unit,claim});
   if(!matches(observation)||observation.execution_status!=="COMPLETED"||
      !Number.isSafeInteger(observation.used_budget)||observation.used_budget<0||observation.used_budget>plan.budget)
     return result("HELD","TRIAL_EXECUTION_UNVERIFIED");
   const evidence=await verifyTrial({identity:key,observation,claim});
   if(!matches(evidence)||evidence.artifact_digest!==observation.artifact_digest||
      evidence.verifier_id!==campaign.verifier_id||!["PASS","FAIL","HOLD"].includes(evidence.verdict))
     return result("HELD","TRIAL_VERIFICATION_UNBOUND");
   row={run_id:run.run_id,scope_key:plan.scope_key,plan_digest:plan.plan_digest,
     artifact_digest:observation.artifact_digest,used_budget:observation.used_budget,execution_status:"COMPLETED",
     metrics:evidence.metrics,gate_evidence:{scope_key:plan.scope_key,plan_digest:plan.plan_digest,
       run_id:run.run_id,subject_digest:observation.artifact_digest,verifier_id:evidence.verifier_id,
       receipt_digest:evidence.receipt_digest,verdict:evidence.verdict}};
   summarizeMatrix(plan,[...rows,row]); // Validate before recording.
   const saved=await recordTrial({identity:key,row,claim});
   if(!matches(saved)||saved.state!=="RECORDED"||saved.row_digest!==matrixDigest(row))return result("HELD","TRIAL_RECEIPT_UNCONFIRMED");
   rows.push(row);used_budget+=row.used_budget;
   if(!admitted(await readAdmission(key)))return result("HELD","EXPERIMENT_ADMISSION_CHANGED");
   if(run.role!=="EXPERIMENT"&&evidence.verdict!==(run.role==="POSITIVE_CONTROL"?"PASS":"FAIL"))
     return result("HELD","EXPERIMENT_CONTROL_FAILED");
  }catch{return result("HELD","TRIAL_RECONCILIATION_REQUIRED")}
 }
 const s=summarizeMatrix(plan,rows);
 return result(s.complete&&s.controls_matched&&s.reported_pass_pareto.length?"COMPARISON_READY":"HELD",
   s.reported_pass_pareto.length?null:"NO_VERIFIED_CANDIDATE");
}
