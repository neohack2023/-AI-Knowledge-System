import test from "node:test";
import assert from "node:assert/strict";
import {hybridDigest,projectHybridHost,routeHybridVerification} from "../server/coding-harness/hybrid-verification.mjs";
const now=Date.parse("2026-01-01T00:00:10Z"),fresh={observed_at:new Date(now-1000).toISOString(),expires_at:new Date(now+20000).toISOString(),authenticated:true,hold:false,cancelled:false};
const sample={...fresh,scope_key:"scope",executor_id:"local",connection_id:"session",platform:"win32",online:true,logical_cpus:8,idle_thread_estimate:5.9,free_ram_bytes:1000,free_gpu_bytes:400,free_storage_bytes:1500,storage_floor_bytes:1000,volume_id:"workspace",verified_capabilities:["node"]};
const lock={...fresh,scope_key:"scope",executor_id:"local",connection_id:"session",volume_id:"workspace",sample_digest:hybridDigest(sample),revision:"r1",conflict:false,cpu_threads:1,ram_bytes:100,gpu_bytes:50,storage_bytes:100};
test("actual measurement projection subtracts matched commitments and never infers lock clearance",()=>{
 const h=projectHybridHost({sample,lock,now});assert.equal(h.free_cpu_threads,4);assert.equal(h.free_ram_bytes,900);assert.equal(h.free_gpu_bytes,350);assert.equal(h.free_storage_bytes,1400);assert.equal(h.resource_conflict,false);
 assert.equal(projectHybridHost({sample,now}).resource_conflict,true);
 assert.equal(projectHybridHost({sample,lock:{...lock,sample_digest:"a".repeat(64)},now}).resource_conflict,true);
});
test("stale, unknown and wrong-volume measurements cannot grant eligibility",()=>{
 assert.equal(projectHybridHost({sample:{...sample,expires_at:fresh.observed_at},lock,now}),null);
 assert.equal(projectHybridHost({sample:{...sample,free_ram_bytes:null},lock,now}),null);
 assert.equal(projectHybridHost({sample,lock:{...lock,volume_id:"other"},now}).resource_conflict,true);
});
test("live-shaped resource input participates in actual router admission; isolation and reserves stay independent",()=>{
 const job={repository:"example/repo",head_sha:"a".repeat(40),scope_key:"scope",obligation_id:"ci",bundle_digest:"b".repeat(64),origin:"OWNER_ADMITTED",platform:"win32",capabilities:["node"],cpu_threads:1,ram_bytes:1,gpu_bytes:0,write_bytes:1,max_seconds:10,mandatory:true,requires_independent_cloud:false};
 const policy={...job,...fresh,job_digest:hybridDigest(job),scope_verified:true,authorized:true,storage_floor_bytes:1000,max_seconds:20};
 const route=s=>routeHybridVerification({job,policy,hosts:[projectHybridHost({sample:s,lock:{...lock,sample_digest:hybridDigest(s)},now})],now});
 assert.equal(route(sample).reasons[0].reason,"LOCAL_ISOLATION_OR_ADMISSION_REQUIRED");
 assert.equal(route({...sample,free_storage_bytes:999}).reasons[0].reason,"RESOURCE_RESERVE");
});
