import test from "node:test";
import assert from "node:assert/strict";
import { observeCiTap,buildCiDiagnostics,formatCiDiagnosticsSummary } from "../server/coding-harness/ci-diagnostics.mjs";
const log="TAP version 13\n# Subtest: first\nok 1 - first\n# Subtest: broken\nnot ok 2 - synthetic secret text\n  ---\n  error: 'not ok 9 - not an observation'\n  ...\n1..2\n# tests 2\n# pass 1\n# fail 1\nTAP version 13\nok 1 - other # SKIP unavailable\n1..1\n# tests 1\n# skipped 1\n";
const base={repository:"example/repo",head_sha:"a".repeat(40),observed_head_sha:"a".repeat(40),run_id:"123",scope_key:"scope",stages:{build_test:"failure",python_workers:"success",behavioral:"skipped"},transcript:log};
test("multi-suite TAP observations distinguish failures, skip and diagnostic text",()=>{
 const r=observeCiTap(log);assert.equal(r.sections.length,2);assert.equal(r.observed_rows,3);assert.equal(r.failure_rows,1);
 assert.equal(r.sections[1].rows[0].status,"SKIP");assert.equal(r.sections[0].totals.fail,1);
 assert.doesNotMatch(JSON.stringify(r),/synthetic secret text|not an observation/);
});
test("actual CI outcome remains authoritative; failure severity and origin remain unresolved",()=>{
 const r=buildCiDiagnostics(base),f=r.stages.find(s=>s.id==="build_test");assert.equal(r.mandatory_outcome,"failure");
 assert.equal(f.triage.severity,"UNKNOWN");assert.equal(f.triage.required_obligation_unresolved,true);
 assert.equal(r.acceptance,"NOT_GRANTED");assert.match(formatCiDiagnosticsSummary(r),/TAP section 1, test 2/);
 const green=buildCiDiagnostics({...base,stages:{build_test:"success"},transcript:null});
 assert.equal(green.mandatory_outcome,"success");assert.equal(green.tap.state,"UNAVAILABLE");assert.equal(green.acceptance,"NOT_GRANTED");
});
test("stale checkout, missing evidence, nested tests and malformed counts are not exact coverage",()=>{
 const r=buildCiDiagnostics({...base,observed_head_sha:"b".repeat(40)});assert.equal(r.state,"IDENTITY_UNVERIFIED");assert.equal(r.stages,undefined);
 const nested=observeCiTap("TAP version 13\n    not ok 1 - nested\nnot ok 1 - parent\n# tests 2\n# fail 2\n");
 assert.equal(nested.observed_rows,1);assert.equal(nested.sections[0].totals.fail,2);
 assert.equal(buildCiDiagnostics({...base,transcript:"unstructured"}).coverage,"OBSERVATIONAL_NOT_EXACT_TEST_SET");
 assert.equal(buildCiDiagnostics({...base,stages:{}}).mandatory_outcome,"unknown");
});
