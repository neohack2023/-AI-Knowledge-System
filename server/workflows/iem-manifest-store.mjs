import {randomUUID} from "node:crypto";
import {compileIemDiagnosticManifest} from "./iem-multi-dispatch.mjs";
export const iemManifestSchema = "CREATE TABLE iem_batch_manifests (batch_id TEXT PRIMARY KEY NOT NULL, scope_key TEXT NOT NULL, digest TEXT NOT NULL, manifest_json TEXT NOT NULL, approval_ref TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('READY','RUNNING','COMPLETED','BLOCKED','CANCEL_REQUESTED','CANCELLED','RECONCILE_REQUIRED')), owner_token TEXT, cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK(cancel_requested IN (0,1)), created_at TEXT NOT NULL, updated_at TEXT NOT NULL)";
const valid=x=>typeof x==="string"&&/^[A-Za-z0-9:_.-]{1,160}$/.test(x);
const now=()=>new Date().toISOString();
const view=r=>r&&({batch_id:r.batch_id,scope_key:r.scope_key,digest:r.digest,approval_ref:r.approval_ref,state:r.state,cancel_requested:r.cancel_requested===1,created_at:r.created_at,updated_at:r.updated_at});
export class IemManifestStore{
 constructor(db){this.db=db}
 async q(sql,...args){return this.db.prepare(sql).bind(...args).first()}
 async raw(scope,id){if(!valid(scope)||!valid(id))throw Error("INVALID_ID");return this.q("SELECT * FROM iem_batch_manifests WHERE scope_key=? AND batch_id=?",scope,id)}
 async read(scope,id){const r=await this.raw(scope,id);if(!r)return null;const c=compileIemDiagnosticManifest(JSON.parse(r.manifest_json));if(c.state!=="READY"||c.digest!==r.digest||c.manifest.scope_key!==scope||c.manifest.batch_id!==id)throw Error("MANIFEST_INTEGRITY");return {...view(r),compiled:c}}
 async create(c,approval){
  if(c?.state!=="READY"||approval?.approved!==true||approval.digest!==c.digest||approval.scope_key!==c.manifest.scope_key||approval.batch_id!==c.manifest.batch_id||!valid(approval.approval_ref))throw Error("APPROVAL_UNVERIFIED");
  const check=compileIemDiagnosticManifest(c.manifest);if(check.state!=="READY"||check.digest!==c.digest)throw Error("INVALID_MANIFEST");
  const {scope_key,batch_id}=check.manifest,t=now();
  const row=await this.q("INSERT INTO iem_batch_manifests(batch_id,scope_key,digest,manifest_json,approval_ref,state,created_at,updated_at) VALUES(?,?,?,?,?,'READY',?,?) ON CONFLICT DO NOTHING RETURNING *",batch_id,scope_key,c.digest,JSON.stringify(check.manifest),approval.approval_ref,t,t);
  if(row)return view(row);
  const prior=await this.raw(scope_key,batch_id);
  if(prior?.digest!==c.digest||prior.approval_ref!==approval.approval_ref)throw Error("MANIFEST_CONFLICT");return view(prior);
 }
 async claim(scope,id,digest){
  const token=randomUUID();
  const r=await this.q("UPDATE iem_batch_manifests SET state='RUNNING',owner_token=?,updated_at=? WHERE scope_key=? AND batch_id=? AND digest=? AND state='READY' AND cancel_requested=0 RETURNING *",token,now(),scope,id,digest);
  return r?{token,receipt:view(r)}:null;
 }
 async cancel(scope,id){
  const r=await this.q("UPDATE iem_batch_manifests SET state=CASE WHEN state='READY' THEN 'CANCELLED' ELSE 'CANCEL_REQUESTED' END,cancel_requested=1,updated_at=? WHERE scope_key=? AND batch_id=? AND state IN ('READY','RUNNING') RETURNING *",now(),scope,id);
  return view(r??await this.raw(scope,id));
 }
 async finish(scope,id,token,outcome){
  if(!["COMPLETED","BLOCKED","CANCELLED","RECONCILE_REQUIRED"].includes(outcome))throw Error("INVALID_OUTCOME");
  const r=await this.q("UPDATE iem_batch_manifests SET state=CASE WHEN cancel_requested=1 AND ?!='CANCELLED' THEN 'RECONCILE_REQUIRED' ELSE ? END,owner_token=NULL,updated_at=? WHERE scope_key=? AND batch_id=? AND owner_token=? AND state IN ('RUNNING','CANCEL_REQUESTED') RETURNING *",outcome,outcome,now(),scope,id,token);
  if(!r)throw Error("MANIFEST_FINISH_CONFLICT");return view(r);
 }
}
