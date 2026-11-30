import type { AuthorizationResult, Resource } from "./rbac";

/** Row of `auditoria_accesos` (same shape in every service DB; SR-9, RF-18). */
export interface AccessAuditRow {
  userId: number | null;
  userEmail: string | null;
  rol: string | null;
  /** HTTP method of the request. */
  action: string;
  /** Request path without query string (tokens may travel in it). */
  resource: string;
  targetIe: string | null;
  granted: boolean;
  reason: string | null;
}

export interface AccessAuditRequest {
  method?: string;
  originalUrl?: string;
  url?: string;
}

export interface AccessAuditDb {
  query(text: string, values: unknown[]): Promise<unknown>;
}

export const ACCESS_AUDIT_INSERT = `INSERT INTO auditoria_accesos
  (user_id, user_email, rol, action, resource, target_ie, granted, reason)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`;

const AUDIT_TIMEOUT_MS = 2000;

/** Builds the audit row for one authorization decision. */
export function buildAccessAudit(
  result: AuthorizationResult,
  request: AccessAuditRequest,
  resource: Resource,
  ieId?: string | null,
  reason?: string,
): AccessAuditRow {
  const actor = result.status === 401 ? null : result.actor;
  const userId = actor ? Number(actor.id) : null;
  const granted = result.status === 200;
  return {
    userId: userId !== null && Number.isSafeInteger(userId) ? userId : null,
    userEmail: null,
    rol: actor?.role ?? null,
    action: request.method ?? "UNKNOWN",
    resource: (request.originalUrl ?? request.url ?? "unknown").split("?")[0],
    targetIe: ieId ?? null,
    granted,
    reason: reason ?? (granted ? `granted:${resource}` : result.status === 401 ? "invalid or missing token" : `role or scope not allowed for ${resource}`),
  };
}

/**
 * Persists one audit row. It never throws and never delays the response for long:
 * a failed or slow insert is logged as a JSON line instead (SR-9).
 */
export async function recordAccessAudit(db: () => AccessAuditDb, row: AccessAuditRow): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      db().query(ACCESS_AUDIT_INSERT, [row.userId, row.userEmail, row.rol, row.action, row.resource, row.targetIe, row.granted, row.reason]),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("audit insert timed out")), AUDIT_TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    console.error(JSON.stringify({ event: "access_audit_failed", error: error instanceof Error ? error.message : String(error), row }));
  } finally {
    if (timer) clearTimeout(timer);
  }
}
