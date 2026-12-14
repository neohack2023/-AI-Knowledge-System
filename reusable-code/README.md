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
