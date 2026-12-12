# IEM migration candidate

The SQL in this directory is staged for the existing primary D1 execution-history database. It is intentionally outside the active Drizzle migration directory until schema generation, journal/snapshot compatibility, real D1 tests and governed deployment are approved. No request-time schema creation. No second DB binding.

Rollout requirements: quiesce legacy and IEM mutations; backup execution history; qualify exact generated migration and runtime factory binding together; verify all writers use the same fence; independently verify readiness and compatibility; never expose IEM if the fence is unavailable. Until then only opt-in candidate runtime instances are qualified. Preserve existing single-action clients and existing registry authority.

Rollback: disable IEM and quiesce all writers first. Preserve all reservations, locks and receipts; reconcile uncertain work. A destructive drop of candidate tables is only appropriate for an empty disposable test schema. Production rollback must be forward-compatible or use an independently verified backup and separate approval. Do not delete durable receipts or drop live locks as a recovery method.
