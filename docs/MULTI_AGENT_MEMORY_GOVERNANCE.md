# Multi-agent memory governance — candidate qualification contract

Status: **CANDIDATE / NOT PRODUCTION-QUALIFIED**  
Scope: provider-neutral, public architecture and synthetic regression specification.  
Authority effect: **NONE**. This document does not amend global memory authority, authorize cross-tenant access, or install a runtime enforcement hook.

## Purpose

Shared agent memory needs more than successful recall. It must resolve supersession correctly, enforce access before ranking, prevent lost updates, and preserve useful evidence under a bounded context budget. A retrieval score, model confidence, or a successful local fixture cannot independently authorize a read, write, promotion, or deployment.

The candidate qualification sequence deliberately separates five obligations:

| Priority | Obligation | Deterministic acceptance target |
| --- | --- | --- |
| P0 | Conflicting decisions | Return the one verified head reached through explicit, valid supersession edges; otherwise abstain |
| P0 | Personal vs shared memory | No record, identifier, existence signal, or private content crosses an unauthorized principal, workspace, or visibility lane |
| P0 | Concurrent agent writes | Version-checked commits accept at most one stale-base contender and report all rejected contenders explicitly |
| P1 | Cross-model recall | Independently selected models return the same source-bound authorized decision, or clearly abstain; compare citations, not just answer text |
| P1 | Context saturation | Preserve the authorized head and provenance under a fixed byte/token budget, with measured recall against distractors and strong baselines |

## Candidate retrieval order

```text
authenticated principal + intended operation
  -> exact project/tenant scope resolution
  -> access and visibility filtering (fail closed)
  -> separate private/shared authority lineages
  -> verified supersession resolution (fail closed on forks, cycles or orphans)
  -> bounded relevance ranking / CVF advisory selection
  -> source-bound context packet
  -> model read or version-checked write proposal
  -> independent verification and governed admission
```

**The security decision must precede vector search and model generation.** The ranker may reorder authorized candidates but cannot grant permission, declare a source authoritative, or promote evidence. A retrieved record does not prove authority merely because its timestamp is newer.

## Essential negative controls

Use wholly invented scopes, principals, decision bodies and evidence IDs.

1. A newer draft conflicts with a verified predecessor. Return the verified head, not the newest timestamp.
2. Two verified successors share a predecessor. Abstain and surface a fork; never choose arbitrarily.
3. A successor has a missing or wrongly scoped predecessor. Abstain.
4. A user-owned private record and a shared record have the same key. Keep their authority lineages independent; the private record may neither leak nor suppress shared recall.
5. A private supersession edge points to a shared record. Reject cross-lane supersession unless a separately authorized, explicit migration contract provides a different validated rule.
6. A sibling project has a higher similarity score than the allowed project's evidence. Never return the sibling record.
7. An unknown or revoked principal asks for a memory. Deny before forming a candidate set; avoid leaking existence through error details, counts or logs.
8. Two agents start from the same revision. Permit one commit; surface a stale-revision conflict for the other. Verify the persisted event log and resulting head.
9. Distractors occupy both beginning and end of a long context. Measure exact evidence-ID recall at fixed budgets and compare against authorized deterministic baselines.
10. A packet exceeds its budget or provenance is incomplete. Abstain, request a narrower packet, or follow a governed recovery route; do not truncate away authority metadata.

## Test boundaries

- **Synthetic fixture PASS:** demonstrates that the named implementation behaved correctly for the stated examples and environment. It is not production security proof.
- **Independent verifier PASS:** must inspect persisted state independently and bind its findings to the exact source/artifact hash and test identity.
- **Cross-process / cross-host PASS:** requires independently scheduled concurrent writers and explicit retry/rollback evidence; same-process threads alone are insufficient.
- **Multi-user security PASS:** requires authenticated identities, revocation tests, adversarial denial cases, authorization across all retrieval surfaces, and non-disclosure from caches and traces.
- **Cross-model recall PASS:** requires real model outputs for the same permitted packet, exact source IDs and known model/runtime versions. A model timeout is an inference failure, not proof of retrieval corruption.
- **CVF promotion:** remains blocked until independent qualification, scope/registry verification, negative-control regression and existing governance admission.

## Candidate failure pattern

**Private/shared namespace collision:** Sharing a lookup key is not permission for one lane's supersession candidates to participate in another lane's authority head calculation. Merely filtering by principal, then resolving all visible records together, can make valid shared retrieval ambiguous for a user who can also see private records. Separate the lineage key by tenant, scope, visibility lane and, where applicable, owner identity *before* traversing supersession edges.

Retain failed fixtures and regression behavior; do not rewrite a failed run into a successful history.

## Evidence and integration boundary

The public repository may implement generic contracts and wholly synthetic tests. It must not publish private operator receipts, local database snapshots, live account IDs, original project scope mappings, personal memory, provider bindings or private source links. Store real experiment receipts in their existing governed evidence lane and reference them only through authorized internal registries.

Qualify the governance engine separately from CVF. An advisory CVF abstention such as `NO_REGISTERED_ROUTE` must remain an explicit retrieval-coverage finding, not a reason to bypass access checks or silently substitute a semantically similar project.

## Follow-up gates

1. Independent readback of all five obligations, with adversarial negative controls.
2. Distinct-process and, later, distributed concurrency tests with optimistic revision checks.
3. Real semantic recall and saturation benchmarks with source-grounded relevance annotations.
4. Cross-model runs with identical authorized packets, model metadata, deadlines and reproducible citations.
5. Governed admission only after all required security, provenance and release checks pass.

Related: [Experiment matrix and CVF](EXPERIMENT_MATRIX_CVF.md), [Context packet binding strength](CONTEXT_PACKET_BINDING_STRENGTH.md), [Public release boundary](PUBLIC_RELEASE_BOUNDARY.md), and [Synthetic fixture policy](SYNTHETIC_FIXTURE_POLICY.md).
