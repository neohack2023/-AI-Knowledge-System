import {createHash,randomUUID} from "node:crypto";
const id=x=>typeof x==="string"&&/^[A-Za-z0-9_.:-]{1,180}$/.test(x);
const sha=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
const hash=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const fail=code=>({state:"BLOCKED",code,authority:"NONE",dispatch:false});
// Convert existing foundation probe records using stable capability identities
// supplied by the existing registry. A version probe is not proof of every
// function the tool advertises. Bounded discovery misses remain UNKNOWN.
export function projectNativeProbeInventory(records,registered){
 if(!records||typeof records!=="object"||!Array.isArray(registered))throw Error("INVALID_NATIVE_INVENTORY");
 const seen=new Set();
 return registered.map(r=>{
  if(!id(r.capability_id)||!id(r.probe_key)||!id(r.version)||seen.has(r.capability_id))throw Error("INVALID_NATIVE_REGISTRY");
  seen.add(r.capability_id);
  const o=Object.hasOwn(records,r.probe_key)?records[r.probe_key]:null;
  const passed=o?.state==="PROBE_PASS"&&o.probe?.exit===0;
  const functionality=passed?"OPERATIONAL":o?.state==="PROBE_FAILED"?"DEGRADED":"UNKNOWN";
  const version=sha(o?.sha256)?o.sha256:r.version;
  return {capability_id:r.capability_id,version,functionality,verification:passed?"VERIFIED":"UNVERIFIED",
    evidence_ref:hash([r.capability_id,version,o?.state??"UNKNOWN",o?.probe?.exit??null]),qualification:"ENTRY_PROBE_ONLY"};
 });
}
// Bounded read-only witness adapter for an existing registered handler.
// Installed providers own authentication, scope admission, invocation and the
// independent verifier; no browser-provided command, argv, path or callback.
export function createNativeObservationBinding({readAdmission,invokeRegistered,verifyObservation,clock=Date.now}){
 if([readAdmission,invokeRegistered,verifyObservation,clock].some(f=>typeof f!=="function"))throw Error("TRUSTED_PROVIDERS_REQUIRED");
 return async request=>{
  if(!request||!["scope_key","executor_id","connection_id","capability_id","handler_id"].every(k=>id(request[k])))return fail("INVALID_BINDING");
  const identity=Object.fromEntries(["scope_key","executor_id","connection_id","capability_id","handler_id"].map(k=>[k,request[k]]));
  const challenge=randomUUID();let binding;
  try{binding=await readAdmission({...identity,challenge});}catch{return fail("ADMISSION_UNAVAILABLE")}
  const now=clock();
  if(!binding||!Object.entries(identity).every(([k,v])=>binding[k]===v)||binding.challenge!==challenge||
    binding.authenticated!==true||binding.authorized!==true||binding.hold!==false||binding.cancelled!==false||
    binding.access!=="READ"||binding.functionality!=="OPERATIONAL"||!id(binding.handler_version)||
    !Number.isFinite(now)||!Number.isFinite(Date.parse(binding.observed_at))||Date.parse(binding.observed_at)>now||
    now-Date.parse(binding.observed_at)>60000||!(Date.parse(binding.expires_at)>now))return fail("ADMISSION_BLOCKED");
  const bound={...identity,challenge,handler_version:binding.handler_version};let result,verdict;
  try{
    result=await invokeRegistered(bound);
    if(!result||!Object.entries(bound).every(([k,v])=>result[k]===v)||result.exit_code!==0||!sha(result.output_digest))return fail("OBSERVATION_FAILED");
    verdict=await verifyObservation(bound,result);
  }catch{return fail("OBSERVATION_FAILED")}
  if(!verdict||!Object.entries(bound).every(([k,v])=>verdict[k]===v)||verdict.verdict!=="PASS"||verdict.output_digest!==result.output_digest||!sha(verdict.evidence_digest))return fail("VERIFICATION_FAILED");
  if(!(Date.parse(binding.expires_at)>clock()))return fail("ADMISSION_EXPIRED");
  return {state:"VERIFIED_READ_ONLY_OBSERVATION",capability_id:identity.capability_id,handler_id:identity.handler_id,
    handler_version:bound.handler_version,output_digest:result.output_digest,evidence_digest:verdict.evidence_digest,
    authority:"NONE",dispatch:false};
 };
}
