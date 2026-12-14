# AIOS Reusable Code Store

Git-backed executable store for CODE-REUSE-05. Repository presence does not imply REUSABLE or canon status.

Admission requires an evidence-bound CODE-REUSE-04 ValidationReceipt for the exact candidate digest and source revision.

Layout:
- `units/<chunk-id>/` admitted VERIFIED units
- `anti-patterns/<chunk-id>/` negative implementation knowledge
- `registry/manifest.schema.json` unit schema
- `tools/admission_verifier.py` fail-closed admission gate
- `tools/repository_intake.py` read-only pinned-revision CODE-REUSE-02 repository intake adapter
- `fixtures/` boundary proof inputs and results

## Atomic range candidate

The existing `tools/atomic_range_adapter.py` now pairs transactional `atomize` with staged `materialize` over the same blob/unit/recipe schema. Caller-owned scope, transaction, provenance, independent SHA-256 and storage budget are required. Candidate range storage is not executable-code admission. The caller exclusively controls the destination directory. Low-level `stream_recipe` callbacks must stage privately until final digest verification. No overwrite, retirement, GC, network access or automatic execution. Arbitrary range dependencies fail closed. Blob storage is shared within the caller-owned database; this is not a multi-tenant access-control boundary.

Run `python3 -B reusable-code/tools/test_atomic_range_adapter.py`; the Node wrapper is part of the existing test suite. No hosted-route or native asset qualification is implied.

### Portable range policy and compatibility

- Logical names are scoped. New recipe IDs use `scoped:v1:` plus SHA-256 of canonical JSON [scope, key]. That prefix is reserved for physical IDs. Existing exact same-scope legacy IDs remain readable and reusable without migration; simultaneous legacy and scoped bindings fail closed. Existing same-digest recipes are verified rather than rewritten, even if their historical chunking differs. The caller must supply the canonical scope; this is not an authorization system.
- Blocking binary streams are filled to fixed logical boundaries (default 64 KiB; permitted 4 KiB–4 MiB, except final tail). Empty bytes indicate EOF. Short reads are coalesced, invalid/nonblocking reads hold, and read-call count is bounded; callers must configure source timeouts for blocking I/O.
- Independently configurable per-call `max_bytes`, `max_refs`, `max_manifest_bytes`, and ingestion `max_read_calls` budgets have portable defaults and implementation ceilings. Defaults: ingestion 64 MiB, retrieval 8 GiB, 65,536 references, 8 MiB manifest, 1,048,576 reads. Ceilings: 64 GiB output/input, 1,048,576 references, 64 MiB manifest, 16,777,216 reads. These are admission limits, not an estimate of process memory or disk availability. Unique components cannot exceed reference count. Retrieval checks stored manifest byte length before JSON decoding, validates shape and bounds reconstructed output, including zero ranges. Lower limits may reject valid large legacy recipes; callers may explicitly raise within ceilings. No automatic migration, deletion, or compression is introduced.
- Set `AIOS_PYTHON` to a Python executable for the Node test wrapper if needed; otherwise Windows uses python and other platforms use python3. Run the Python suite directly with a compatible interpreter. No private host paths or dependencies are required. The entire repository's Windows build is a separate qualification.
