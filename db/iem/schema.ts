import { sql } from "drizzle-orm";
import { check, integer, sqliteTable, text, unique, uniqueIndex } from "drizzle-orm/sqlite-core";

export const iemBatchReservations = sqliteTable("iem_batch_reservations", {
 selectionId: text("selection_id").primaryKey().notNull(),
 scopeKey: text("scope_key").notNull(), parentId: text("parent_id").notNull(),
 fingerprint: text("fingerprint").notNull(), state: text("state").notNull(),
 ownerToken: text("owner_token"), childId: text("child_id"), reasonCode: text("reason_code"),
 recoveryRef: text("recovery_ref"), cancelRequested: integer("cancel_requested").notNull().default(0),
 createdAt: text("created_at").notNull(), updatedAt: text("updated_at").notNull(),
}, t=>[
 unique("iem_scope_parent_unique").on(t.scopeKey,t.parentId),
 check("iem_state_check",sql`${t.state} IN ('RESERVED','RUNNING','CANCEL_REQUESTED','CANCELLED','COMPLETED','BLOCKED','RECONCILE_REQUIRED')`),
 check("iem_cancel_check",sql`${t.cancelRequested} IN (0,1)`),
 uniqueIndex("iem_single_active_idx").on(sql`(1)`).where(sql`${t.state} IN ('RUNNING','CANCEL_REQUESTED','RECONCILE_REQUIRED')`),
]);
export const iemParentFences = sqliteTable("iem_parent_fences", {
 scopeKey: text("scope_key").notNull(),parentId: text("parent_id").notNull(),
 token: text("token").primaryKey().notNull(),createdAt: text("created_at").notNull(),
 retiredAt: text("retired_at"),recoveryRef: text("recovery_ref"),
},t=>[uniqueIndex("iem_parent_active_idx").on(t.scopeKey,t.parentId).where(sql`${t.retiredAt} IS NULL`)]);

export const iemBatchManifests = sqliteTable("iem_batch_manifests", {
 batchId: text("batch_id").primaryKey().notNull(), scopeKey:text("scope_key").notNull(),
 digest:text("digest").notNull(),manifestJson:text("manifest_json").notNull(),approvalRef:text("approval_ref").notNull(),
 state:text("state").notNull(),ownerToken:text("owner_token"),
 cancelRequested:integer("cancel_requested").notNull().default(0),createdAt:text("created_at").notNull(),updatedAt:text("updated_at").notNull(),
},t=>[
 check("iem_manifest_state_check",sql`${t.state} IN ('READY','RUNNING','COMPLETED','BLOCKED','CANCEL_REQUESTED','CANCELLED','RECONCILE_REQUIRED')`),
 check("iem_manifest_cancel_check",sql`${t.cancelRequested} IN (0,1)`)
]);
