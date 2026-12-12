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
export function createIemCandidateControls({service,authenticate,getMenu}){
 if(typeof authenticate!=="function"||typeof getMenu!=="function")throw Error("SESSION_PROVIDER_REQUIRED");
 return async request=>{
  const session=await authenticate(request);
  if(!session||typeof session.csrf!=="string"||!session.csrf||!session.scope_key||!session.batch_id)return response("Unauthorized",403);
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
