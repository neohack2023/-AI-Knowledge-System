// Server-internal candidate. A trusted administrative barrier must positively
// verify owner termination and prevent all relevant writers until the callback
// returns. No time-based takeover, client-supplied proof or automatic dispatch.
import {createHash} from "node:crypto";
const hash=x=>createHash("sha256").update(x).digest("hex");
const hold=code=>({state:"RECOVERY_HELD",code});
const nonempty=x=>typeof x==="string"&&x.length>0;
const proofMatches=(p,kind,scope,parent,token,version)=>p?.kind===kind&&
 p.scope_key===scope&&p.parent_id===parent&&p.owner_digest===hash(token)&&
 p.version===version&&p.owner_terminated===true&&p.all_writers_quiesced===true&&
 p.approval_verified===true&&typeof p.proof_ref==="string"&&/^[A-Za-z0-9:_.-]{1,160}$/.test(p.proof_ref);

export async function recoverStrandedIem({store,history,id,withVerifiedQuiescence}){
 if(typeof withVerifiedQuiescence!=="function")return hold("QUIESCENCE_UNAVAILABLE");
 return withVerifiedQuiescence(async proof=>{
  if(history.getBackendState().state!=="DURABLE_AVAILABLE")return hold("HISTORY_UNAVAILABLE");
  const raw=await store.query("SELECT * FROM iem_batch_reservations WHERE scope_key=? AND parent_id=? AND selection_id=?",id.scope_key,id.source_execution_id,id.selection_id);
  if(!raw||!["RUNNING","CANCEL_REQUESTED"].includes(raw.state)||!nonempty(raw.owner_token))return hold("NO_STRANDED_OWNER");
  if(!proofMatches(proof,"IEM",id.scope_key,id.source_execution_id,raw.owner_token,raw.updated_at))return hold("QUIESCENCE_UNVERIFIED");
  const p=await history.getByExecutionId(id.source_execution_id);
  if(p?.execution?.scope_key!==id.scope_key||p.execution.execution_id!==id.source_execution_id||
     p.execution.mode!=="LIVE"||p.execution.status!=="COMPLETED"||p.execution.authority_state!=="execution_truth"||
     !p.events?.length||p.events.at(-1).event_id!==proof.parent_event_id||
     history.getBackendState().state!=="DURABLE_AVAILABLE")return hold("PARENT_EVIDENCE_MISMATCH");
  const retired=await store.retireStranded(id,raw,proof.proof_ref);
  return retired??hold("CONCURRENT_CHANGE");
 });
}
export async function recoverStrandedLegacy({fence,history,scope,parent,withVerifiedQuiescence}){
 if(typeof withVerifiedQuiescence!=="function")return hold("QUIESCENCE_UNAVAILABLE");
 return withVerifiedQuiescence(async proof=>{
  if(history.getBackendState().state!=="DURABLE_AVAILABLE")return hold("HISTORY_UNAVAILABLE");
  const raw=await fence.query("SELECT * FROM iem_parent_fences WHERE scope_key=? AND parent_id=? AND retired_at IS NULL",scope,parent);
  if(!raw||!proofMatches(proof,"LEGACY",scope,parent,raw.token,raw.created_at))return hold("QUIESCENCE_UNVERIFIED");
  const p=await history.getByExecutionId(parent);
  const links=p?.links?.filter(l=>l.link_id==="runtime-state:"+parent&&l.scope_key===scope&&l.metadata?.kind==="KERNEL_STATE")??[];
  const count=await fence.query("SELECT COUNT(*) AS n FROM workflow_executions WHERE parent_execution_id=?",parent);
  // Deliberately narrow: only release an unchanged, completed parent with
  // no selection and no child. Other legacy states need adjudication.
  if(p?.execution?.execution_id!==parent||p.execution.scope_key!==scope||p.execution.mode!=="LIVE"||
     p.execution.status!=="COMPLETED"||p.execution.authority_state!=="execution_truth"||
     p.events?.at(-1)?.event_id!==proof.parent_event_id||links.length!==1||
     links[0].metadata.selected_next_action!==null||count?.n!==0||
     history.getBackendState().state!=="DURABLE_AVAILABLE")return hold("LEGACY_EVIDENCE_INSUFFICIENT");
  return await fence.retire(scope,parent,raw.token,raw.created_at,proof.proof_ref)?
    {state:"LEGACY_RETIRED",proof_ref:proof.proof_ref}:hold("CONCURRENT_CHANGE");
 });
}
