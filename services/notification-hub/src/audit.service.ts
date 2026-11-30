import { Injectable } from "@nestjs/common";

/** Same columns as institution-directory's `auditoria_accesos` (SR-9, RF-18). */
export interface AccessAuditRow {
  user_id: number | null;
  user_email: string | null;
  rol: string | null;
  action: string;
  resource: string;
  target_ie: string | null;
  granted: boolean;
  reason: string | null;
  created_at: string;
}

const MAX_ROWS = 1000;

/**
 * Local access audit of the hub. The hub has no database yet, so rows are kept in a bounded
 * in-memory buffer and emitted as one JSON log line each (collected by the platform log pipeline).
 * Writing never throws: a failed audit write is logged and the request outcome is unchanged.
 */
@Injectable()
export class AuditService {
  private readonly buffer: AccessAuditRow[] = [];

  record(row: Omit<AccessAuditRow, "created_at">): void {
    try {
      this.store({ ...row, created_at: new Date().toISOString() });
    } catch (error) {
      console.error("[notification-hub] audit write failed", error);
    }
  }

  rows(): readonly AccessAuditRow[] {
    return this.buffer;
  }

  private store(row: AccessAuditRow): void {
    console.warn(JSON.stringify({ event: "access_audit", service: "notification-hub", ...row }));
    this.buffer.push(row);
    if (this.buffer.length > MAX_ROWS) this.buffer.shift();
  }
}
