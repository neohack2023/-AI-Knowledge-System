CREATE TABLE iem_batch_reservations (selection_id TEXT PRIMARY KEY NOT NULL, scope_key TEXT NOT NULL, parent_id TEXT NOT NULL, fingerprint TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('RESERVED','RUNNING','CANCEL_REQUESTED','CANCELLED','COMPLETED','BLOCKED','RECONCILE_REQUIRED')), owner_token TEXT, child_id TEXT, reason_code TEXT, recovery_ref TEXT, cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK(cancel_requested IN (0,1)), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(scope_key,parent_id));
--> statement-breakpoint
CREATE TABLE iem_parent_fences (scope_key TEXT NOT NULL, parent_id TEXT NOT NULL, token TEXT PRIMARY KEY NOT NULL, created_at TEXT NOT NULL, retired_at TEXT, recovery_ref TEXT);
--> statement-breakpoint
CREATE UNIQUE INDEX iem_parent_active_idx ON iem_parent_fences(scope_key,parent_id) WHERE retired_at IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX iem_single_active_idx ON iem_batch_reservations((1)) WHERE state IN ('RUNNING','CANCEL_REQUESTED','RECONCILE_REQUIRED');
