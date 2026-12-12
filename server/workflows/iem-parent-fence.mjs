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
    return !!await this.query("DELETE FROM iem_parent_fences WHERE scope_key=? AND parent_id=? AND token=? RETURNING token",scope,parent,token);
  }
  async owns(scope,parent,token,allowCancel=false){
    return !!await this.query("SELECT 1 AS ok FROM iem_batch_reservations WHERE scope_key=? AND parent_id=? AND owner_token=? AND (state='RUNNING' OR (?=1 AND state='CANCEL_REQUESTED'))",scope,parent,token,allowCancel?1:0);
  }
}
