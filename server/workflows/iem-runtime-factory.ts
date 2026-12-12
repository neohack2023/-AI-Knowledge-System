import { D1ExecutionHistoryStore, type D1DatabaseLike } from "./d1-execution-history-store.ts";
import { DurableWorkflowRuntime, type CapabilityIdResolver } from "./durable-runtime.ts";
import { WorkflowExecutionKernel } from "./kernel.ts";
import { IemParentFence } from "./iem-parent-fence.mjs";
import { IemReservationStore } from "./iem-reservation-store.mjs";

// Explicit candidate binding only. No DDL, fallback or active registry change.
export async function createIemCandidateRuntime(db:D1DatabaseLike,resolveCapabilityId:CapabilityIdResolver){
 const history=await new D1ExecutionHistoryStore(db).initialize();
 if(history.getBackendState().state!=="DURABLE_AVAILABLE")throw Error("IEM_HISTORY_UNAVAILABLE");
 await db.prepare("SELECT selection_id,scope_key,parent_id,fingerprint,state,owner_token,child_id,reason_code,recovery_ref,cancel_requested,created_at,updated_at FROM iem_batch_reservations LIMIT 0").all();
 await db.prepare("SELECT scope_key,parent_id,token,created_at,retired_at,recovery_ref FROM iem_parent_fences LIMIT 0").all();
 const result=await db.prepare("SELECT name,sql FROM sqlite_master WHERE type='index' AND name IN ('iem_parent_active_idx','iem_single_active_idx')").all<{name:string;sql:string}>();
 const rows=result.results??[];
 const normalize=(x:string)=>x.toLowerCase().replace(/[\x60"\[\]\s]/g,"");
 if(rows.length!==2||!rows.some(x=>x.name==="iem_parent_active_idx"&&normalize(x.sql).includes("uniqueindexiem_parent_active_idxoniem_parent_fences(scope_key,parent_id)whereretired_atisnull"))||
 !rows.some(x=>x.name==="iem_single_active_idx"&&normalize(x.sql).includes("uniqueindexiem_single_active_idxoniem_batch_reservations((1))wherestatein('running','cancel_requested','reconcile_required')")))
 throw Error("IEM_INDEXES_UNVERIFIED");
 return {runtime:new DurableWorkflowRuntime(new WorkflowExecutionKernel(),history,resolveCapabilityId,new IemParentFence(db)),store:new IemReservationStore(db),history};
}
