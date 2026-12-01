import { Injectable, ForbiddenException, ConflictException, NotFoundException } from "@nestjs/common";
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
}

export interface MonthlySubmissionHistoryRecord {
  id: number;
  submission_id: number;
  action: "SUBMITTED" | "REPLAYED";
  actor_id: string;
  actor_role: string;
  recorded_at: Date;
}

export interface SubmissionResponse {
  status: "created" | "replayed";
  receipt: string;
  submission: MonthlySubmissionRecord;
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
          `SELECT id, institution, period, version, submitted_by, submitted_at, receipt
           FROM remisiones_mensuales WHERE institution = $1 AND period = $2 FOR UPDATE`,
          [draft.institution, draft.period],
        );
        return rows[0];
      };

      const replay = async (record: MonthlySubmissionRecord): Promise<SubmissionResponse> => {
        if (record.version !== draft.version) {
          throw new ConflictException("El cierre mensual ya fue remitido con otra versión.");
        }
        await client.query(
          `INSERT INTO remisiones_historial (submission_id, action, actor_id, actor_role, recorded_at)
           VALUES ($1, 'REPLAYED', $2, $3, clock_timestamp())`,
          [record.id, actor.id, actor.role],
        );
        await client.query("COMMIT");
        return { status: "replayed", receipt: record.receipt, submission: record };
      };

      const existing = await findExisting();
      if (existing) return await replay(existing);

      const version = await client.query(
        `SELECT id FROM reportes_generados
         WHERE ie_id = $1 AND periodo = $2 AND checksum_sha256 = $3 AND tipo = 'FORMATO_01' AND formato = 'CSV' AND contenido IS NOT NULL
         ORDER BY id DESC LIMIT 1 FOR SHARE`,
        [draft.institution, draft.period, draft.version],
      );
      if (!version.rows.length) {
        throw new ConflictException("No existe un reporte verificable para esta institución y periodo.");
      }

      const submittedAt = new Date();
      const hash = createHash("sha256")
        .update(`${draft.institution}:${draft.period}:${draft.version}:${submittedAt.toISOString()}`)
        .digest("hex").slice(0, 12).toUpperCase();
      const receipt = `REC-${draft.institution}-${draft.period}-${hash}`;

      const inserted = await client.query<MonthlySubmissionRecord>(
        `INSERT INTO remisiones_mensuales (institution, period, version, submitted_by, submitted_at, receipt)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (institution, period) DO NOTHING
         RETURNING id, institution, period, version, submitted_by, submitted_at, receipt`,
        [draft.institution, draft.period, draft.version, actor.id, submittedAt, receipt],
      );
      const created = inserted.rows[0];
      if (!created) {
        const winner = await findExisting();
        if (!winner) throw new ConflictException("No se pudo recuperar la remisión concurrente.");
        return await replay(winner);
      }

      await client.query(
        `INSERT INTO remisiones_historial (submission_id, action, actor_id, actor_role, recorded_at)
         VALUES ($1, 'SUBMITTED', $2, $3, clock_timestamp())`,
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
  ): Promise<{ submission: MonthlySubmissionRecord; history: MonthlySubmissionHistoryRecord[] }> {
    if (actor.role === "DIRECTOR_IE" && actor.institution !== institution) {
      throw new ForbiddenException(
        "Acceso no autorizado: un director no puede consultar remisiones de otra institución (S1)",
      );
    }

    const { rows } = await this.pool.query(
      `SELECT id, institution, period, version, submitted_by, submitted_at, receipt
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
      `SELECT id, submission_id, action, actor_id, actor_role, recorded_at
       FROM remisiones_historial
       WHERE submission_id = $1
       ORDER BY id ASC`,
      [submission.id],
    );

    return {
      submission,
      history: historyRes.rows,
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
      ? `SELECT id, institution, period, version, submitted_by, submitted_at, receipt
         FROM remisiones_mensuales
         WHERE period = $1
         ORDER BY submitted_at DESC`
      : `SELECT id, institution, period, version, submitted_by, submitted_at, receipt
         FROM remisiones_mensuales
         ORDER BY submitted_at DESC`;
    const params = period ? [period] : [];

    const { rows } = await this.pool.query(query, params);
    return rows;
  }
}
