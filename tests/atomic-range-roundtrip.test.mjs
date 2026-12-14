import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import test from "node:test";
test("atomic range producer and verified retrieval roundtrip", () => {
  const run = spawnSync(process.env.AIOS_PYTHON || (process.platform === "win32" ? "python" : "python3"), ["-B", fileURLToPath(new URL("../reusable-code/tools/test_atomic_range_adapter.py", import.meta.url))], {encoding:"utf8"});
  assert.equal(run.status,0,run.error?.message || run.stdout + run.stderr);
});
