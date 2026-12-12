import {randomUUID} from "node:crypto";

// Shared durable admission fence. Unknown outcomes hold the lock.
export class IemParentFence {
  constructor(db){this.db=db;}
  async query(sql,...args){return this.db.prepare(sql).bind(...args).first();}
  async acquire(scope,parent){
    const token=randomUUID();
    const r=await this.query("INSERT INTO iem_parent_fences(scope_key,parent_id,token,created_at) SELECT ?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM iem_batch_reservations WHERE scope_key=? AND parent_id=?) ON CONFLICT DO NOTHING RETURNING token",scope,parent,token,new Date().toISOString(),scope,parent);
    return r?.token??null;
  }
  async release(scope,parent,token){
    return !!await this.query("DELETE FROM iem_parent_fences WHERE scope_key=? AND parent_id=? AND token=? AND retired_at IS NULL RETURNING token",scope,parent,token);
  }
  // Recovery preserves the retired row and proof reference; no raw token in public receipts.
  async retire(scope,parent,token,createdAt,proofRef){
    if(![scope,parent,token,proofRef].every(x=>typeof x==="string"&&/^[A-Za-z0-9:_.-]{1,160}$/.test(x))) throw Error("INVALID_RECOVERY");
    return !!await this.query("UPDATE iem_parent_fences SET retired_at=?,recovery_ref=? WHERE scope_key=? AND parent_id=? AND token=? AND created_at=? AND retired_at IS NULL RETURNING token",new Date().toISOString(),proofRef,scope,parent,token,createdAt);
  }
  async owns(scope,parent,token,allowCancel=false){
    return !!await this.query("SELECT 1 AS ok FROM iem_batch_reservations WHERE scope_key=? AND parent_id=? AND owner_token=? AND (state='RUNNING' OR (?=1 AND state='CANCEL_REQUESTED'))",scope,parent,token,allowCancel?1:0);
  }
}
