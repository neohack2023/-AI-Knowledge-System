import assert from "node:assert/strict";
import test from "node:test";
import {DatabaseSync} from "node:sqlite";
import {readFile} from "node:fs/promises";
import {iemReservationSchema} from "../server/workflows/iem-reservation-store.mjs";
const baseline=await readFile(new URL("../drizzle/0000_execution_history.sql",import.meta.url),"utf8");
const staged=await readFile(new URL("../db/iem/0001_candidate.sql",import.meta.url),"utf8");
test("staged IEM migration matches runtime schema and preserves complete baseline",()=>{
 const db=new DatabaseSync(":memory:");
 db.exec(baseline);
 db.exec("INSERT INTO workflow_executions(execution_id,scope_key,capability_id,workflow_id,mode,status,created_at,input_json,authority_owner,authority_domain,authority_state) VALUES('p','s','c','w','LIVE','COMPLETED','2026-01-01','{}','o','d','execution_truth')");
 db.exec("INSERT INTO workflow_execution_events(event_id,execution_id,scope_key,capability_id,workflow_id,event_type,status,sequence,emitted_at) VALUES('e','p','s','c','w','complete','COMPLETED',1,'2026-01-01')");
 db.exec("INSERT INTO workflow_execution_links(link_id,execution_id,scope_key,capability_id,link_type,target_id,source_system,authority_owner,authority_domain,authority_state,created_at,metadata_json) VALUES('l','p','s','c','RELATED_EXECUTION','p','runtime','o','d','execution_truth','2026-01-01','{}')");
 const dump=()=>["workflow_executions","workflow_execution_events","workflow_execution_links"].map(t=>db.prepare("SELECT * FROM "+t).all());
 const before=dump(),schema=db.prepare("SELECT name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all();
 assert.deepEqual(staged.split("--> statement-breakpoint").map(x=>x.trim().replace(/;$/,"")),iemReservationSchema);
 db.exec("BEGIN");db.exec(staged);db.exec("COMMIT");assert.deepEqual(dump(),before);
 assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check,"ok");
 assert.equal(db.prepare("SELECT COUNT(*) n FROM iem_batch_reservations").get().n,0);
 // Rollback rehearsal only on an empty disposable candidate schema.
 db.exec("BEGIN; DROP TABLE iem_parent_fences; DROP TABLE iem_batch_reservations; COMMIT;");
 assert.deepEqual(dump(),before);assert.deepEqual(db.prepare("SELECT name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all(),schema);
 db.exec(staged);assert.deepEqual(dump(),before);
});
