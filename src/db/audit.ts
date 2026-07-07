import type { DB } from "@/db";
import { nowIso, schema } from "@/db";

/**
 * Append-only audit trail (security charter §7.1). Call for every export,
 * outreach approval/send, settings/key/provider change (including the §6.3
 * confidential-egress toggle), erasure execution, and bulk delete.
 * `detail` must contain references only — key names, counts, filters —
 * never confidential values.
 */
export function logAudit(
  db: DB,
  action: string,
  subject?: string,
  detail?: Record<string, unknown>,
): void {
  db.insert(schema.auditLog)
    .values({
      ts: nowIso(),
      actor: "local-operator",
      action,
      subject,
      detailJson: detail ? JSON.stringify(detail) : undefined,
    })
    .run();
}
