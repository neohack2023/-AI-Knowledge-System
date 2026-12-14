import { createHash } from "node:crypto";
import { classifyVerificationFinding, hybridDigest } from "./hybrid-verification.mjs";

const STAGES = ["python_workers","mcp_dependencies","mcp_smoke","npm_dependencies","build_test","behavioral"];
const OUTCOMES = ["success","failure","cancelled","skipped"];
const sha = x => typeof x==="string" && /^[a-f0-9]{40}$/.test(x);
const hash = x => createHash("sha256").update(x).digest("hex");
const MAX_BYTES = 16*1024*1024;
const MAX_ROWS = 10000;

// TAP top-level observations only. Nested test results and YAML diagnostic text
// are deliberately not flattened into an invented exact test set.
export function observeCiTap(transcript) {
 if(typeof transcript!=="string")return {state:"UNAVAILABLE",sections:[],observed_rows:0,failure_rows:0};
 if(Buffer.byteLength(transcript)>MAX_BYTES)return {state:"LIMIT_EXCEEDED",sections:[],observed_rows:0,failure_rows:0};
 const sections=[];let current=null,total=0,failures=0,truncated=false;
 const lines=transcript.split(/\r?\n/);
 for(let i=0;i<lines.length;i++){
  const line=lines[i];
  if(/^TAP version 13\s*$/.test(line)){current={index:sections.length+1,rows:[],totals:{},plan:null};sections.push(current);continue}
  if(!current)continue;
  const row=/^(ok|not ok) (\d+)(?: - (.*))?$/.exec(line);
  if(row){
   if(total>=MAX_ROWS){truncated=true;break}
   const label=row[3]??"";
   const directive=/\s+#\s+(SKIP|TODO)\b/i.exec(label)?.[1]?.toUpperCase()??null;
   const status=directive??(row[1]==="ok"?"PASS":"FAIL");
   const ordinal=Number(row[2]);
   if(!Number.isSafeInteger(ordinal)||ordinal<1){truncated=true;break}
   const item={ordinal,status,label_digest:hash(label),line:i+1};
   current.rows.push(item);total++;if(status==="FAIL")failures++;
   continue;
  }
  const plan=/^1\.\.(\d+)\s*$/.exec(line);if(plan){current.plan=Number(plan[1]);continue}
  const count=/^# (tests|pass|fail|cancelled|skipped|todo) (\d+)\s*$/.exec(line);
  if(count)current.totals[count[1]]=Number(count[2]);
 }
 return {state:truncated?"LIMIT_EXCEEDED":sections.length?"OBSERVED":"NO_TAP",transcript_digest:hash(transcript),sections,observed_rows:total,failure_rows:failures};
}

export function buildCiDiagnostics({repository,head_sha,observed_head_sha,run_id,scope_key,stages,transcript}) {
 const body={schema:"CI-Diagnostics/0.1",repository,head_sha,run_id,scope_key,authority:"NONE",acceptance:"NOT_GRANTED"};
 const finish=x=>{const report={...body,...x};return {...report,report_digest:hybridDigest(report)}};
 if(!sha(head_sha)||observed_head_sha!==head_sha||typeof repository!=="string"||
   !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)||
   typeof run_id!=="string"||!/^\d{1,24}$/.test(run_id)||typeof scope_key!=="string"||
   !/^[A-Za-z0-9_.:-]{1,160}$/.test(scope_key))return finish({state:"IDENTITY_UNVERIFIED"});
 const tap=observeCiTap(transcript);
 // A failed test is evidence of a failed obligation, not proof of code-defect
 // severity, root cause, or reproducibility. Unknown findings stay unknown.
 const observations=STAGES.map(id=>{
  const outcome=OUTCOMES.includes(stages?.[id])?stages[id]:"unknown";
  const result=outcome==="success"?"PASS":outcome==="failure"?"FAIL":"BLOCKED";
  const job={repository,head_sha,scope_key,obligation_id:"ci-stage:"+id,
   bundle_digest:hybridDigest({repository,head_sha,run_id,id}),origin:"PUBLIC_PR",platform:"linux",
   capabilities:[],cpu_threads:1,ram_bytes:0,gpu_bytes:0,write_bytes:0,max_seconds:900,
   mandatory:true,requires_independent_cloud:true};
  const triage=classifyVerificationFinding({job,finding:{...job,result,severity:"UNKNOWN",
   priority:"UNKNOWN",origin:result==="BLOCKED"?"MISSING_EVIDENCE":"UNKNOWN",
   confidence:"SUSPECTED",freshness:"CURRENT",stage:"INTEGRATION"}});
  return {id,outcome,result,triage:result==="PASS"?null:triage,
   locator:{run_id,step:id}};
 });
 return finish({state:"OBSERVED",stages:observations,tap,coverage:"OBSERVATIONAL_NOT_EXACT_TEST_SET",
   mandatory_outcome:observations.find(s=>s.id==="build_test").outcome});
}

export function formatCiDiagnosticsSummary(report){
 if(report.state!=="OBSERVED")return "\n### AIOS CI diagnostics\nCurrent-head evidence unavailable. Mandatory gates unchanged.\n";
 const lines=["\n### AIOS CI diagnostics (advisory)","", "Exact head: "+report.head_sha,
 "| Stage | Outcome | Triage |","|---|---|---|"];
 for(const s of report.stages)lines.push("| "+s.id+" | "+s.outcome+" | "+(s.triage?.disposition??"Observed") +" |");
 lines.push("", "TAP: "+report.tap.observed_rows+" top-level observations; "+report.tap.failure_rows+" failed observations ("+report.tap.state+").",
 "These are not exact leaf-test coverage or release acceptance.");
 for(const section of report.tap.sections)for(const r of section.rows.filter(x=>x.status==="FAIL").slice(0,20))
  lines.push("- Build-and-test transcript: TAP section "+section.index+", test "+r.ordinal+", captured line "+r.line+", label fingerprint "+r.label_digest.slice(0,12));
 lines.push("","Existing mandatory gates remain unchanged. Unknown severity requires evidence.","");
 return lines.join("\n");
}
