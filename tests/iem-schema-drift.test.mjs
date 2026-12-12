import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {DatabaseSync} from "node:sqlite";
test("link declaration matches persisted history rather than inventing workflow_id",async()=>{
 const schema=await readFile(new URL("../db/schema.ts",import.meta.url),"utf8");
 const base=await readFile(new URL("../drizzle/0000_execution_history.sql",import.meta.url),"utf8");
 const snapshot=JSON.parse(await readFile(new URL("../drizzle/meta/0000_snapshot.json",import.meta.url),"utf8"));
 const db=new DatabaseSync(":memory:");db.exec(base);
 const actual=db.prepare("PRAGMA table_info(workflow_execution_links)").all().map(x=>x.name).sort();
 const declared=schema.split('export const workflowExecutionLinks = sqliteTable("workflow_execution_links", {')[1].split("}, (table)")[0];
 const fields=[...declared.matchAll(/text\("([^"]+)"\)/g)].map(x=>x[1]).sort();
 assert.deepEqual(fields,actual);assert.deepEqual(actual,Object.keys(snapshot.tables.workflow_execution_links.columns).sort());
});
