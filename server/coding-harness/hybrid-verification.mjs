import {createHash} from "node:crypto";
const sha=x=>typeof x==="string"&&/^[a-f0-9]{40}$/.test(x);
const digest=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
const id=x=>typeof x==="string"&&/^[A-Za-z0-9_.:-]{1,160}$/.test(x);
const repo=x=>typeof x==="string"&&/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(x);
const count=x=>Number.isSafeInteger(x)&&x>=0;
const unique=x=>Array.isArray(x)&&x.every(id)&&new Set(x).size===x.length;
const canon=x=>Array.isArray(x)?x.map(canon):x&&typeof x==="object"?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canon(x[k])])):x;
export const hybridDigest=x=>createHash("sha256").update(JSON.stringify(canon(x))).digest("hex");
const stop=code=>({state:"HOLD",code,authority:"NONE",dispatch:false});
const same=(a,b,keys)=>!!a&&keys.every(k=>a[k]===b[k]);
const identity=["repository","head_sha","scope_key","obligation_id","bundle_digest"];
const validJob=j=>j&&repo(j.repository)&&sha(j.head_sha)&&id(j.scope_key)&&id(j.obligation_id)&&digest(j.bundle_digest)&&
 ["PUBLIC_PR","OWNER_ADMITTED"].includes(j.origin)&&id(j.platform)&&unique(j.capabilities)&&
 ["cpu_threads","ram_bytes","gpu_bytes","write_bytes","max_seconds"].every(k=>count(j[k]))&&j.cpu_threads>0&&j.max_seconds>0&&
 typeof j.mandatory==="boolean"&&typeof j.requires_independent_cloud==="boolean";
const fresh=(o,n)=>o&&Number.isFinite(Date.parse(o.observed_at))&&Number.isFinite(Date.parse(o.expires_at))&&
 Date.parse(o.observed_at)<=n&&n-Date.parse(o.observed_at)<=60000&&Date.parse(o.expires_at)>n;
const current=(o,n)=>fresh(o,n)&&o.authenticated===true&&o.hold===false&&o.cancelled===false;
// Only trusted installed providers may supply policy, admission and observations.
// This is a route proposal, never a shell command, runner enrollment or grant.
export function routeHybridVerification({job,policy,hosts,admissions=[],now=Date.now()}){
 if(!validJob(job)||!Number.isFinite(now)||!current(policy,now)||!same(policy,job,identity)||
   policy.job_digest!==hybridDigest(job)||policy.scope_verified!==true||policy.authorized!==true||
   !Array.isArray(hosts)||!Array.isArray(admissions)||new Set(hosts.map(h=>h?.executor_id)).size!==hosts.length||
   !count(policy.storage_floor_bytes)||!count(policy.max_seconds)||job.max_seconds>policy.max_seconds)
   return stop("JOB_OR_POLICY_UNVERIFIED");
 const reasons=[];
 const candidates=[];
 for(const h of hosts){
  let reason=null;
  if(!id(h?.executor_id)||!["LOCAL","GITHUB_HOSTED"].includes(h.kind)||!current(h,now)||
     h.online!==true||!same(h,job,["scope_key"])||!id(h.connection_id))reason="HOST_UNVERIFIED";
  else if(h.kind==="LOCAL"&&job.origin==="PUBLIC_PR")reason="PUBLIC_PR_LOCAL_FORBIDDEN";
  else if(h.kind==="LOCAL"&&job.requires_independent_cloud)reason="INDEPENDENT_CLOUD_REQUIRED";
  else if(h.kind==="GITHUB_HOSTED"&&(h.standard_free!==true||h.clean_isolated!==true))reason="CLOUD_NOT_FREE_OR_ISOLATED";
  else if(h.platform!==job.platform||!unique(h.verified_capabilities)||job.capabilities.some(c=>!h.verified_capabilities.includes(c)))reason="DEPENDENCY_UNAVAILABLE";
  else if(!["free_cpu_threads","free_ram_bytes","free_gpu_bytes","free_storage_bytes","storage_floor_bytes"].every(k=>count(h[k]))||
     h.free_cpu_threads<job.cpu_threads||h.free_ram_bytes<job.ram_bytes||h.free_gpu_bytes<job.gpu_bytes||
     (h.kind==="LOCAL"?h.free_storage_bytes-job.write_bytes<Math.max(policy.storage_floor_bytes,h.storage_floor_bytes):h.free_storage_bytes<job.write_bytes))reason="RESOURCE_RESERVE";
  else if(h.resource_conflict!==false)reason="RESOURCE_LOCK_OR_UNKNOWN";
  else if(h.kind==="LOCAL"){
   const matches=admissions.filter(a=>same(a,job,identity)&&a.executor_id===h.executor_id&&a.connection_id===h.connection_id);
   const a=matches[0];
   if(matches.length!==1||!current(a,now)||a.job_digest!==hybridDigest(job)||a.authorized!==true||
      a.isolation_state!=="VERIFIED_RESTRICTED"||!digest(a.isolation_evidence_digest)||!digest(a.handler_digest)||
      a.private_data_denied!==true||a.credentials_denied!==true||a.network_restricted!==true||
      a.process_tree_controlled!==true||a.resource_limits_enforced!==true||a.workspace_disposable!==true||
      a.public_trigger!==false||a.exact_artifact_verified!==true)reason="LOCAL_ISOLATION_OR_ADMISSION_REQUIRED";
  }
  if(reason)reasons.push({executor_id:id(h?.executor_id)?h.executor_id:"unknown",reason});
  else candidates.push(h);
 }
 // Native first for admitted workloads only; public/independent always cloud.
 candidates.sort((a,b)=>(a.kind==="LOCAL"?0:1)-(b.kind==="LOCAL"?0:1)||a.executor_id.localeCompare(b.executor_id));
 const h=candidates[0];if(!h)return {...stop("NO_ELIGIBLE_EXECUTOR"),reasons};
 return {state:"ROUTE_READY",executor_id:h.executor_id,kind:h.kind,job_digest:hybridDigest(job),
   observation_digest:hybridDigest(h),reasons,authority:"NONE",dispatch:false};
}
// Finding disposition is a triage recommendation. Severity is not priority,
// and no disposition can accept a failed or incomplete required obligation.
export function classifyVerificationFinding({job,finding}){
 if(!validJob(job)||!finding||!same(finding,job,identity)||
    !["S0","S1","S2","S3","S4","S5","UNKNOWN"].includes(finding.severity)||
    !["SUSPECTED","REPRODUCED","VERIFIED"].includes(finding.confidence)||
    !["CURRENT","STALE","UNKNOWN"].includes(finding.freshness)||
    !["IMPLEMENTATION","TEST_STALE","ENVIRONMENT","FLAKY","CONTRACT_DRIFT","KNOWN_LIMITATION","MISSING_EVIDENCE","ADVISORY","UNKNOWN"].includes(finding.origin)||
    !["PASS","FAIL","PARTIAL","BLOCKED","UNKNOWN"].includes(finding.result)||
    !["DEVELOPMENT","INTEGRATION","RELEASE"].includes(finding.stage)||
    (finding.priority!==undefined&&!["P0","P1","P2","P3","UNKNOWN"].includes(finding.priority)))return stop("FINDING_IDENTITY_OR_SHAPE_INVALID");
 const high=["S0","S1"].includes(finding.severity)||finding.security_or_data_risk===true;
 const evidence=finding.confidence==="VERIFIED"&&finding.freshness==="CURRENT"&&digest(finding.evidence_digest);
 let disposition;
 if(high)disposition="CONTAIN_AFFECTED_WORK_AND_INVESTIGATE";
 else if(finding.freshness!=="CURRENT")disposition="REVALIDATE_CURRENT_HEAD";
 else if(!evidence||finding.severity==="UNKNOWN"||finding.origin==="UNKNOWN")disposition="INVESTIGATE";
 else if(finding.result==="PASS")disposition="RECORD_OBSERVATION";
 else if(finding.origin==="TEST_STALE"||finding.origin==="CONTRACT_DRIFT")disposition="RECONCILE_EXPECTATION_AND_REVERIFY";
 else if(finding.origin==="ENVIRONMENT"||finding.origin==="FLAKY")disposition="DIAGNOSE_AND_REVERIFY";
 else if(job.mandatory||finding.severity==="S2")disposition="REPAIR_AFFECTED_OBLIGATION";
 else if(finding.severity==="S3"&&finding.stage==="RELEASE")disposition="EXPLICIT_RELEASE_DISPOSITION";
 else disposition="TRACK_NONBLOCKING_CANDIDATE";
 return {state:"TRIAGED",severity:finding.severity,origin:finding.origin,confidence:finding.confidence,
   freshness:finding.freshness,priority:finding.priority??"UNKNOWN",disposition,required_obligation_unresolved:job.mandatory&&
   (finding.result!=="PASS"||!evidence||high),acceptance:"NOT_GRANTED",authority:"NONE",dispatch:false};
}
// Exact-head native evidence adapter. A provider-authenticated independent
// verifier must match the expected verifier/version, exact job, route and result.
// Emits only a CodingHarness check and optional verifier input; caller must
// submit through existing createCodingHarnessExecutionReceipt and declare
// all other required obligations independently. Never claims release acceptance.
export function projectHybridReceipt({job,route,observation,verification,expected,now=Date.now()}){
 if(!validJob(job)||!route||route.state!=="ROUTE_READY"||route.authority!=="NONE"||route.dispatch!==false||
   route.job_digest!==hybridDigest(job)||!digest(route.observation_digest)||!id(route.executor_id)||
   !same(observation,job,identity)||observation.executor_id!==route.executor_id||
   observation.job_digest!==route.job_digest||observation.route_digest!==hybridDigest(route)||
   !id(observation.run_id)||!digest(observation.transcript_digest)||!count(observation.exit_code)||
   !count(observation.tests_run)||!count(observation.tests_failed)||observation.tests_failed>observation.tests_run||
   !current(observation,now)||!expected||!same(expected,job,identity)||!id(expected.verifier_id)||
   !id(expected.verifier_version)||typeof expected.obligation_description!=="string"||!expected.obligation_description.trim()||
   !unique(observation.test_ids)||observation.test_ids.length!==observation.tests_run||
   !unique(expected.test_ids)||!expected.test_ids.length||expected.job_digest!==hybridDigest(job))return stop("NATIVE_RECEIPT_UNBOUND");
 const test_set_digest=hybridDigest([...observation.test_ids].sort());
 const complete=test_set_digest===hybridDigest([...expected.test_ids].sort());
 const coverage_state=complete?"COMPLETE_FOR_OBLIGATION":"PARTIAL";
 const result=observation.exit_code!==0||observation.tests_failed>0?"FAIL":!complete?"PARTIAL":"PASS";
 const observed_digest=hybridDigest(observation);
 const verified=current(verification,now)&&same(verification,job,identity)&&
   verification.executor_id===route.executor_id&&verification.run_id===observation.run_id&&
   verification.observation_digest===observed_digest&&verification.verifier_id===expected.verifier_id&&
   verification.verifier_version===expected.verifier_version&&verification.result===result&&
   verification.test_set_digest===test_set_digest&&verification.coverage_state===coverage_state&&
   verification.independent===true&&digest(verification.receipt_digest);
 const check={id:job.obligation_id,status:verified?result:"BLOCKED",reported_result:result,
   head_sha:job.head_sha,bundle_digest:job.bundle_digest,executor_id:route.executor_id,
   run_id:observation.run_id,transcript_digest:observation.transcript_digest,observation_digest:observed_digest,
   test_set_digest,coverage_state,
   verifier_receipt_digest:verified?verification.receipt_digest:null};
 const input=verified?{acceptance_id:"hybrid-"+observation.run_id,scope_key:job.scope_key,task_id:observation.run_id,
   artifact_or_object_id:job.repository,artifact_version_or_head:job.head_sha,artifact_digest:"git-sha:"+job.head_sha,
   obligation_id:job.obligation_id,obligation_description:expected.obligation_description,
   verifier_id:expected.verifier_id,verifier_version:expected.verifier_version,verifier_authority_class:"EXECUTABLE_SCOPED",
   verifier_input_digest:"sha256:"+observed_digest,verifier_freshness_state:"CURRENT",
   coverage_state,result,
   retry_allowed:true,repair_feedback_pointer:null,receipt_pointer:"sha256:"+verification.receipt_digest}:null;
 return {state:verified?"VERIFIED_OBLIGATION_EVIDENCE":"UNVERIFIED_OBSERVATION",check,
   verifier_acceptance_input:input,authority:"NONE",dispatch:false,acceptance:"NOT_GRANTED"};
}

 // Adapt a trusted existing hardware observation and lock provider to the
 // router. Capacity estimates are not reservations. No local authority is
 // inferred from free resources, an idle host, or a reachable connector.
export function projectHybridHost({sample,lock,now=Date.now()}){
 if(!sample||!id(sample.executor_id)||!id(sample.connection_id)||!id(sample.scope_key)||
    !id(sample.platform)||!current(sample,now)||sample.online!==true||
    !["logical_cpus","free_ram_bytes","free_gpu_bytes","free_storage_bytes","storage_floor_bytes"].every(k=>count(sample[k]))||
    !Number.isFinite(sample.idle_thread_estimate)||sample.idle_thread_estimate<0||sample.idle_thread_estimate>sample.logical_cpus||
    !unique(sample.verified_capabilities)||!id(sample.volume_id))return null;
 const measured_digest=hybridDigest(sample);
 const lockVerified=current(lock,now)&&same(lock,sample,["executor_id","connection_id","scope_key","volume_id"])&&
   lock.sample_digest===measured_digest&&id(lock.revision)&&lock.conflict===false&&
   ["cpu_threads","ram_bytes","gpu_bytes","storage_bytes"].every(k=>count(lock[k]));
 const available=(a,b)=>Math.max(0,a-b);
 return {kind:"LOCAL",scope_key:sample.scope_key,executor_id:sample.executor_id,connection_id:sample.connection_id,
   platform:sample.platform,authenticated:true,online:true,hold:false,cancelled:false,
   observed_at:sample.observed_at,expires_at:new Date(Math.min(Date.parse(sample.expires_at),lockVerified?Date.parse(lock.expires_at):Infinity)).toISOString(),
   verified_capabilities:[...sample.verified_capabilities],free_cpu_threads:available(Math.floor(sample.idle_thread_estimate),lockVerified?lock.cpu_threads:0),
   free_ram_bytes:available(sample.free_ram_bytes,lockVerified?lock.ram_bytes:0),free_gpu_bytes:available(sample.free_gpu_bytes,lockVerified?lock.gpu_bytes:0),
   free_storage_bytes:available(sample.free_storage_bytes,lockVerified?lock.storage_bytes:0),storage_floor_bytes:sample.storage_floor_bytes,
   resource_conflict:!lockVerified,observation_digest:measured_digest,lock_revision:lockVerified?lock.revision:null};
}
// Read-only IEM view. Trust in the installed provider is not conferred by this
// helper. Do not return raw job inputs, paths, credentials, or lock revisions.
export function projectHybridCockpit({packet,scope_key,source_execution_id,executor_id,now=Date.now()}){
 if(!packet||!current(packet,now)||!same(packet,{scope_key,source_execution_id,executor_id},["scope_key","source_execution_id","executor_id"])||
   !validJob(packet.job)||packet.job.scope_key!==scope_key||!Array.isArray(packet.samples)||packet.samples.length>16||
   !Array.isArray(packet.cloud_hosts)||packet.cloud_hosts.length>16||!Array.isArray(packet.locks)||packet.locks.length>16||
   !Array.isArray(packet.admissions)||packet.admissions.length>16)return null;
 const hosts=packet.samples.map(sample=>{
   const matches=packet.locks.filter(l=>same(l,sample,["executor_id","connection_id","scope_key","volume_id"]));
   return projectHybridHost({sample,lock:matches.length===1?matches[0]:null,now});
 }).filter(Boolean);
 if(!hosts.some(h=>h.executor_id===executor_id))return null;
 const route=routeHybridVerification({job:packet.job,policy:packet.policy,hosts:[...hosts,...packet.cloud_hosts],admissions:packet.admissions,now});
 const finding=packet.finding?classifyVerificationFinding({job:packet.job,finding:packet.finding}):null;
 // Receipt state is derived from bound evidence, never a free-form label.
 const receipt=packet.receipt&&route.state==="ROUTE_READY"?projectHybridReceipt({job:packet.job,route,observation:packet.receipt.observation,
   verification:packet.receipt.verification,expected:packet.receipt.expected,now}):null;
 const h=hosts.find(x=>x.executor_id===executor_id);
 return {head_sha:packet.job.head_sha,obligation_id:packet.job.obligation_id,route:route.state==="ROUTE_READY"?route.kind:"HOLD",
   route_code:route.code??null,reasons:(route.reasons??[]).map(r=>({executor_id:r.executor_id,reason:r.reason})),
   resources:{free_cpu_threads:h.free_cpu_threads,free_ram_bytes:h.free_ram_bytes,free_gpu_bytes:h.free_gpu_bytes,
     free_storage_bytes:h.free_storage_bytes,storage_floor_bytes:h.storage_floor_bytes,lock_state:h.resource_conflict?"UNKNOWN_OR_CONFLICT":"OBSERVED_CLEAR"},
   finding:finding?.state==="TRIAGED"?{severity:finding.severity,priority:finding.priority,origin:finding.origin,confidence:finding.confidence,disposition:finding.disposition,required_obligation_unresolved:finding.required_obligation_unresolved}:null,
   receipt_state:receipt?.state??"NOT_ESTABLISHED",authority:"NONE",dispatch:false};
}
