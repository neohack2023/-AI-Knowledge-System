import assert from "node:assert/strict";
import test from "node:test";
import {Miniflare} from "miniflare";
import {IemReservationStore,iemReservationSchema} from "../server/workflows/iem-reservation-store.mjs";
import {IemParentFence} from "../server/workflows/iem-parent-fence.mjs";

test("independent local D1 worker bindings contend on one database",async()=>{
 const script="export default {fetch(){return new Response('ok')}}";
 const mf=new Miniflare({workers:["writer-a","writer-b"].map(name=>({name,modules:true,script,d1Databases:{DB:"shared-iem-race"}}))});
 try{
  const a=await mf.getD1Database("DB","writer-a"), b=await mf.getD1Database("DB","writer-b");
  for(const ddl of iemReservationSchema)await a.prepare(ddl).run();
  assert.equal((await b.prepare("SELECT COUNT(*) AS n FROM iem_batch_reservations").first()).n,0);
  const sa=new IemReservationStore(a),sb=new IemReservationStore(b),fa=new IemParentFence(a),fb=new IemParentFence(b);
  for(let i=0;i<24;i++){
   const p={state:"PLAN_READY",selection_id:"s"+i,scope_key:"scope-a",source_execution_id:"parent"+i,fingerprint:"a".repeat(64)};
   const [r,l]=await Promise.all([sa.reserve(p),fb.acquire(p.scope_key,p.source_execution_id)]);
   assert.equal(Number(r.state==="RESERVED_NEW")+Number(!!l),1);
   if(l)assert.equal(await fa.release(p.scope_key,p.source_execution_id,l),true);
   else{
    const cs=await Promise.all([sa.claim(p),sb.claim(p)]);
    assert.equal(cs.filter(Boolean).length,1);
    await sa.finish(p,cs.find(Boolean).token,"BLOCKED","FRESHNESS_OR_HOLD");
   }
  }
  const p={state:"PLAN_READY",selection_id:"race-a",scope_key:"scope-a",source_execution_id:"race",fingerprint:"b".repeat(64)};
  const rs=await Promise.all([sa.reserve(p),sb.reserve({...p,selection_id:"race-b"})]);
  assert.equal(rs.filter(r=>r.state==="RESERVED_NEW").length,1);
  assert.equal(rs.filter(r=>r.state==="RESERVATION_CONFLICT").length,1);
 }finally{await mf.dispose();}
});
