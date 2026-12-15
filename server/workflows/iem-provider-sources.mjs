// Read-only source discovery extension, not a second registry or plugin installer.
// The provider returns a scope-filtered, session-authenticated observation of
// registered source operations. Availability does not imply write authorization.
const id=x=>typeof x==="string"&&/^[A-Za-z0-9_.:-]{1,180}$/.test(x);
const time=x=>typeof x==="string"?Date.parse(x):NaN;
const text=x=>typeof x==="string"&&x.length>0&&x.length<=180;
export function discoverIemSources(packet,q){
 if(!packet||packet.scope_key!==q.scope_key||packet.source_execution_id!==q.source_execution_id||
   packet.executor_id!==q.executor_id||packet.challenge!==q.challenge||packet.authenticated!==true||
   !Array.isArray(packet.sources)||packet.sources.length>256||
   !Number.isFinite(q.now)||!Number.isSafeInteger(q.maxAgeMs)||q.maxAgeMs<1||
   !Number.isFinite(time(packet.observed_at))||time(packet.observed_at)>q.now||
   q.now-time(packet.observed_at)>q.maxAgeMs||!(time(packet.expires_at)>q.now))return null;
 const rows=[],fingerprint_rows=[],ids=new Set();
 let expires_ms=Math.min(time(packet.expires_at),time(packet.observed_at)+q.maxAgeMs);
 for(const r of packet.sources){
   if(!id(r?.id)||!id(r.provider)||!id(r.operation)||!id(r.version)||!text(r.label)||ids.has(r.id)||
      r.scope_key!==q.scope_key||r.access!=="READ"||
      !["CONNECTED","UNAVAILABLE","UNKNOWN","AUTH_REQUIRED"].includes(r.connection)||
      typeof r.authorized!=="boolean"||typeof r.handler_available!=="boolean")return null;
   ids.add(r.id);
   let reason=null;
   if(r.connection!=="CONNECTED")reason="SOURCE_"+r.connection;
   else if(!id(r.connection_revision))reason="SOURCE_CONNECTION_UNVERIFIED";
   else if(!r.authorized||!r.handler_available)reason="SOURCE_PERMISSION_OR_HANDLER_UNAVAILABLE";
   else if(!Number.isFinite(time(r.observed_at))||time(r.observed_at)>q.now||q.now-time(r.observed_at)>q.maxAgeMs||!(time(r.expires_at)>q.now))reason="SOURCE_STALE";
   if(!reason)expires_ms=Math.min(expires_ms,time(r.expires_at),time(r.observed_at)+q.maxAgeMs);
   rows.push({id:r.id,provider:r.provider,label:r.label,operation:r.operation,access:"READ",selectable:!reason,reason});
   fingerprint_rows.push([r.id,r.provider,r.operation,r.version,r.connection,r.connection_revision??null,r.authorized,r.handler_available,reason]);
 }
 rows.sort((a,b)=>a.id.localeCompare(b.id));fingerprint_rows.sort((a,b)=>a[0].localeCompare(b[0]));
 return {rows,fingerprint_rows,expires_ms};
}
