import assert from "node:assert/strict";
import test from "node:test";
import {DatabaseSync} from "node:sqlite";
import {spawnSync} from "node:child_process";
import {mkdtemp,readFile,writeFile,cp,rm,readdir,mkdir} from "node:fs/promises";
import {join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {iemReservationSchema} from "../server/workflows/iem-reservation-store.mjs";
const root=fileURLToPath(new URL("..",import.meta.url));
test("generate candidate migration from copied baseline journal without rewriting history",async()=>{
 const outputs=join(root,"outputs");await mkdir(outputs,{recursive:true});
 const temp=await mkdtemp(join(outputs,"iem-drizzle-"));
 try{
  const out=join(temp,"migrations");await cp(join(root,"drizzle"),out,{recursive:true});
  const original=await readFile(join(root,"db/schema.ts"),"utf8");
  const marker='export const workflowExecutionLinks = sqliteTable("workflow_execution_links", {';
  const split=original.indexOf(marker);assert.ok(split>=0);
  // Explicit temporary projection of the actual baseline, not a source repair.
  const tail=original.slice(split),drift='  workflowId: text("workflow_id").notNull(),\n';
  assert.ok(tail.includes(drift),"re-evaluate baseline projection if drift changes");
  const baselineProjection=original.slice(0,split)+tail.replace(drift,"");
  const candidatePath=resolve(root,"db/iem/schema.ts").replaceAll("\\","/");
  const schemaPath=join(temp,"schema.ts");
  await writeFile(schemaPath,baselineProjection+'\nexport * from '+JSON.stringify(candidatePath)+';\n');
  const cli=join(root,"node_modules/drizzle-kit/bin.cjs");
  const proc=spawnSync(process.execPath,[cli,"generate","--dialect=sqlite","--schema="+schemaPath,"--out="+out,"--name=iem_candidate"],{cwd:root,encoding:"utf8",timeout:90000});
  assert.equal(proc.status,0,(proc.stdout??"")+"\n"+(proc.stderr??""));
  const journal=JSON.parse(await readFile(join(out,"meta/_journal.json"),"utf8"));
  assert.equal(journal.entries.length,2);assert.equal(journal.entries[0].tag,"0000_execution_history");
  const generated=await readFile(join(out,journal.entries[1].tag+".sql"),"utf8");
  assert.doesNotMatch(generated,/\b(?:DROP|ALTER|INSERT INTO|DELETE FROM)\b/i);
  assert.doesNotMatch(generated,/workflow_execution_(?:events|links)|workflow_executions/i);
  const snapshots=(await readdir(join(out,"meta"))).filter(n=>n.endsWith("_snapshot.json")).sort();
  assert.equal(snapshots.length,2);
  const old=JSON.parse(await readFile(join(out,"meta",snapshots[0]),"utf8"));
  const next=JSON.parse(await readFile(join(out,"meta",snapshots[1]),"utf8"));
  assert.equal(next.prevId,old.id);
  assert.deepEqual(Object.keys(next.tables).sort(),[...Object.keys(old.tables),"iem_batch_reservations","iem_parent_fences"].sort());
  const a=new DatabaseSync(":memory:"),b=new DatabaseSync(":memory:");
  for(const ddl of iemReservationSchema)a.exec(ddl);b.exec(generated);
  for(const table of ["iem_batch_reservations","iem_parent_fences"]){
   assert.deepEqual(a.prepare("PRAGMA table_info("+table+")").all(),b.prepare("PRAGMA table_info("+table+")").all());
  }
  for(const db of [a,b]){
   const reserve=db.prepare("INSERT INTO iem_batch_reservations(selection_id,scope_key,parent_id,fingerprint,state,created_at,updated_at) VALUES(?,?,?,?,?,?,?)");
   const put=(id,parent,state)=>reserve.run(id,"scope",parent,"f",state,"t","t");
   put("a","p1","RUNNING");assert.throws(()=>put("b","p2","RUNNING"));
   assert.throws(()=>put("c","p1","RESERVED"));assert.throws(()=>put("d","p3","BAD"));
   const fence=db.prepare("INSERT INTO iem_parent_fences(scope_key,parent_id,token,created_at) VALUES('s','p',?,'t')");
   fence.run("a");assert.throws(()=>fence.run("b"));
   db.exec("UPDATE iem_parent_fences SET retired_at='t' WHERE token='a'");fence.run("b");
  }
 }finally{await rm(temp,{recursive:true,force:true});}
});
