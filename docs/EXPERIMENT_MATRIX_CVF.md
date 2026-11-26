# Experiment matrix and cognitive evidence loop — candidate 0.1

This public component captures the reusable matrix planning and evaluation seam. It is not a copy of a private runtime, nor an installed execution adapter.

## Composition

```text
exact scope + source identity + advisory recall
  -> diverse normalized approaches + matched controls + shared cap
  -> headless matrix (20 distinct effective settings by default)
  -> authorized durable execution + incremental checkpoints
  -> independently verified artifact-bound evidence
  -> per-metric ranking + Pareto retention
  -> positive / negative / unresolved evidence candidates
  -> governed ingestion + scoped retrieval
  -> next bounded matrix
```

| Subsystem | Responsibility |
| --- | --- |
| Knowledge/context and provenance | Exact scope, source identity, prior evidence |
| Cognitive Vector Fabric (CVF) | Advisory contextual ranking and graph/vector recall, including inhibitory evidence |
| Durable workflow and bounded parallel execution | Authorized execution identity, checkpoints, worker isolation and recovery |
| Verifier-owned acceptance | Independently qualify exact artifact obligations; score is not acceptance |
| Failure learning | Retain candidate lessons and assess promotion/transfer |
| Durable knowledge authority | Persist admitted evidence under the declared truth class |

These are integration responsibilities, not a claim that all adapters are installed, fully qualified, or wired to this public component. No cross-domain authority transfer is implied.

## Implementation

`server/experiment-matrix/matrix.mjs` exports `buildMatrixPlan`, `matrixDigest`, and `summarizeMatrix`. It binds scope, input fingerprint, proposal cap, effective settings, seed, control roles, and metric directions. Domain adapters must normalize semantic settings; canonical JSON alone cannot discover equivalent physical configurations. A seed replicate does not count as a new approach. Controls are additional to the default twenty distinct experimental settings.

The summary accepts incremental results, preserves failures, validates run/plan/scope/artifact receipt identity, separates diagnostic metric winners from reported-pass winners, and retains complementary nondominated candidates. It reports consumed budget, not a claim of equal realized cost or speedup. Incomplete matrices or unmatched controls suppress reported-pass recommendations. Gate verdicts are untrusted reported assertions: the declared verifier must authenticate evidence and establish the relevant obligation before ingestion or reward. Every evidence candidate remains CANDIDATE_ONLY with zero reward until external qualification. The module does not run commands, write knowledge, grant acceptance, or train a policy.

## Reusable anti-patterns

- Counting labels or seed repeats as independent approaches.
- Selecting solely by aggregate score and losing a rare useful result.
- Optimizing a proxy before validating the underlying measurement.
- Equating sampled behavior with continuous or physical qualification.
- Treating a claimed receipt, passing test, or rank as authorization.
- Losing failed proposals or checkpoints during interrupted runs.

Retain failure context, applicability conditions, exact evidence references, and independent verification. Negative associations are scoped; they are not universal prohibitions. Cross-domain transfer and policy promotion require separate qualification.

## Local verification

```sh
node --test tests/experiment-matrix.test.mjs
```

Synthetic fixtures only. Use exact-candidate hardware/local verification and the repository's applicable release boundary. Cloud CI is an optional independent witness where authorized, not a substitute for actual runtime evidence. This component does not change CI, governance, verifier policy, or release authorization.
