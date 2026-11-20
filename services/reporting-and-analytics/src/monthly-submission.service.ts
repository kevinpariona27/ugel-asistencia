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

      const existingRes = await client.query(
        `SELECT id, institution, period, version, submitted_by, submitted_at, receipt
         FROM remisiones_mensuales
         WHERE institution = $1 AND period = $2
         FOR UPDATE`,
        [draft.institution, draft.period],
      );

      if (existingRes.rows.length > 0) {
        const existing: MonthlySubmissionRecord = existingRes.rows[0];
        if (existing.version !== draft.version) {
          await client.query("ROLLBACK");
          throw new ConflictException(
            "Conflicto de versión: el cierre mensual ya fue remitido con otra versión y no puede reemplazarse (S2, S11)",
          );
        }

        // Replay: idempotencia observada con registro en historial
        await client.query(
          `INSERT INTO remisiones_historial (submission_id, action, actor_id, actor_role)
           VALUES ($1, 'REPLAYED', $2, $3)`,
          [existing.id, actor.id, actor.role],
        );

        await client.query("COMMIT");
        return {
          status: "replayed",
          receipt: existing.receipt,
          submission: existing,
        };
      }

      const submittedAt = new Date();
      const hash = createHash("sha256")
        .update(`${draft.institution}:${draft.period}:${draft.version}:${submittedAt.toISOString()}`)
        .digest("hex")
        .slice(0, 12)
        .toUpperCase();
      const receipt = `REC-${draft.institution}-${draft.period}-${hash}`;

      let insertRes;
      try {
        insertRes = await client.query(
          `INSERT INTO remisiones_mensuales (institution, period, version, submitted_by, submitted_at, receipt)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id, institution, period, version, submitted_by, submitted_at, receipt`,
          [draft.institution, draft.period, draft.version, actor.id, submittedAt, receipt],
        );
      } catch (insertErr: any) {
        if (insertErr?.code === "23505") {
          // Colisión concurrente resuelta limpiamente: reintentar lectura del registro ya confirmado
          await client.query("ROLLBACK");
          client.release();
          return this.submitMonthlyClose(actor, draft);
        }
        throw insertErr;
      }

      const created: MonthlySubmissionRecord = insertRes.rows[0];

      await client.query(
        `INSERT INTO remisiones_historial (submission_id, action, actor_id, actor_role)
         VALUES ($1, 'SUBMITTED', $2, $3)`,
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

    const historyRes = await this.pool.query(
      `SELECT id, submission_id, action, actor_id, actor_role, recorded_at
       FROM remisiones_historial
       WHERE submission_id = $1
       ORDER BY recorded_at ASC`,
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
