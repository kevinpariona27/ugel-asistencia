import { Injectable } from "@nestjs/common";
import { getPool } from "./db";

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
}

/**
 * Durable access audit stored in the hub's own database (`auditoria_accesos`).
 * Writing never throws: a failed insert is logged as one JSON line and the request outcome is unchanged.
 */
@Injectable()
export class AuditService {
  async record(row: AccessAuditRow): Promise<void> {
    try {
      await getPool().query(
        `INSERT INTO auditoria_accesos (user_id, user_email, rol, action, resource, target_ie, granted, reason)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [row.user_id, row.user_email, row.rol, row.action, row.resource, row.target_ie, row.granted, row.reason],
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "access_audit_write_failed",
          service: "notification-hub",
          error: error instanceof Error ? error.message : String(error),
          ...row,
        }),
      );
    }
  }
}
