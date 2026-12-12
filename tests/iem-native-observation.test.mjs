import test from "node:test";
import assert from "node:assert/strict";
import {createNativeObservationBinding,projectNativeProbeInventory} from "../server/workflows/iem-native-observation.mjs";
const now=Date.parse("2026-01-01T00:00:30Z"),observed_at=new Date(now-1000).toISOString(),expires_at=new Date(now+20000).toISOString(),dg="a".repeat(64);
const request={scope_key:"scope-a",executor_id:"host-a",connection_id:"session-a",capability_id:"inspect",handler_id:"status"};
function fixture(){
 let invocations=0;const admission={authenticated:true,authorized:true,hold:false,cancelled:false,access:"READ",functionality:"OPERATIONAL",handler_version:"v1",observed_at,expires_at};
 const output={exit_code:0,output_digest:dg},verification={verdict:"PASS",output_digest:dg,evidence_digest:"b".repeat(64)};
 const run=createNativeObservationBinding({clock:()=>now,readAdmission:async q=>({...q,...admission}),invokeRegistered:async q=>{invocations++;return {...q,...output}},verifyObservation:async q=>({...q,...verification})});
 return {admission,output,verification,run,get invocations(){return invocations}};
}
test("inventory separates a passed entry probe from missing/failed tools and omits paths",()=>{
 const r=projectNativeProbeInventory({a:{state:"PROBE_PASS",probe:{exit:0},path:"private-fixture"},b:{state:"NOT_FOUND_IN_BOUNDED_DISCOVERY"},c:{state:"PROBE_FAILED"}},["a","b","c"].map(x=>({capability_id:x,probe_key:x,version:"v1"})));
 assert.deepEqual(r.map(x=>x.functionality),["OPERATIONAL","UNKNOWN","DEGRADED"]);assert.equal(r[0].qualification,"ENTRY_PROBE_ONLY");assert.ok(!JSON.stringify(r).includes("private-fixture"));
});
test("bound invocation requires independent verification",async()=>{
 const f=fixture();assert.equal((await f.run(request)).state,"VERIFIED_READ_ONLY_OBSERVATION");assert.equal(f.invocations,1);
 f.verification.output_digest="c".repeat(64);assert.equal((await f.run(request)).code,"VERIFICATION_FAILED");
});
test("wrong identity, unauthorized, stale, cancelled, write and unknown hold cannot invoke",async()=>{
 for(const patch of [{executor_id:"other"},{authorized:false},{expires_at:observed_at},{cancelled:true},{access:"WRITE"},{hold:undefined}]){
  const f=fixture();Object.assign(f.admission,patch);assert.equal((await f.run(request)).code,"ADMISSION_BLOCKED");assert.equal(f.invocations,0);
 }
});
test("exit failure or altered handler result cannot become verified",async()=>{
 const f=fixture();f.output.exit_code=1;assert.equal((await f.run(request)).code,"OBSERVATION_FAILED");
 f.output.exit_code=0;f.output.handler_version="other";assert.equal((await f.run(request)).code,"OBSERVATION_FAILED");
});
