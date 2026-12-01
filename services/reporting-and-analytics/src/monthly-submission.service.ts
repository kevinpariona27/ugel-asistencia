import { BadRequestException, Injectable, ForbiddenException, ConflictException, NotFoundException } from "@nestjs/common";
import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { getPool } from "./db";

export interface MonthlyDraft {
  institution: string;
  period: string;
  version: string;
}

export interface ActorContext {
  id: string;
  role: string;
  institution: string | null;
}

export interface MonthlySubmissionRecord {
  id: number;
  institution: string;
  period: string;
  version: string;
  submitted_by: string;
  submitted_at: Date;
  receipt: string;
  estado: "REMITIDO" | "OBSERVADO";
  numero_version: number;
  observacion: string | null;
}

export interface MonthlySubmissionHistoryRecord {
  id: number;
  submission_id: number;
  action: "SUBMITTED" | "REPLAYED" | "OBSERVED" | "RESUBMITTED";
  actor_id: string;
  actor_role: string;
  motivo: string | null;
  numero_version: number | null;
  recorded_at: Date;
}

export interface MonthlySubmissionVersionRecord {
  numero_version: number;
  version: string;
  receipt: string;
  submitted_by: string;
  submitted_at: Date;
}

export interface SubmissionResponse {
  status: "created" | "replayed" | "resubmitted";
  receipt: string;
  submission: MonthlySubmissionRecord;
}

const SUBMISSION_COLUMNS =
  "id, institution, period, version, submitted_by, submitted_at, receipt, estado, numero_version, observacion";
const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
const UGEL_ROLES = new Set(["ESPECIALISTA_UGEL", "ADMINISTRADOR"]);

function newReceipt(institution: string, period: string, version: string, at: Date): string {
  const hash = createHash("sha256")
    .update(`${institution}:${period}:${version}:${at.toISOString()}`)
    .digest("hex").slice(0, 12).toUpperCase();
  return `REC-${institution}-${period}-${hash}`;
}

@Injectable()
export class MonthlySubmissionService {
  constructor(private readonly pool: Pool = getPool()) {}

  async submitMonthlyClose(
    actor: ActorContext,
    draft: MonthlyDraft,
  ): Promise<SubmissionResponse> {
    if (
      actor.role !== "DIRECTOR_IE" ||
      !actor.institution ||
      actor.institution !== draft.institution
    ) {
      throw new ForbiddenException(
        "Solo el director de la propia institución puede remitir su cierre mensual (S1)",
      );
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const findExisting = async () => {
        const { rows } = await client.query<MonthlySubmissionRecord>(
          `SELECT ${SUBMISSION_COLUMNS}
           FROM remisiones_mensuales WHERE institution = $1 AND period = $2 FOR UPDATE`,
          [draft.institution, draft.period],
        );
        return rows[0];
      };

      const replay = async (record: MonthlySubmissionRecord): Promise<SubmissionResponse> => {
        if (record.version !== draft.version || record.estado === "OBSERVADO") {
          throw new ConflictException("El cierre mensual ya fue remitido con otra versión.");
        }
        await client.query(
          `INSERT INTO remisiones_historial (submission_id, action, actor_id, actor_role, numero_version, recorded_at)
           VALUES ($1, 'REPLAYED', $2, $3, $4, clock_timestamp())`,
          [record.id, actor.id, actor.role, record.numero_version],
        );
        await client.query("COMMIT");
        return { status: "replayed", receipt: record.receipt, submission: record };
      };

      const requireVerifiableVersion = async () => {
        const version = await client.query(
          `SELECT id FROM reportes_generados
           WHERE ie_id = $1 AND periodo = $2 AND checksum_sha256 = $3 AND tipo = 'FORMATO_01' AND formato = 'CSV' AND contenido IS NOT NULL
           ORDER BY id DESC LIMIT 1 FOR SHARE`,
          [draft.institution, draft.period, draft.version],
        );
        if (!version.rows.length) {
          throw new ConflictException("No existe un reporte verificable para esta institución y periodo.");
        }
      };

      const recordVersion = (submission: MonthlySubmissionRecord) =>
        client.query(
          `INSERT INTO remisiones_versiones (submission_id, numero_version, version, receipt, submitted_by, submitted_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [submission.id, submission.numero_version, submission.version, submission.receipt,
            submission.submitted_by, submission.submitted_at],
        );

      const existing = await findExisting();
      if (existing?.estado === "OBSERVADO") {
        // specs/004 SR-4: an observed close accepts only a different, verifiable version.
        if (existing.version === draft.version) {
          throw new ConflictException("La versión observada no puede remitirse otra vez; genere una versión corregida.");
        }
        await requireVerifiableVersion();
        const submittedAt = new Date();
        const numero = existing.numero_version + 1;
        const updated = await client.query<MonthlySubmissionRecord>(
          `UPDATE remisiones_mensuales
           SET version = $1, receipt = $2, submitted_by = $3, submitted_at = $4,
               numero_version = $5, estado = 'REMITIDO', observacion = NULL
           WHERE id = $6 AND estado = 'OBSERVADO'
           RETURNING ${SUBMISSION_COLUMNS}`,
          [draft.version, newReceipt(draft.institution, draft.period, draft.version, submittedAt),
            actor.id, submittedAt, numero, existing.id],
        );
        const resubmitted = updated.rows[0];
        if (!resubmitted) throw new ConflictException("El cierre cambió de estado durante la remisión.");
        await recordVersion(resubmitted);
        await client.query(
          `INSERT INTO remisiones_historial (submission_id, action, actor_id, actor_role, numero_version, recorded_at)
           VALUES ($1, 'RESUBMITTED', $2, $3, $4, clock_timestamp())`,
          [existing.id, actor.id, actor.role, numero],
        );
        await client.query("COMMIT");
        return { status: "resubmitted", receipt: resubmitted.receipt, submission: resubmitted };
      }
      if (existing) return await replay(existing);

      await requireVerifiableVersion();

      const submittedAt = new Date();
      const receipt = newReceipt(draft.institution, draft.period, draft.version, submittedAt);

      const inserted = await client.query<MonthlySubmissionRecord>(
        `INSERT INTO remisiones_mensuales (institution, period, version, submitted_by, submitted_at, receipt)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (institution, period) DO NOTHING
         RETURNING ${SUBMISSION_COLUMNS}`,
        [draft.institution, draft.period, draft.version, actor.id, submittedAt, receipt],
      );
      const created = inserted.rows[0];
      if (!created) {
        const winner = await findExisting();
        if (!winner) throw new ConflictException("No se pudo recuperar la remisión concurrente.");
        return await replay(winner);
      }

      await recordVersion(created);
      await client.query(
        `INSERT INTO remisiones_historial (submission_id, action, actor_id, actor_role, numero_version, recorded_at)
         VALUES ($1, 'SUBMITTED', $2, $3, 1, clock_timestamp())`,
        [created.id, actor.id, actor.role],
      );

      await client.query("COMMIT");
      return {
        status: "created",
        receipt: created.receipt,
        submission: created,
      };
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Ignorar error de rollback si el cliente ya cerró
      }
      throw err;
    } finally {
      client.release();
    }
  }

  /** specs/004 SR-3: UGEL staff return a submitted close to its director with a mandatory reason. */
  async observeSubmission(
    actor: ActorContext,
    institution: string,
    period: string,
    motivo: unknown,
    expectedVersion: unknown,
  ): Promise<{ submission: MonthlySubmissionRecord }> {
    if (!UGEL_ROLES.has(actor.role)) {
      throw new ForbiddenException("Solo Personal de la UGEL puede observar una remisión.");
    }
    const reason = typeof motivo === "string" ? motivo.trim() : "";
    if (reason.length < 3 || reason.length > 500) {
      throw new BadRequestException("El motivo de la observación debe tener entre 3 y 500 caracteres.");
    }
    if (!PERIOD.test(period)) throw new BadRequestException("Periodo inválido; use AAAA-MM.");
    // The reviewer names the version they reviewed, so a stale screen cannot observe a newer, unreviewed one.
    if (!Number.isInteger(expectedVersion) || (expectedVersion as number) < 1) {
      throw new BadRequestException("Indique el número de versión revisada (numero_version).");
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query<MonthlySubmissionRecord>(
        `SELECT ${SUBMISSION_COLUMNS}
         FROM remisiones_mensuales WHERE institution = $1 AND period = $2 FOR UPDATE`,
        [institution, period],
      );
      const current = rows[0];
      if (!current) throw new NotFoundException("No existe una remisión para esta institución y periodo.");
      if (current.estado !== "REMITIDO") {
        throw new ConflictException("La remisión ya está observada; espere la nueva versión del director.");
      }
      if (current.numero_version !== expectedVersion) {
        throw new ConflictException("La remisión cambió de versión; actualice el seguimiento antes de observar.");
      }
      const updated = await client.query<MonthlySubmissionRecord>(
        `UPDATE remisiones_mensuales SET estado = 'OBSERVADO', observacion = $1
         WHERE id = $2 AND estado = 'REMITIDO'
         RETURNING ${SUBMISSION_COLUMNS}`,
        [reason, current.id],
      );
      await client.query(
        `INSERT INTO remisiones_historial (submission_id, action, actor_id, actor_role, motivo, numero_version, recorded_at)
         VALUES ($1, 'OBSERVED', $2, $3, $4, $5, clock_timestamp())`,
        [current.id, actor.id, actor.role, reason, current.numero_version],
      );
      await client.query("COMMIT");
      return { submission: updated.rows[0] ?? { ...current, estado: "OBSERVADO", observacion: reason } };
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // The client may already be closed.
      }
      throw err;
    } finally {
      client.release();
    }
  }

  /** specs/004 SR-2: every IE known for the period with its close state, for UGEL staff. */
  async trackSubmissions(actor: ActorContext, period: string) {
    if (!UGEL_ROLES.has(actor.role)) {
      throw new ForbiddenException("Solo Personal de la UGEL puede ver el seguimiento de remisiones.");
    }
    if (!PERIOD.test(period ?? "")) throw new BadRequestException("Periodo inválido; use AAAA-MM.");
    const { rows } = await this.pool.query(
      `WITH ies AS (
         SELECT DISTINCT ie_id AS institution FROM proy_consolidado WHERE to_char(fecha, 'YYYY-MM') = $1
         UNION
         SELECT institution FROM remisiones_mensuales WHERE period = $1
       )
       SELECT i.institution, COALESCE(m.estado, 'NO_REMITIDO') AS estado, m.numero_version,
              m.version, m.receipt, m.observacion,
              (SELECT max(h.recorded_at) FROM remisiones_historial h WHERE h.submission_id = m.id) AS last_action_at
       FROM ies i
       LEFT JOIN remisiones_mensuales m ON m.institution = i.institution AND m.period = $1
       ORDER BY i.institution`,
      [period],
    );
    return { period, institutions: rows };
  }

  async getAvailableVersion(actor: ActorContext, institution: string, period: string) {
    if (actor.role !== "DIRECTOR_IE" || actor.institution !== institution) {
      throw new ForbiddenException("La versión solo se muestra al director de la institución.");
    }
    const { rows } = await this.pool.query<{ version: string; generatedAt: Date }>(
      `SELECT checksum_sha256 AS version, generado_at AS "generatedAt"
       FROM reportes_generados WHERE ie_id = $1 AND periodo = $2 AND tipo = 'FORMATO_01' AND formato = 'CSV' AND contenido IS NOT NULL
       ORDER BY generado_at DESC, id DESC LIMIT 1`,
      [institution, period],
    );
    return rows[0] ?? null;
  }

  async getVersionPreview(actor: ActorContext, institution: string, period: string, version: string) {
    if (actor.role !== "DIRECTOR_IE" || actor.institution !== institution) {
      throw new ForbiddenException("La vista previa solo está disponible para el director de la institución.");
    }
    const { rows } = await this.pool.query<{ version: string; content: string }>(
      `SELECT checksum_sha256 AS version, contenido AS content
       FROM reportes_generados WHERE ie_id = $1 AND periodo = $2 AND checksum_sha256 = $3
         AND tipo = 'FORMATO_01' AND formato = 'CSV' AND contenido IS NOT NULL
       ORDER BY id DESC LIMIT 1`,
      [institution, period, version],
    );
    if (!rows[0]) throw new NotFoundException("No se encontró el contenido de esta versión.");
    return rows[0];
  }

  async getSubmission(
    actor: ActorContext,
    institution: string,
    period: string,
  ): Promise<{
    submission: MonthlySubmissionRecord;
    history: MonthlySubmissionHistoryRecord[];
    versions: MonthlySubmissionVersionRecord[];
  }> {
    if (actor.role === "DIRECTOR_IE" && actor.institution !== institution) {
      throw new ForbiddenException(
        "Acceso no autorizado: un director no puede consultar remisiones de otra institución (S1)",
      );
    }

    const { rows } = await this.pool.query(
      `SELECT ${SUBMISSION_COLUMNS}
       FROM remisiones_mensuales
       WHERE institution = $1 AND period = $2`,
      [institution, period],
    );

    if (rows.length === 0) {
      throw new NotFoundException(
        `No se encontró remisión para la institución ${institution} en el periodo ${period}`,
      );
    }

    const submission: MonthlySubmissionRecord = rows[0];

    // Writes for the same receipt are serialized. Their IDs retain the event
    // order even when database wall-clock timestamps tie or move backward.
    const historyRes = await this.pool.query(
      `SELECT id, submission_id, action, actor_id, actor_role, motivo, numero_version, recorded_at
       FROM remisiones_historial
       WHERE submission_id = $1
       ORDER BY id ASC`,
      [submission.id],
    );
    const versionsRes = await this.pool.query(
      `SELECT numero_version, version, receipt, submitted_by, submitted_at
       FROM remisiones_versiones
       WHERE submission_id = $1
       ORDER BY numero_version ASC`,
      [submission.id],
    );

    return {
      submission,
      history: historyRes.rows,
      versions: versionsRes.rows,
    };
  }

  async listSubmissions(
    actor: ActorContext,
    period?: string,
  ): Promise<MonthlySubmissionRecord[]> {
    if (actor.role === "DIRECTOR_IE") {
      throw new ForbiddenException(
        "Solo personal de UGEL o especialistas pueden consultar la bandeja general de remisiones (S3)",
      );
    }

    const query = period
      ? `SELECT ${SUBMISSION_COLUMNS}
         FROM remisiones_mensuales
         WHERE period = $1
         ORDER BY submitted_at DESC`
      : `SELECT ${SUBMISSION_COLUMNS}
         FROM remisiones_mensuales
         ORDER BY submitted_at DESC`;
    const params = period ? [period] : [];

    const { rows } = await this.pool.query(query, params);
    return rows;
  }
}
