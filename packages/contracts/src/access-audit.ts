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

/** Granted reads are batched: flushed every ACCESS_AUDIT_BATCH_MS or when ACCESS_AUDIT_BATCH_MAX rows wait. */
export const ACCESS_AUDIT_BATCH_MS = 200;
export const ACCESS_AUDIT_BATCH_MAX = 200;
/** Upper bound of rows waiting in memory; beyond it rows are dropped and logged, never buffered. */
export const ACCESS_AUDIT_QUEUE_MAX = 10_000;

const AUDIT_COLUMNS = 8;
const AUDIT_INSERT_PREFIX = `INSERT INTO auditoria_accesos
  (user_id, user_email, rol, action, resource, target_ie, granted, reason)
  VALUES `;

let pending: Array<{ db: () => AccessAuditDb; row: AccessAuditRow }> = [];
let flushTimer: NodeJS.Timeout | undefined;
/** Rows handed to an insert that has not settled yet; counted against ACCESS_AUDIT_QUEUE_MAX. */
let inFlight = 0;

function auditValues(row: AccessAuditRow): unknown[] {
  return [row.userId, row.userEmail, row.rol, row.action, row.resource, row.targetIe, row.granted, row.reason];
}

function multiRowInsert(rows: number): string {
  const tuples = Array.from({ length: rows }, (_, r) =>
    `(${Array.from({ length: AUDIT_COLUMNS }, (_, c) => `$${r * AUDIT_COLUMNS + c + 1}`).join(", ")})`);
  return AUDIT_INSERT_PREFIX + tuples.join(", ");
}

async function writeBatch(db: () => AccessAuditDb, rows: AccessAuditRow[]): Promise<void> {
  // Rows stay counted until the query itself settles, not just the timeout race: a stalled
  // database keeps them in the pool queue, and the bound must cover that memory too.
  inFlight += rows.length;
  const insert = Promise.resolve().then(() => db().query(multiRowInsert(rows.length), rows.flatMap(auditValues)));
  const release = () => { inFlight -= rows.length; };
  insert.then(release, release);
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      insert,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("audit insert timed out")), AUDIT_TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    console.error(JSON.stringify({ event: "access_audit_failed", error: error instanceof Error ? error.message : String(error), rows }));
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Writes every queued row now, in multi-row inserts of at most ACCESS_AUDIT_BATCH_MAX rows.
 * Never throws; failed batches are logged with their rows.
 */
export async function flushAccessAudits(): Promise<void> {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = undefined;
  const batch = pending;
  pending = [];
  const byDb = new Map<() => AccessAuditDb, AccessAuditRow[]>();
  for (const { db, row } of batch) {
    const rows = byDb.get(db) ?? [];
    rows.push(row);
    byDb.set(db, rows);
  }
  const writes: Promise<void>[] = [];
  for (const [db, rows] of byDb) {
    for (let i = 0; i < rows.length; i += ACCESS_AUDIT_BATCH_MAX) writes.push(writeBatch(db, rows.slice(i, i + ACCESS_AUDIT_BATCH_MAX)));
  }
  await Promise.all(writes);
}

/**
 * Queues one audit row without waiting for the database, so audited reads stay off the
 * response path (QA-04). Rows queued within the last batch interval are lost if the process
 * dies abruptly. Denials keep using recordAccessAudit, which waits for the insert.
 */
export function enqueueAccessAudit(db: () => AccessAuditDb, row: AccessAuditRow): void {
  // A slow database keeps rows in flight; counting them bounds memory while it is down.
  if (pending.length + inFlight >= ACCESS_AUDIT_QUEUE_MAX) {
    console.error(JSON.stringify({ event: "access_audit_dropped", reason: "audit queue full", row }));
    return;
  }
  pending.push({ db, row });
  if (pending.length >= ACCESS_AUDIT_BATCH_MAX) {
    void flushAccessAudits();
  } else if (!flushTimer) {
    flushTimer = setTimeout(() => void flushAccessAudits(), ACCESS_AUDIT_BATCH_MS);
    flushTimer.unref?.();
  }
}
