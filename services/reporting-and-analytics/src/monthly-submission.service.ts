import { BadRequestException, Injectable, ForbiddenException, ConflictException, NotFoundException } from "@nestjs/common";
import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { getPool } from "./db";
import { classifyDeadline, remissionDeadline } from "./business-days";

export interface MonthlyDraft {
  institution: string;
  period: string;
  version: string;
  /** specs/005 SR-3: the director must accept the sworn statement on every submission. */
  declaracionJurada?: unknown;
}

/**
 * specs/005 SR-3 provisional text: UGEL Huamanga asks for an "Anexo 01: Declaración Jurada" whose
 * wording is not public. Replace it with the official text once obtained.
 */
export const DECLARACION_JURADA =
  "Declaro bajo juramento que la información de asistencia remitida es veraz y corresponde a los registros de la institución educativa.";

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
  action: "SUBMITTED" | "REPLAYED" | "OBSERVED" | "RESUBMITTED" | "VISADO";
  actor_id: string;
  actor_role: string;
  motivo: string | null;
  numero_version: number | null;
  declaracion?: string | null;
  recorded_at: Date;
}

export interface MonthlySubmissionVersionRecord {
  numero_version: number;
  version: string;
  receipt: string;
  submitted_by: string;
  submitted_at: Date;
  visado_por?: string | null;
  visado_at?: Date | null;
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
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const INSTITUTION = /^[A-Za-z0-9-]{1,32}$/;

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_DATE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function requireAdmin(actor: ActorContext, action: string): void {
  if (actor.role !== "ADMINISTRADOR") throw new ForbiddenException(`Solo el Administrador puede ${action}.`);
}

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
    if (draft.declaracionJurada !== true) {
      throw new BadRequestException("Debe aceptar la declaración jurada para remitir el cierre (declaracionJurada: true).");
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
          `INSERT INTO remisiones_historial (submission_id, action, actor_id, actor_role, numero_version, declaracion, recorded_at)
           VALUES ($1, 'REPLAYED', $2, $3, $4, $5, clock_timestamp())`,
          [record.id, actor.id, actor.role, record.numero_version, DECLARACION_JURADA],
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
          `INSERT INTO remisiones_historial (submission_id, action, actor_id, actor_role, numero_version, declaracion, recorded_at)
           VALUES ($1, 'RESUBMITTED', $2, $3, $4, $5, clock_timestamp())`,
          [existing.id, actor.id, actor.role, numero, DECLARACION_JURADA],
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
        `INSERT INTO remisiones_historial (submission_id, action, actor_id, actor_role, numero_version, declaracion, recorded_at)
         VALUES ($1, 'SUBMITTED', $2, $3, 1, $4, clock_timestamp())`,
        [created.id, actor.id, actor.role, DECLARACION_JURADA],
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
  async trackSubmissions(actor: ActorContext, period: string, now: Date = new Date()) {
    if (!UGEL_ROLES.has(actor.role)) {
      throw new ForbiddenException("Solo Personal de la UGEL puede ver el seguimiento de remisiones.");
    }
    if (!PERIOD.test(period ?? "")) throw new BadRequestException("Periodo inválido; use AAAA-MM.");
    const { rows } = await this.pool.query(
      `WITH ies AS (
         SELECT DISTINCT ie_id AS institution FROM proy_consolidado WHERE to_char(fecha, 'YYYY-MM') = $1
         UNION
         SELECT institution FROM remisiones_mensuales WHERE period = $1
         UNION
         SELECT institution FROM remision_config_ie
       )
       SELECT i.institution, COALESCE(m.estado, 'NO_REMITIDO') AS estado, m.numero_version,
              m.version, m.receipt, m.observacion,
              (SELECT max(h.recorded_at) FROM remisiones_historial h WHERE h.submission_id = m.id) AS last_action_at,
              (SELECT v.submitted_at FROM remisiones_versiones v WHERE v.submission_id = m.id AND v.numero_version = 1) AS first_submitted_at,
              cur.visado_at, cur.visado_por,
              COALESCE(c.unidocente, false) AS unidocente
       FROM ies i
       LEFT JOIN remisiones_mensuales m ON m.institution = i.institution AND m.period = $1
       LEFT JOIN remisiones_versiones cur ON cur.submission_id = m.id AND cur.numero_version = m.numero_version
       LEFT JOIN remision_config_ie c ON c.institution = i.institution
       ORDER BY i.institution`,
      [period],
    );
    const deadline = remissionDeadline(period, await this.nonWorkingDates());
    return {
      period,
      deadline: deadline.date,
      institutions: rows.map((row: any) => ({
        ...row,
        plazo: classifyDeadline(deadline, row.first_submitted_at ? new Date(row.first_submitted_at) : null, now),
        pendienteVisado: Boolean(row.unidocente && row.estado === "REMITIDO" && !row.visado_at),
      })),
    };
  }

  /** Deadline and single-teacher flag for a director whose close has not been submitted yet (specs/005 SR-2). */
  async getClosingRules(actor: ActorContext, institution: string, period: string) {
    if (actor.role === "DIRECTOR_IE" && actor.institution !== institution) {
      throw new ForbiddenException("Un director solo consulta las reglas de su institución.");
    }
    if (!PERIOD.test(period)) throw new BadRequestException("Periodo inválido; use AAAA-MM.");
    const deadline = remissionDeadline(period, await this.nonWorkingDates());
    const { rows } = await this.pool.query(`SELECT unidocente FROM remision_config_ie WHERE institution = $1`, [institution]);
    return {
      deadline: deadline.date,
      plazo: classifyDeadline(deadline, null, new Date()),
      unidocente: Boolean(rows[0]?.unidocente),
      declaracionJurada: DECLARACION_JURADA,
    };
  }

  /** specs/005 SR-5: UGEL staff vise the current submitted version of a single-teacher school. */
  async visarSubmission(actor: ActorContext, institution: string, period: string, expectedVersion: unknown) {
    if (!UGEL_ROLES.has(actor.role)) {
      throw new ForbiddenException("Solo Personal de la UGEL puede visar una remisión.");
    }
    if (!PERIOD.test(period)) throw new BadRequestException("Periodo inválido; use AAAA-MM.");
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
      const config = await client.query<{ unidocente: boolean }>(
        `SELECT unidocente FROM remision_config_ie WHERE institution = $1`,
        [institution],
      );
      if (!config.rows[0]?.unidocente) {
        throw new ConflictException("Solo las II.EE. unidocentes requieren visado.");
      }
      if (current.estado !== "REMITIDO") {
        throw new ConflictException("Solo se visa una remisión en estado Remitido.");
      }
      if (current.numero_version !== expectedVersion) {
        throw new ConflictException("La remisión cambió de versión; actualice el seguimiento antes de visar.");
      }
      const visado = await client.query<MonthlySubmissionVersionRecord>(
        `UPDATE remisiones_versiones SET visado_por = $1, visado_at = clock_timestamp()
         WHERE submission_id = $2 AND numero_version = $3 AND visado_at IS NULL
         RETURNING numero_version, version, receipt, submitted_by, submitted_at, visado_por, visado_at`,
        [actor.id, current.id, current.numero_version],
      );
      if (!visado.rows[0]) throw new ConflictException("Esta versión ya tiene visado.");
      await client.query(
        `INSERT INTO remisiones_historial (submission_id, action, actor_id, actor_role, numero_version, recorded_at)
         VALUES ($1, 'VISADO', $2, $3, $4, clock_timestamp())`,
        [current.id, actor.id, actor.role, current.numero_version],
      );
      await client.query("COMMIT");
      return { visado: visado.rows[0] };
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

  /** specs/005 SR-4: only the administrator marks a single-teacher school. */
  async setInstitutionConfig(actor: ActorContext, institution: string, unidocente: unknown) {
    requireAdmin(actor, "configurar una institución");
    if (!INSTITUTION.test(institution ?? "")) throw new BadRequestException("Código de institución inválido.");
    if (typeof unidocente !== "boolean") throw new BadRequestException("unidocente debe ser true o false.");
    const { rows } = await this.pool.query(
      `INSERT INTO remision_config_ie (institution, unidocente, updated_by, updated_at)
       VALUES ($1, $2, $3, clock_timestamp())
       ON CONFLICT (institution) DO UPDATE SET unidocente = EXCLUDED.unidocente,
         updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at
       RETURNING institution, unidocente, updated_by, updated_at`,
      [institution, unidocente, actor.id],
    );
    return rows[0];
  }

  async listNonWorkingDays(year: unknown) {
    const y = typeof year === "string" && /^\d{4}$/.test(year) ? year : null;
    if (!y) throw new BadRequestException("Indique el año (AAAA).");
    const { rows } = await this.pool.query(
      `SELECT to_char(fecha, 'YYYY-MM-DD') AS fecha, descripcion, fuente FROM calendario_no_laborable
       WHERE fecha >= make_date($1::int, 1, 1) AND fecha < make_date($1::int + 1, 1, 1) ORDER BY fecha`,
      [Number(y)],
    );
    return rows;
  }

  /** specs/005 SR-1: the administrator keeps the non-working calendar. */
  async setNonWorkingDay(actor: ActorContext, fecha: string, descripcion: unknown) {
    requireAdmin(actor, "editar el calendario");
    if (!isCalendarDate(fecha)) throw new BadRequestException("Fecha inválida; use AAAA-MM-DD.");
    const text = typeof descripcion === "string" ? descripcion.trim() : "";
    if (!text || text.length > 120) throw new BadRequestException("La descripción debe tener entre 1 y 120 caracteres.");
    const { rows } = await this.pool.query(
      `INSERT INTO calendario_no_laborable (fecha, descripcion, fuente) VALUES ($1::date, $2, 'ADMINISTRADOR')
       ON CONFLICT (fecha) DO UPDATE SET descripcion = EXCLUDED.descripcion, fuente = EXCLUDED.fuente
       RETURNING to_char(fecha, 'YYYY-MM-DD') AS fecha, descripcion, fuente`,
      [fecha, text],
    );
    return rows[0];
  }

  async deleteNonWorkingDay(actor: ActorContext, fecha: string) {
    requireAdmin(actor, "editar el calendario");
    if (!isCalendarDate(fecha)) throw new BadRequestException("Fecha inválida; use AAAA-MM-DD.");
    const { rows } = await this.pool.query(
      `DELETE FROM calendario_no_laborable WHERE fecha = $1::date RETURNING to_char(fecha, 'YYYY-MM-DD') AS fecha`,
      [fecha],
    );
    if (!rows[0]) throw new NotFoundException("La fecha no está en el calendario.");
    return { deleted: rows[0].fecha };
  }

  private async nonWorkingDates(): Promise<Set<string>> {
    const { rows } = await this.pool.query<{ f: string }>(
      `SELECT to_char(fecha, 'YYYY-MM-DD') AS f FROM calendario_no_laborable`,
    );
    return new Set(rows.map((row) => row.f));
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
    deadline: string;
    plazo: string;
    unidocente: boolean;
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
      `SELECT id, submission_id, action, actor_id, actor_role, motivo, numero_version, declaracion, recorded_at
       FROM remisiones_historial
       WHERE submission_id = $1
       ORDER BY id ASC`,
      [submission.id],
    );
    const versionsRes = await this.pool.query(
      `SELECT numero_version, version, receipt, submitted_by, submitted_at, visado_por, visado_at
       FROM remisiones_versiones
       WHERE submission_id = $1
       ORDER BY numero_version ASC`,
      [submission.id],
    );

    const configRes = await this.pool.query(
      `SELECT unidocente FROM remision_config_ie WHERE institution = $1`,
      [institution],
    );
    const deadline = remissionDeadline(period, await this.nonWorkingDates());
    const first = versionsRes.rows.find((v: MonthlySubmissionVersionRecord) => v.numero_version === 1);
    return {
      submission,
      history: historyRes.rows,
      versions: versionsRes.rows,
      deadline: deadline.date,
      plazo: classifyDeadline(deadline, first ? new Date(first.submitted_at) : null, new Date()),
      unidocente: Boolean(configRes.rows[0]?.unidocente),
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
