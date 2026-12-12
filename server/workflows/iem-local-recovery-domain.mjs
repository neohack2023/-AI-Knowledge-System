import {createHash} from "node:crypto";
const sha=t=>createHash("sha256").update(t).digest("hex");
const held=code=>({state:"RECOVERY_HELD",code});

// Local, isolated writer-domain supervisor only. All candidate writers must
// enter runWriter; no claim of quiescence for external/production isolates.
// Exit observation is from the actual registered worker's exit event.
export class LocalRecoveryDomain {
 #writers=0;#barrier=false;#owners=new Map();#authorize;
 constructor({authorizeRecovery}){
  if(typeof authorizeRecovery!=="function")throw Error("RECOVERY_AUTHORITY_REQUIRED");
  this.#authorize=authorizeRecovery;
 }
 async runWriter(fn){
  if(this.#barrier)throw Error("RECOVERY_BARRIER_ACTIVE");
  this.#writers++;
  try{return await fn()}finally{this.#writers--}
 }
 observeOwner({scope,parent,token,worker}){
  if(this.#barrier||!worker||typeof worker.once!=="function"||typeof token!=="string")throw Error("INVALID_OWNER");
  const digest=sha(token);
  if(this.#owners.has(digest))throw Error("OWNER_EXISTS");
  const entry={scope,parent,exited:false};
  this.#owners.set(digest,entry);
  worker.once("exit",()=>{entry.exited=true});
  return digest;
 }
 async withVerifiedQuiescence(target,callback){
  if(this.#barrier||this.#writers!==0)return held("WRITERS_ACTIVE");
  const owner=this.#owners.get(target.owner_digest);
  if(!owner?.exited||owner.scope!==target.scope_key||owner.parent!==target.parent_id)return held("OWNER_EXIT_UNVERIFIED");
  this.#barrier=true;
  try{
   const approval=await this.#authorize(Object.freeze({...target}));
   if(approval?.approved!==true||approval.scope_key!==target.scope_key||approval.parent_id!==target.parent_id||
      approval.owner_digest!==target.owner_digest||approval.version!==target.version||
      approval.parent_event_id!==target.parent_event_id||approval.kind!==target.kind||
      typeof approval.proof_ref!=="string"||!/^[A-Za-z0-9:_.-]{1,160}$/.test(approval.proof_ref))return held("RECOVERY_UNAUTHORIZED");
   return await callback({...target,owner_terminated:true,all_writers_quiesced:true,approval_verified:true,proof_ref:approval.proof_ref});
  }finally{this.#barrier=false}
 }
}
