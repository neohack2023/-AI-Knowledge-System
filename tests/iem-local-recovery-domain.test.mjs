import assert from "node:assert/strict";
import test from "node:test";
import {Worker} from "node:worker_threads";
import {once} from "node:events";
import {LocalRecoveryDomain} from "../server/workflows/iem-local-recovery-domain.mjs";
test("actual owner worker exit, authorization binding and exclusive recovery barrier",async()=>{
 let allow=true;
 const domain=new LocalRecoveryDomain({authorizeRecovery:async t=>({...t,approved:allow,proof_ref:"approval-1"})});
 const worker=new Worker("setInterval(()=>{},1000)",{eval:true});
 const target={kind:"IEM",scope_key:"scope-a",parent_id:"p",version:"v",parent_event_id:"e",owner_digest:domain.observeOwner({scope:"scope-a",parent:"p",token:"owner",worker})};
 try{
  assert.equal((await domain.withVerifiedQuiescence(target,()=>{throw Error("unexpected")})).code,"OWNER_EXIT_UNVERIFIED");
  const exited=once(worker,"exit");await worker.terminate();await exited;
  allow=false;assert.equal((await domain.withVerifiedQuiescence(target,()=>{throw Error("unexpected")})).code,"RECOVERY_UNAUTHORIZED");allow=true;
  let release;const waiting=new Promise(r=>release=r);
  const active=domain.runWriter(()=>waiting);
  assert.equal((await domain.withVerifiedQuiescence(target,()=>{throw Error("unexpected")})).code,"WRITERS_ACTIVE");
  release();await active;
  const result=await domain.withVerifiedQuiescence(target,async proof=>{
   assert.equal(proof.owner_terminated,true);assert.equal(proof.all_writers_quiesced,true);
   await assert.rejects(()=>domain.runWriter(async()=>{}),/RECOVERY_BARRIER_ACTIVE/);
   assert.equal((await domain.withVerifiedQuiescence(target,async()=>{})).code,"WRITERS_ACTIVE");
   return proof.proof_ref;
  });
  assert.equal(result,"approval-1");assert.equal(await domain.runWriter(async()=>42),42);
 }finally{await worker.terminate()}
});
test("approval for another version or scope is refused",async()=>{
 const d=new LocalRecoveryDomain({authorizeRecovery:async t=>({...t,version:"wrong",approved:true,proof_ref:"a"})});
 const w=new Worker("setInterval(()=>{},1000)",{eval:true});
 const target={kind:"LEGACY",scope_key:"s",parent_id:"p",version:"v",parent_event_id:"e",owner_digest:d.observeOwner({scope:"s",parent:"p",token:"owner",worker:w})};
 const exit=once(w,"exit");await w.terminate();await exit;
 assert.equal((await d.withVerifiedQuiescence(target,async()=>{})).code,"RECOVERY_UNAUTHORIZED");
 assert.equal((await d.withVerifiedQuiescence({...target,scope_key:"other"},async()=>{})).code,"OWNER_EXIT_UNVERIFIED");
});
