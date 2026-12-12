import { randomUUID } from "node:crypto";

// Candidate additive schema on the existing execution-history DB binding.
// Apply only through a separately qualified migration; never run DDL on request.
export const iemReservationSchema = [
  "CREATE TABLE iem_batch_reservations (selection_id TEXT PRIMARY KEY NOT NULL, scope_key TEXT NOT NULL, parent_id TEXT NOT NULL, fingerprint TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('RESERVED','RUNNING','CANCEL_REQUESTED','CANCELLED','COMPLETED','BLOCKED','RECONCILE_REQUIRED')), owner_token TEXT, child_id TEXT, reason_code TEXT, recovery_ref TEXT, cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK(cancel_requested IN (0,1)), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(scope_key,parent_id))",
  "CREATE TABLE iem_parent_fences (scope_key TEXT NOT NULL, parent_id TEXT NOT NULL, token TEXT PRIMARY KEY NOT NULL, created_at TEXT NOT NULL, retired_at TEXT, recovery_ref TEXT)",
  "CREATE UNIQUE INDEX iem_parent_active_idx ON iem_parent_fences(scope_key,parent_id) WHERE retired_at IS NULL",
  "CREATE UNIQUE INDEX iem_single_active_idx ON iem_batch_reservations((1)) WHERE state IN ('RUNNING','CANCEL_REQUESTED','RECONCILE_REQUIRED')"
];
const identity = x => [x.scope_key,x.source_execution_id,x.selection_id];
const safeId = x => typeof x==="string" && /^[A-Za-z0-9:_.-]{1,160}$/.test(x);
const safeIdentity = x => identity(x).every(safeId);
const present = row => row && ({
  selection_id:row.selection_id,scope_key:row.scope_key,source_execution_id:row.parent_id,
  fingerprint:row.fingerprint,state:row.state,child_execution_id:row.child_id,
  reason_code:row.reason_code,recovery_ref:row.recovery_ref,cancel_requested:row.cancel_requested===1,created_at:row.created_at,updated_at:row.updated_at
});
const now = () => new Date().toISOString();
const allowedReasons = new Set(["FRESHNESS_OR_HOLD","LEGACY_SELECTION_EXISTS","CHILD_NOT_QUEUED","CHILD_NOT_COMPLETED","CHILD_CANCEL_UNCONFIRMED","AMBIGUOUS_EXECUTION","STEP_LIMIT","DURABILITY_LOST"]);

export class IemReservationStore {
  constructor(db) { this.db=db; }
  async query(sql,...args) { return this.db.prepare(sql).bind(...args).first(); }
  async get(id) {
    if (!safeIdentity(id)) throw new Error("INVALID_IDENTITY");
    return present(await this.query("SELECT * FROM iem_batch_reservations WHERE scope_key=? AND parent_id=? AND selection_id=?",...identity(id)));
  }
  async reserve(plan) {
    if (!safeIdentity(plan) || plan.state!=="PLAN_READY" || !/^[a-f0-9]{64}$/.test(plan.fingerprint))
      throw new Error("INVALID_PLAN");
    const t=now();
    const row=await this.query("INSERT INTO iem_batch_reservations(selection_id,scope_key,parent_id,fingerprint,state,created_at,updated_at) SELECT ?,?,?,?,'RESERVED',?,? WHERE NOT EXISTS(SELECT 1 FROM iem_parent_fences WHERE scope_key=? AND parent_id=? AND retired_at IS NULL) ON CONFLICT DO NOTHING RETURNING *",plan.selection_id,plan.scope_key,plan.source_execution_id,plan.fingerprint,t,t,plan.scope_key,plan.source_execution_id);
    if(row) return {state:"RESERVED_NEW",receipt:present(row)};
    const prior=await this.get(plan);
    if(prior && prior.fingerprint===plan.fingerprint) return {state:"EXISTING_RECEIPT",receipt:prior};
    return {state:"RESERVATION_CONFLICT"};
  }
  async claim(id) {
    if(!safeIdentity(id)) throw new Error("INVALID_IDENTITY");
    const token=randomUUID();
    const row=await this.query("UPDATE iem_batch_reservations SET state='RUNNING',owner_token=?,updated_at=? WHERE scope_key=? AND parent_id=? AND selection_id=? AND state='RESERVED' AND NOT EXISTS (SELECT 1 FROM iem_batch_reservations WHERE state IN ('RUNNING','CANCEL_REQUESTED','RECONCILE_REQUIRED')) AND NOT EXISTS (SELECT 1 FROM iem_parent_fences WHERE scope_key=? AND parent_id=? AND retired_at IS NULL) RETURNING *",token,now(),...identity(id),id.scope_key,id.source_execution_id);
    return row?{token,receipt:present(row)}:null;
  }
  async cancel(id) {
    if(!safeIdentity(id)) throw new Error("INVALID_IDENTITY");
    const row=await this.query("UPDATE iem_batch_reservations SET state=CASE WHEN state='RESERVED' THEN 'CANCELLED' ELSE 'CANCEL_REQUESTED' END,cancel_requested=1,updated_at=? WHERE scope_key=? AND parent_id=? AND selection_id=? AND state IN ('RESERVED','RUNNING') RETURNING *",now(),...identity(id));
    return present(row)??await this.get(id);
  }
  async recordChild(id,token,childId) {
    if(!safeIdentity(id)||!safeId(token)||!safeId(childId)) throw new Error("INVALID_IDENTITY");
    const row=await this.query("UPDATE iem_batch_reservations SET child_id=?,updated_at=? WHERE scope_key=? AND parent_id=? AND selection_id=? AND owner_token=? AND state IN ('RUNNING','CANCEL_REQUESTED') AND child_id IS NULL RETURNING *",childId,now(),...identity(id),token);
    if(!row) throw new Error("CHILD_RECORD_CONFLICT");
    return present(row);
  }
  // Internal recovery primitive. Caller must hold independently verified quiescence.
  async retireStranded(id,expected,proofRef) {
    if(!safeIdentity(id)||!safeId(expected.owner_token)||!safeId(proofRef)) throw new Error("INVALID_RECOVERY");
    const row=await this.query("UPDATE iem_batch_reservations SET state='RECONCILE_REQUIRED',owner_token=NULL,recovery_ref=?,reason_code='AMBIGUOUS_EXECUTION',updated_at=? WHERE scope_key=? AND parent_id=? AND selection_id=? AND owner_token=? AND fingerprint=? AND updated_at=? AND state IN ('RUNNING','CANCEL_REQUESTED') RETURNING *",proofRef,now(),...identity(id),expected.owner_token,expected.fingerprint,expected.updated_at);
    return present(row);
  }
  async settle(id,expected,childId,outcome) {
    if(!safeIdentity(id)||!safeId(childId)||!["COMPLETED","CANCELLED"].includes(outcome)) throw new Error("INVALID_RECONCILIATION");
    const row=await this.query("UPDATE iem_batch_reservations SET state=?,child_id=?,reason_code=NULL,updated_at=? WHERE scope_key=? AND parent_id=? AND selection_id=? AND state='RECONCILE_REQUIRED' AND owner_token IS NULL AND fingerprint=? AND updated_at=? AND (child_id IS NULL OR child_id=?) AND (?='CANCELLED' OR cancel_requested=0) RETURNING *",outcome,childId,now(),...identity(id),expected.fingerprint,expected.updated_at,childId,outcome);
    return present(row);
  }
  async finish(id,token,outcome,reason=null) {
    if(!safeIdentity(id)||!safeId(token)||!["COMPLETED","BLOCKED","CANCELLED","RECONCILE_REQUIRED"].includes(outcome)||
       (reason!==null&&!allowedReasons.has(reason))) throw new Error("INVALID_OUTCOME");
    // A concurrent cancel must not be overwritten by a success report.
    const row=await this.query("UPDATE iem_batch_reservations SET state=CASE WHEN state='CANCEL_REQUESTED' AND ? IN ('COMPLETED','BLOCKED') THEN 'RECONCILE_REQUIRED' ELSE ? END,reason_code=?,owner_token=NULL,updated_at=? WHERE scope_key=? AND parent_id=? AND selection_id=? AND owner_token=? AND state IN ('RUNNING','CANCEL_REQUESTED') RETURNING *",outcome,outcome,reason,now(),...identity(id),token);
    if(!row) throw new Error("FINISH_CONFLICT");
    return present(row);
  }
}
