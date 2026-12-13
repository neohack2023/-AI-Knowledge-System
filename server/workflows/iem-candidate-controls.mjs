import {randomUUID} from "node:crypto";
import {hostSelectionRequest,resolveHostSelection} from "../../shared/iem-host-selection.mjs";
import {projectIemReceipt} from "./iem-planner.mjs";
import {projectHybridCockpit} from "../coding-harness/hybrid-verification.mjs";
// Isolated candidate adapter. No public Next/Cloudflare route is registered.
// Embedding host must provide an authenticated, scope-bound session and CSRF
// proof. The menu contains server-owned operation descriptors only.
const esc=x=>String(x??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const response=(body,status=200)=>new Response(body,{status,headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store","content-security-policy":"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'","x-content-type-options":"nosniff"}});
const attr=x=>esc(x);
export function renderIemCandidate({session,menu,status,message=""}){
 const csrf='<input type="hidden" name="csrf" value="'+attr(session.csrf)+'">';
 const action=(name,label,disabled=false)=>'<button name="action" value="'+name+'"'+(disabled?" disabled":"")+'>'+label+'</button>';
 const ops=status?.operations??[];
 const state=status?.state??"UNPREPARED";
 return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>IEM candidate</title><style>body{font:16px system-ui;max-width:48rem;margin:24px auto;padding:0 16px;color:#18252b}fieldset{border:1px solid #aab8bc;border-radius:8px;padding:16px}label{display:block;padding:12px 0;border-bottom:1px solid #ddd}button{padding:12px;margin:8px 6px 8px 0}small{display:block;color:#54636a}li{padding:8px 0;overflow-wrap:anywhere}output{display:block;padding:10px 0}</style><main><h1>AIOS IEM candidate</h1><p>Isolated diagnostic execution · '+esc(session.scope_key)+'</p><output role="status">'+esc(message)+'</output><form method="post">'+csrf+
 (!status?'<fieldset><legend>Select operations</legend>'+menu.map(o=>'<label><input type="checkbox" name="operation" value="'+attr(o.id)+'"> '+esc(o.id)+'<small>Diagnostic · requires '+esc(o.requires.join(", ")||"none")+'</small></label>').join("")+'</fieldset>'+action("prepare","Prepare selected operations"):"")+
 '<p>Batch state: <strong>'+esc(state)+'</strong></p><p>Verified diagnostics: '+esc(status?.verified_count??0)+' / '+esc(ops.length)+'</p><ol>'+ops.map(o=>'<li>'+esc(o.id)+' — '+esc(o.state)+'<small>'+esc(o.child?.execution_id??"No verified child receipt")+'</small></li>').join("")+'</ol>'+
 action("execute","Execute batch",state!=="READY")+action("refresh","Refresh status")+action("cancel","Request cancellation",!["READY","RUNNING"].includes(state))+'</form></main></html>';
}
export function createIemCandidateControls({service,authenticate,getMenu,hostMatrix,getHostContext,getHostReceipts,getHybridVerification}){
 const hostMode=hostMatrix!==undefined||getHostContext!==undefined;
 if(typeof authenticate!=="function"||(!hostMode&&typeof getMenu!=="function")||
 (hostMode&&(typeof hostMatrix?.resolve!=="function"||typeof hostMatrix?.plan!=="function"||typeof getHostContext!=="function"))||
 (getHostReceipts!==undefined&&typeof getHostReceipts!=="function")||
 (getHybridVerification!==undefined&&typeof getHybridVerification!=="function"))throw Error("SESSION_PROVIDER_REQUIRED");
 return async request=>{
  const session=await authenticate(request);
  if(!session||typeof session.csrf!=="string"||!session.csrf||!session.scope_key||!session.batch_id)return response("Unauthorized",403);
  if(hostMode)return handleHostCandidate({request,session,hostMatrix,getHostContext,getHostReceipts,getHybridVerification});
  const menu=await getMenu(session);
  if(!Array.isArray(menu)||menu.some(o=>o.request.scope_key!==session.scope_key))return response("Menu unavailable",503);
  let message="";
  if(request.method==="POST"){
   if(request.headers.get("content-type")?.split(";")[0]!=="application/x-www-form-urlencoded")return response("Unsupported form",415);
   const raw=await request.text();if(raw.length>8192)return response("Form too large",413);
   const form=new URLSearchParams(raw);
   if(form.get("csrf")!==session.csrf)return response("Unauthorized",403);
   const action=form.get("action");
   try{
    if(action==="prepare"){
     const ids=form.getAll("operation");
     const selected=menu.filter(o=>ids.includes(o.id));
     if(ids.length!==selected.length||selected.length<2||selected.some(o=>o.requires.some(d=>!ids.includes(d))))return response("Select at least two eligible operations and all prerequisites",400);
     const result=await service.prepare({batch_id:session.batch_id,scope_key:session.scope_key,operations:selected});
     message=result.state==="READY"?"Selection prepared; execute when ready.":result.code??result.state;
    }else if(action==="execute"){
     const r=await service.execute(session.scope_key,session.batch_id);message=r?.code??r?.state??"Unavailable";
    }else if(action==="cancel"){
     const r=await service.cancel(session.scope_key,session.batch_id);message=r?.state??"No batch";
    }else if(action!=="refresh")return response("Unsupported action",400);
   }catch{return response("Candidate operation unavailable; inspect durable state before retrying",409)}
  }else if(request.method!=="GET")return response("Unsupported method",405);
  const status=await service.status(session.scope_key,session.batch_id);
  return response(renderIemCandidate({session,menu,status,message}));
 };
}

const field=(name,value)=>'<input type="hidden" name="'+attr(name)+'" value="'+attr(value)+'">';
const checkbox=(name,row)=>'<label><input type="checkbox" name="'+name+'" value="'+attr(row.id)+'"'+(row.selectable?'':' disabled')+'> '+esc(row.label)+'</label>';
const options=(name,values)=>'<label>'+esc(name)+' <select name="'+attr(name)+'">'+values.map(v=>'<option>'+esc(v)+'</option>').join("")+'</select></label>';
function renderHybrid(h){
 if(!h)return "<section><h2>Hybrid CI verification</h2><p>Current scoped verification evidence unavailable.</p></section>";
 const r=h.resources,f=h.finding,gib=n=>(n/1073741824).toFixed(2);
 return "<section><h2>Hybrid CI verification</h2><p>Head "+esc(h.head_sha)+" · "+esc(h.obligation_id)+"</p><p>Route: <strong>"+esc(h.route)+"</strong> "+esc(h.route_code??"")+"</p><p>CPU available estimate: "+esc(r.free_cpu_threads)+" · RAM "+gib(r.free_ram_bytes)+" GiB · GPU "+gib(r.free_gpu_bytes)+" GiB · Storage "+gib(r.free_storage_bytes)+" GiB (reserve "+gib(r.storage_floor_bytes)+" GiB)</p><p>Workload lock: "+esc(r.lock_state)+"</p><ul>"+h.reasons.map(x=>"<li>"+esc(x.executor_id)+" — "+esc(x.reason)+"</li>").join("")+"</ul>"+(f?"<p>Finding: "+esc(f.severity)+" / "+esc(f.priority)+" / "+esc(f.origin)+" / "+esc(f.confidence)+" — "+esc(f.disposition)+(f.required_obligation_unresolved?" · Required obligation unresolved":"")+"</p>":"<p>No bound finding supplied.</p>")+"<p>Receipt: "+esc(h.receipt_state)+"</p><p>Advisory only; no dispatch or acceptance.</p></section>";
}
export function renderIemHostCandidate({session,projection,receipts=[],message="",hybrid}){
 const p=projection,identity=["matrix_id","registry_revision","handoff_revision","state_fingerprint","source_execution_id","executor_id","expires_at"];
 return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Adaptive IEM</title><style>body{font:16px system-ui;max-width:48rem;margin:20px auto;padding:0 16px}fieldset{border:1px solid #aab8bc;border-radius:8px;margin:12px 0;padding:14px}label{display:block;padding:8px 0}small{display:block;overflow-wrap:anywhere}button,select{padding:10px;margin:8px 0}output{display:block;padding:10px 0}</style><main><h1>Adaptive Engineering Matrix</h1><p>Candidate planning only · '+esc(session.scope_key)+'</p><output role="status">'+esc(message)+'</output>'+
 (p?'<p>Executor '+esc(p.executor_id)+' · expires '+esc(p.expires_at)+'</p><form method="post">'+field("csrf",session.csrf)+identity.map(k=>field(k,p[k])).join("")+
 '<fieldset><legend>Engineering operations</legend>'+p.rows.map(r=>checkbox("operation",r)+'<small>'+esc(r.description)+' · Requires '+esc(r.prerequisites.join(", ")||"none")+' · Sources '+esc((r.required_sources??[]).join(", ")||"none")+(r.approval_required?' · Approval required':'')+(r.selectable?'':' · Blocked: '+esc(r.reason))+'</small>').join("")+'</fieldset>'+
 (p.source_options?'<fieldset><legend>Integrations</legend>'+p.source_options.map(r=>checkbox("source",r)+'<small>'+esc(r.provider)+' · '+esc(r.operation)+' · Read only'+(r.selectable?'':' · '+esc(r.reason))+'</small>').join("")+'</fieldset>':'')+
 '<label><input type="checkbox" name="include_dependencies" value="yes"> Confirm all displayed required prerequisites</label>'+
 options("strategy",["Adaptive","Sequential","Parallel",...(p.experimental_options?.length?["Experimental"]:[])])+options("budget",p.budgets)+options("failure_policy",["Pivot","Stop","Retry bounded","Continue independent"])+'<button name="action" value="plan"'+(!p.rows.some(r=>r.selectable)?' disabled':'')+'>Validate selected batch</button> <button name="action" value="refresh">Refresh</button></form>':'<p>Host projection unavailable. No operations are selectable.</p>')+
 (hybrid!==undefined?renderHybrid(hybrid):"")+'<h2>Observed execution receipts</h2>'+(receipts.length?'<ul>'+receipts.map(r=>'<li>'+esc(r.execution_id)+' — '+esc(r.status)+'<small>'+esc(r.verification)+'</small></li>').join("")+'</ul>':'<p>No scoped execution receipt supplied.</p>')+'<p>Planning does not dispatch, grant authority or promote capabilities.</p></main></html>';
}
async function handleHostCandidate({request,session,hostMatrix,getHostContext,getHostReceipts,getHybridVerification}){
 let target;
 try{target=await getHostContext(session)}catch{return response("Host context unavailable",503)}
 if(!target?.envelope||target.envelope.scope_key!==session.scope_key||typeof target.executor_id!=="string")return response("Scope or executor mismatch",403);
 let resolved;
 try{resolved=await hostMatrix.resolve(target)}catch{return response("Host projection unavailable",503)}
 const p=resolved.state==="READY"?resolved.projection:null;
 if(p&&(p.scope_key!==session.scope_key||p.executor_id!==target.executor_id||p.source_execution_id!==target.envelope.execution_id))return response("Scope or executor mismatch",403);
 let message=p?"":resolved.code??"Host projection unavailable",status=200;
 if(request.method==="POST"){
  if(request.headers.get("content-type")?.split(";")[0]!=="application/x-www-form-urlencoded")return response("Unsupported form",415);
  const raw=await request.text();if(raw.length>8192)return response("Form too large",413);
  const form=new URLSearchParams(raw);if(form.get("csrf")!==session.csrf)return response("Unauthorized",403);
  const action=form.get("action");
  if(action==="plan"){
   const identity=["matrix_id","registry_revision","handoff_revision","state_fingerprint","source_execution_id","executor_id"];
   if(!p||identity.some(k=>form.get(k)!==p[k])||!(Date.parse(form.get("expires_at"))>Date.now())){
    message="STALE_SELECTION — refresh and confirm again";status=409;
   }else{
    const explicit_ids=form.getAll("operation"),closure=resolveHostSelection(p,explicit_ids);
    const confirmed_ids=form.get("include_dependencies")==="yes"&&closure.state==="READY"?closure.resolved_ids:explicit_ids;
    const selection=hostSelectionRequest(p,{selection_id:randomUUID(),explicit_ids,confirmed_ids,strategy:form.get("strategy"),budget:form.get("budget"),failure_policy:form.get("failure_policy"),...(p.source_options?{selected_sources:form.getAll("source")}:{})});
    if(selection.state!=="READY"){message=selection.code??"CONFIRM_DEPENDENCIES";status=409;}
    else{
     try{const plan=await hostMatrix.plan({...target,request:selection.request});message=plan.code??plan.state;status=["PLAN_READY","EXPERIMENT_READY","APPROVAL_REQUIRED"].includes(plan.state)?200:409;}
     catch{message="PLAN_UNAVAILABLE";status=503;}
    }
   }
  }else if(action!=="refresh")return response("Unsupported action",400);
 }else if(request.method!=="GET")return response("Unsupported method",405);
 let receipts=[];
 if(getHostReceipts)try{
  const snapshots=await getHostReceipts(session,target);
  if(Array.isArray(snapshots))receipts=snapshots.slice(0,50).map(s=>projectIemReceipt(s,session.scope_key,target.envelope.execution_id)).filter(Boolean);
 }catch{message+=(message?" · ":"")+"Receipt source unavailable";}
 let hybrid;
 if(getHybridVerification){hybrid=null;try{const packet=await getHybridVerification(session,target);hybrid=projectHybridCockpit({packet,scope_key:session.scope_key,source_execution_id:target.envelope.execution_id,executor_id:target.executor_id});}catch{message+=(message?" · ":"")+"Hybrid evidence unavailable";}}
 return response(renderIemHostCandidate({session,projection:p,receipts,message,hybrid}),status);
}
