import test from "node:test";
import assert from "node:assert/strict";
import {hybridDigest,routeHybridVerification,classifyVerificationFinding,projectHybridReceipt} from "../server/coding-harness/hybrid-verification.mjs";
const now=Date.parse("2026-01-01T00:00:10Z"),observed_at=new Date(now-1000).toISOString(),expires_at=new Date(now+30000).toISOString();
const fresh={observed_at,expires_at,authenticated:true,hold:false,cancelled:false};
const identity={repository:"example/repo",head_sha:"a".repeat(40),scope_key:"scope",obligation_id:"native-test",bundle_digest:"b".repeat(64)};
function fixture(){
 const job={...identity,origin:"OWNER_ADMITTED",platform:"win32",capabilities:["node"],cpu_threads:1,ram_bytes:100,gpu_bytes:0,write_bytes:1,max_seconds:30,mandatory:true,requires_independent_cloud:false};
 const policy={...identity,...fresh,scope_verified:true,authorized:true,job_digest:hybridDigest(job),storage_floor_bytes:100,max_seconds:60};
 const host={...fresh,scope_key:"scope",executor_id:"local",kind:"LOCAL",connection_id:"session",online:true,platform:"win32",verified_capabilities:["node"],free_cpu_threads:4,free_ram_bytes:1000,free_gpu_bytes:1000,free_storage_bytes:1000,storage_floor_bytes:100,resource_conflict:false};
 const cloud={...host,executor_id:"cloud",kind:"GITHUB_HOSTED",standard_free:true,clean_isolated:true};
 const admission={...identity,...fresh,executor_id:"local",connection_id:"session",job_digest:hybridDigest(job),authorized:true,isolation_state:"VERIFIED_RESTRICTED",isolation_evidence_digest:"c".repeat(64),handler_digest:"d".repeat(64),private_data_denied:true,credentials_denied:true,network_restricted:true,process_tree_controlled:true,resource_limits_enforced:true,workspace_disposable:true,public_trigger:false,exact_artifact_verified:true};
 const rebind=()=>{policy.job_digest=admission.job_digest=hybridDigest(job)};
 const route=()=>routeHybridVerification({job,policy,hosts:[host,cloud],admissions:[admission],now});
 return {job,policy,host,cloud,admission,rebind,route};
}
test("local candidate only with exact admission and isolation; public PR remains cloud",()=>{
 const f=fixture();assert.equal(f.route().executor_id,"local");f.job.origin="PUBLIC_PR";f.rebind();assert.equal(f.route().executor_id,"cloud");f.cloud.online=false;assert.equal(f.route().state,"HOLD");
});
test("missing isolation, stale session, wrong head and private access fail closed locally",()=>{
 for(const mutate of [f=>f.admission.isolation_state="UNKNOWN",f=>delete f.admission.private_data_denied,f=>f.admission.connection_id="old",f=>f.admission.head_sha="e".repeat(40),f=>f.admission.expires_at=observed_at,f=>f.admission.public_trigger=true,f=>delete f.admission.public_trigger,f=>f.host.hold=true]){
 const f=fixture();mutate(f);assert.equal(f.route().executor_id,"cloud");
 }
});
test("hardware and storage changes route safely; specialized workload holds rather than fake fallback",()=>{
 const f=fixture();f.host.free_storage_bytes=100;assert.equal(f.route().executor_id,"cloud");f.job.gpu_bytes=2000;f.rebind();assert.equal(f.route().state,"HOLD");
 f.host.free_gpu_bytes=3000;f.host.free_storage_bytes=1000;assert.equal(f.route().executor_id,"local");
 f.host.resource_conflict=true;assert.equal(f.route().state,"HOLD");
});
test("unknown scope, stale policy, invalid resources, paid cloud and independent verification",()=>{
 const f=fixture();f.policy.scope_verified=false;assert.equal(f.route().state,"HOLD");f.policy.scope_verified=true;
 f.job.requires_independent_cloud=true;f.rebind();assert.equal(f.route().executor_id,"cloud");
 f.cloud.standard_free=false;assert.equal(f.route().state,"HOLD");
 f.job.ram_bytes=-1;f.rebind();assert.equal(f.route().state,"HOLD");
});
test("severity cannot downgrade mandatory failures or grant acceptance",()=>{
 const f=fixture();const finding={...identity,severity:"S5",confidence:"VERIFIED",freshness:"CURRENT",origin:"ADVISORY",result:"FAIL",stage:"DEVELOPMENT",evidence_digest:"e".repeat(64)};
 let r=classifyVerificationFinding({job:f.job,finding});assert.equal(r.required_obligation_unresolved,true);assert.equal(r.disposition,"REPAIR_AFFECTED_OBLIGATION");
 f.job.mandatory=false;r=classifyVerificationFinding({job:f.job,finding});assert.equal(r.disposition,"TRACK_NONBLOCKING_CANDIDATE");
 finding.severity="S0";finding.confidence="SUSPECTED";assert.equal(classifyVerificationFinding({job:f.job,finding}).disposition,"CONTAIN_AFFECTED_WORK_AND_INVESTIGATE");
 finding.severity="S3";finding.freshness="STALE";assert.equal(classifyVerificationFinding({job:f.job,finding}).disposition,"REVALIDATE_CURRENT_HEAD");
});
test("origin is distinct from severity; unknown or mismatched evidence cannot close a gate",()=>{
 const f=fixture(),finding={...identity,severity:"S2",confidence:"VERIFIED",freshness:"CURRENT",origin:"TEST_STALE",result:"FAIL",stage:"RELEASE",evidence_digest:"e".repeat(64)};
 assert.equal(classifyVerificationFinding({job:f.job,finding}).disposition,"RECONCILE_EXPECTATION_AND_REVERIFY");
 finding.origin="ENVIRONMENT";assert.equal(classifyVerificationFinding({job:f.job,finding}).disposition,"DIAGNOSE_AND_REVERIFY");
 finding.head_sha="f".repeat(40);assert.equal(classifyVerificationFinding({job:f.job,finding}).state,"HOLD");
});
function evidence(){
 const f=fixture(),route=f.route(),job=f.job;
 const observation={...identity,...fresh,executor_id:route.executor_id,job_digest:route.job_digest,route_digest:hybridDigest(route),run_id:"run",transcript_digest:"e".repeat(64),exit_code:0,tests_run:3,tests_failed:0,test_ids:["a","b","c"]};
 const expected={...identity,verifier_id:"independent",verifier_version:"v1",obligation_description:"Scoped native tests",test_ids:["a","b","c"],job_digest:hybridDigest(job)};
 const verification={...identity,...fresh,executor_id:route.executor_id,run_id:"run",observation_digest:hybridDigest(observation),verifier_id:"independent",verifier_version:"v1",result:"PASS",coverage_state:"COMPLETE_FOR_OBLIGATION",test_set_digest:hybridDigest(["a","b","c"]),independent:true,receipt_digest:"f".repeat(64)};
 const project=()=>projectHybridReceipt({job,route,observation,verification,expected,now});
 return {job,route,observation,verification,expected,project};
}
test("receipt binds exact head, route, transcript and independent verifier",()=>{
 const x=evidence();assert.equal(x.project().state,"VERIFIED_OBLIGATION_EVIDENCE");
 assert.equal(x.project().verifier_acceptance_input.artifact_version_or_head,identity.head_sha);
 x.observation.head_sha="c".repeat(40);assert.equal(x.project().state,"HOLD");
});
test("stale, wrong verifier, changed transcript and incomplete coverage cannot produce PASS",()=>{
 for(const change of [x=>x.verification.independent=false,x=>x.verification.verifier_version="v2",x=>x.verification.expires_at=observed_at,x=>x.observation.transcript_digest="c".repeat(64),x=>{x.observation.tests_run=0;x.observation.test_ids=[]}]){
 const x=evidence();change(x);assert.equal(x.project().verifier_acceptance_input,null);
 }
 const x=evidence();x.observation.tests_run=1;x.observation.test_ids=["a"];x.verification.observation_digest=hybridDigest(x.observation);x.verification.result="PARTIAL";x.verification.coverage_state="PARTIAL";x.verification.test_set_digest=hybridDigest(["a"]);
 assert.equal(x.project().verifier_acceptance_input.coverage_state,"PARTIAL");
});
test("verified failure remains failure and is never acceptance",()=>{
 const x=evidence();x.observation.tests_failed=1;x.observation.exit_code=1;x.verification.observation_digest=hybridDigest(x.observation);x.verification.result="FAIL";
 assert.equal(x.project().verifier_acceptance_input.result,"FAIL");assert.equal(x.project().acceptance,"NOT_GRANTED");
});

test("equal counts with substituted tests cannot satisfy exact coverage",()=>{
 const x=evidence();x.observation.test_ids=["a","b","substitute"];x.verification.observation_digest=hybridDigest(x.observation);x.verification.test_set_digest=hybridDigest(["a","b","substitute"]);
 assert.equal(x.project().verifier_acceptance_input,null);
 x.verification.result="PARTIAL";x.verification.coverage_state="PARTIAL";assert.equal(x.project().verifier_acceptance_input.result,"PARTIAL");
});
