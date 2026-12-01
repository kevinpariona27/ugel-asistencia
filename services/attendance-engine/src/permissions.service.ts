import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";
import type { Actor, IncidenceRecordedV1 } from "@ugel/contracts";
import { getPool } from "./db";
import { OutboxService } from "./outbox.service";

export interface PermisoSolicitud {
  ieId: string;
  docentePin: string;
  tipo: "PERMISO_CON_GOCE" | "PERMISO_SIN_GOCE" | "LICENCIA" | "HUELGA";
  fechaInicio: string;
  fechaFin: string;
  motivo: string;
  documentoAdjunto?: string;
  horasDescuento?: number;
  traceId?: string;
}

export interface JustificacionOmisionSolicitud {
  ieId: string;
  docentePin: string;
  fechaOmision: string; // "YYYY-MM-DD"
  motivo: string;
  documentoAdjunto?: string;
  traceId?: string;
}

@Injectable()
export class PermissionsService {
  constructor(private readonly pool?: Pool) {}

  /** Stateless writer of outbox rows inside the caller's transaction. */
  private readonly outbox = new OutboxService();

  private getDb(): Pool {
    return this.pool ?? getPool();
  }

  async registrarPermiso(solicitud: PermisoSolicitud): Promise<number> {
    const pool = this.getDb();
    const res = await pool.query(
      `INSERT INTO permisos_justificaciones (
         ie_id, docente_pin, tipo, fecha_inicio, fecha_fin, motivo,
         documento_adjunto, horas_descuento, estado, trace_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDIENTE', $9)
       RETURNING id`,
      [
        solicitud.ieId,
        solicitud.docentePin,
        solicitud.tipo,
        solicitud.fechaInicio,
        solicitud.fechaFin,
        solicitud.motivo,
        solicitud.documentoAdjunto ?? null,
        solicitud.horasDescuento ?? 0,
        solicitud.traceId ?? null,
      ],
    );
    return Number(res.rows[0].id);
  }

  /**
   * Registro de justificación documentada de omisión de marcación (RF-08, HU-14).
   * Restricción normativa: admisible dentro de las 24 h posteriores a la omisión.
   */
  async justificarOmision(
    solicitud: JustificacionOmisionSolicitud,
    ahora = new Date(),
    autor: Actor | null = null,
  ): Promise<{ id: number; admisible: boolean; mensaje: string }> {
    const pool = this.getDb();
    const omisionEndOfDay = new Date(`${solicitud.fechaOmision}T23:59:59.999Z`);
    const limite24h = new Date(omisionEndOfDay.getTime() + 24 * 3600 * 1000);

    if (ahora.getTime() > limite24h.getTime()) {
      return {
        id: -1,
        admisible: false,
        mensaje: "Justificación extemporánea: excede la ventana reglamentaria de 24 horas (R.S.G. 326-2017)",
      };
    }

    const res = await pool.query(
      `INSERT INTO permisos_justificaciones (
         ie_id, docente_pin, tipo, fecha_inicio, fecha_fin, motivo,
         documento_adjunto, horas_descuento, estado, trace_id, solicitado_por, solicitado_rol
       ) VALUES ($1, $2, 'JUSTIFICACION_OMISION', $3, $3, $4, $5, 0, 'PENDIENTE', $6, $7, $8)
       RETURNING id`,
      [
        solicitud.ieId,
        solicitud.docentePin,
        solicitud.fechaOmision,
        solicitud.motivo,
        solicitud.documentoAdjunto ?? null,
        solicitud.traceId ?? null,
        autor?.id ?? null,
        autor?.role ?? null,
      ],
    );
    return {
      id: Number(res.rows[0].id),
      admisible: true,
      mensaje: "Justificación de omisión presentada dentro del plazo de 24 h",
    };
  }

  /**
   * Incidences of one IE and month with their latest omission justification (specs/003 SR-5).
   * `diasConDatos` counts consolidated days, so "no data" is not mistaken for "no incidences".
   */
  async incidenciasDelMes(ieId: string, periodo: string, docentePin?: string): Promise<CierreIncidencias> {
    requirePeriod(periodo);
    // specs/006: a teacher's own view filters by its code; the director's closing reads the whole IE.
    const pinFilter = docentePin ? " AND i.docente_pin = $3" : "";
    const incidenceParams = docentePin ? [ieId, periodo, docentePin] : [ieId, periodo];
    const db = this.getDb();
    const [days, rows] = await Promise.all([
      db.query(`SELECT COUNT(*) AS dias FROM consolidaciones_diarias WHERE ie_id = $1 AND ${MONTH_RANGE}`, [ieId, periodo]),
      db.query(
        `SELECT i.id, i.docente_pin, to_char(i.fecha, 'YYYY-MM-DD') AS fecha, i.tipo, i.minutos_tardanza, i.estado, i.observacion,
                j.id AS justificacion_id, j.estado AS justificacion_estado, j.motivo AS justificacion_motivo,
                j.solicitado_at AS justificacion_solicitada_at
         FROM incidencias i
         LEFT JOIN LATERAL (
           SELECT id, estado, motivo, solicitado_at FROM permisos_justificaciones p
           WHERE p.ie_id = i.ie_id AND p.docente_pin = i.docente_pin AND p.tipo = 'JUSTIFICACION_OMISION'
             AND p.fecha_inicio = i.fecha
           ORDER BY p.id DESC LIMIT 1
         ) j ON true
         WHERE i.ie_id = $1 AND i.${MONTH_RANGE}${pinFilter}
         ORDER BY i.fecha, i.docente_pin, i.id`,
        incidenceParams,
      ),
    ]);
    const incidencias: IncidenciaDelMes[] = rows.rows.map((r: any) => ({
      id: Number(r.id), docentePin: r.docente_pin, fecha: r.fecha, tipo: r.tipo, minutosTardanza: Number(r.minutos_tardanza),
      estado: r.estado, observacion: r.observacion ?? null,
      justificacion: r.justificacion_id == null ? null : {
        id: Number(r.justificacion_id), estado: r.justificacion_estado, motivo: r.justificacion_motivo, solicitadaAt: iso(r.justificacion_solicitada_at),
      },
    }));
    const diasConDatos = Number(days.rows[0]?.dias ?? 0);
    return {
      ieId, periodo, diasConDatos, sinDatos: diasConDatos === 0,
      pendientes: incidencias.filter((i) => i.estado === "PENDIENTE").length,
      incidencias,
    };
  }

  /**
   * specs/006 SR-3 (HU-05): one teacher's marks (Lima time) and incidences for a month.
   * Callers pass the IE and code from the token, never from the request.
   */
  async historialDocente(ieId: string, docentePin: string, periodo: string) {
    requirePeriod(periodo);
    const [marks, closing] = await Promise.all([
      this.getDb().query(
        `SELECT to_char(device_timestamp AT TIME ZONE 'America/Lima', 'YYYY-MM-DD') AS fecha,
                to_char(device_timestamp AT TIME ZONE 'America/Lima', 'HH24:MI:SS') AS hora, type, status
         FROM marcaciones
         WHERE ie_id = $1 AND user_pin = $2
           AND to_char(device_timestamp AT TIME ZONE 'America/Lima', 'YYYY-MM') = $3
         ORDER BY device_timestamp`,
        [ieId, docentePin, periodo],
      ),
      this.incidenciasDelMes(ieId, periodo, docentePin),
    ]);
    const marcaciones = marks.rows.map((r: any) => ({ fecha: r.fecha, hora: r.hora, tipo: r.type, estado: r.status }));
    return {
      ieId, docentePin, periodo,
      marcaciones, sinMarcaciones: marcaciones.length === 0,
      pendientes: closing.pendientes, incidencias: closing.incidencias,
    };
  }

  /**
   * specs/006 SR-4 (HU-14, RF-08): a teacher justifies one of its own incidences within 24 h.
   * The IE and teacher code come from the actor; a different code in the body is refused.
   */
  async justificarPropia(actor: Actor, body: { docentePin?: unknown; fechaOmision?: unknown; motivo?: unknown }, ahora = new Date()) {
    if (actor.role !== "DOCENTE" || !actor.teacher || !actor.institution) {
      throw new ForbiddenException("Solo un docente vinculado justifica sus propias incidencias.");
    }
    if (body?.docentePin !== undefined && body.docentePin !== actor.teacher) {
      throw new ForbiddenException("Un docente solo justifica sus propias incidencias.");
    }
    const fecha = body?.fechaOmision;
    if (!isCalendarDate(fecha)) throw new BadRequestException("fechaOmision inválida; use AAAA-MM-DD.");
    const motivo = typeof body?.motivo === "string" ? body.motivo.trim() : "";
    if (motivo.length < 3 || motivo.length > 500) {
      throw new BadRequestException("El motivo debe tener entre 3 y 500 caracteres.");
    }
    const own = await this.getDb().query(
      `SELECT i.estado, EXISTS (
         SELECT 1 FROM permisos_justificaciones p
         WHERE p.ie_id = i.ie_id AND p.docente_pin = i.docente_pin AND p.tipo = 'JUSTIFICACION_OMISION'
           AND p.fecha_inicio = i.fecha AND p.estado = 'PENDIENTE'
       ) AS pendiente
       FROM incidencias i
       WHERE i.ie_id = $1 AND i.docente_pin = $2 AND i.fecha = $3::date
       ORDER BY i.id LIMIT 1`,
      [actor.institution, actor.teacher, fecha],
    );
    const incidence = own.rows[0];
    if (!incidence) throw new NotFoundException("No tiene una incidencia registrada en esa fecha.");
    // A repeated request would hide the decided one and flood Personal's inbox.
    if (incidence.estado === "JUSTIFICADA") throw new ConflictException("La incidencia ya está justificada.");
    if (incidence.pendiente) throw new ConflictException("Ya presentó una justificación para esa fecha; espere la decisión.");
    return this.justificarOmision(
      { ieId: actor.institution, docentePin: actor.teacher, fechaOmision: fecha, motivo }, ahora, actor,
    );
  }

  /** Omission justifications of one IE and month, each with its decision history (specs/003 SR-5). */
  async justificacionesDelMes(ieId: string, periodo: string): Promise<JustificacionDelMes[]> {
    requirePeriod(periodo);
    return this.listJustifications(`p.ie_id = $1 AND p.fecha_inicio >= ($2 || '-01')::date
      AND p.fecha_inicio < (($2 || '-01')::date + interval '1 month')`, [ieId, periodo]);
  }

  /** Pending omission justifications for Personal, optionally limited to one month. */
  async justificacionesPendientes(periodo?: string): Promise<JustificacionDelMes[]> {
    if (periodo === undefined) return this.listJustifications(`p.estado = 'PENDIENTE'`, []);
    requirePeriod(periodo);
    return this.listJustifications(`p.estado = 'PENDIENTE' AND p.fecha_inicio >= ($1 || '-01')::date
      AND p.fecha_inicio < (($1 || '-01')::date + interval '1 month')`, [periodo]);
  }

  private async listJustifications(where: string, params: unknown[]): Promise<JustificacionDelMes[]> {
    const res = await this.getDb().query(
      `SELECT p.id, p.ie_id, p.docente_pin, to_char(p.fecha_inicio, 'YYYY-MM-DD') AS fecha, p.motivo, p.estado, p.solicitado_at,
              COALESCE((
                SELECT json_agg(json_build_object('decision', d.decision, 'motivo', d.motivo, 'actorRol', d.actor_rol,
                                                  'decididoAt', d.decidido_at) ORDER BY d.decidido_at, d.id)
                FROM decisiones_solicitud d WHERE d.solicitud_id = p.id
              ), '[]'::json) AS historial
       FROM permisos_justificaciones p
       WHERE p.tipo = 'JUSTIFICACION_OMISION' AND ${where}
       ORDER BY p.fecha_inicio, p.id`,
      params,
    );
    return res.rows.map((r: any) => ({
      id: Number(r.id), ieId: r.ie_id, docentePin: r.docente_pin, fecha: r.fecha, motivo: r.motivo, estado: r.estado,
      solicitadaAt: iso(r.solicitado_at), historial: r.historial ?? [],
    }));
  }

  /**
   * Personal decides a pending request (specs/003 SR-2, SR-3). One transaction locks the request,
   * rejects anything not PENDIENTE (409) without writing, stores the decision in the history and,
   * when an omission justification is approved, marks the incidence JUSTIFICADA and queues the
   * IncidenceRecorded event in the outbox so reporting reflects it (SR-4, ADR-004).
   */
  async decidirSolicitud(actor: Actor, id: number, decision: unknown, motivo: unknown): Promise<DecisionResult> {
    if (actor.role !== "ESPECIALISTA_UGEL" && actor.role !== "ADMINISTRADOR") {
      throw new ForbiddenException("Solo Personal de la UGEL puede decidir solicitudes.");
    }
    if (!Number.isSafeInteger(id) || id <= 0) throw new BadRequestException("Solicitud no válida.");
    if (decision !== "APROBADO" && decision !== "RECHAZADO") {
      throw new BadRequestException("La decisión debe ser APROBADO o RECHAZADO.");
    }
    const reason = typeof motivo === "string" ? motivo.trim() : "";
    if (reason.length < 3 || reason.length > MAX_MOTIVO) {
      throw new BadRequestException(`El motivo es obligatorio (3 a ${MAX_MOTIVO} caracteres).`);
    }

    const client = await this.getDb().connect();
    try {
      await client.query("BEGIN");
      const found = await client.query(
        `SELECT id, ie_id, docente_pin, tipo, to_char(fecha_inicio, 'YYYY-MM-DD') AS fecha_inicio, estado
         FROM permisos_justificaciones WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const request = found.rows[0];
      if (!request) throw new NotFoundException("La solicitud no existe.");
      if (request.estado !== "PENDIENTE") throw new ConflictException(`La solicitud ya fue decidida (${request.estado}).`);

      await client.query(
        `UPDATE permisos_justificaciones SET estado = $1, aprobado_at = clock_timestamp(), aprobado_por = $2
         WHERE id = $3 AND estado = 'PENDIENTE'`,
        [decision, actor.id, id],
      );
      const stored = await client.query(
        `INSERT INTO decisiones_solicitud (solicitud_id, decision, motivo, actor_id, actor_rol)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, decision, motivo, actor_id, actor_rol, decidido_at`,
        [id, decision, reason, actor.id, actor.role],
      );
      const row = stored.rows[0];

      let justified = 0;
      if (decision === "APROBADO" && request.tipo === "JUSTIFICACION_OMISION") {
        const updated = await client.query(
          `UPDATE incidencias SET estado = 'JUSTIFICADA', observacion = $1
           WHERE ie_id = $2 AND docente_pin = $3 AND fecha = $4 AND estado <> 'JUSTIFICADA'
           RETURNING id, to_char(fecha, 'YYYY-MM-DD') AS fecha`,
          [reason, request.ie_id, request.docente_pin, request.fecha_inicio],
        );
        for (const incidence of updated.rows) {
          const event: IncidenceRecordedV1 = {
            eventId: `${request.ie_id}-${incidence.fecha}-${request.docente_pin}-JUSTIFICADA-${row.id}`,
            schemaVersion: 1,
            incidenceId: Number(incidence.id),
            ieId: request.ie_id,
            docentePin: request.docente_pin,
            date: incidence.fecha,
            // Reporting projects `type` as the attendance state; JUSTIFICADA counts as a justified absence.
            type: "JUSTIFICADA",
            minutosTardanza: 0,
            rule: "JUSTIFICACION_APROBADA",
            status: "JUSTIFICADA",
          };
          await this.outbox.enqueue(client as unknown as PoolClient, "IncidenceRecorded", event);
        }
        justified = updated.rows.length;
      }
      await client.query("COMMIT");
      return {
        id,
        estado: decision,
        incidenciasJustificadas: justified,
        decision: {
          id: Number(row.id), decision: row.decision, motivo: row.motivo,
          actorId: String(row.actor_id), actorRol: row.actor_rol, decididoAt: new Date(row.decidido_at).toISOString(),
        },
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}

const MAX_MOTIVO = 500;
const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
/** First and next-month day of a YYYY-MM period, as SQL expressions over parameter $2. */
const MONTH_RANGE = `fecha >= ($2 || '-01')::date AND fecha < (($2 || '-01')::date + interval '1 month')`;

function requirePeriod(periodo: unknown): string {
  if (typeof periodo !== "string" || !PERIOD.test(periodo)) throw new BadRequestException("Periodo no válido (AAAA-MM).");
  return periodo;
}

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const iso = (value: unknown) => (value == null ? null : new Date(value as string).toISOString());

export interface IncidenciaDelMes {
  id: number; docentePin: string; fecha: string; tipo: string; minutosTardanza: number; estado: string; observacion: string | null;
  justificacion: { id: number; estado: string; motivo: string; solicitadaAt: string | null } | null;
}

export interface CierreIncidencias {
  ieId: string; periodo: string; diasConDatos: number; sinDatos: boolean; pendientes: number; incidencias: IncidenciaDelMes[];
}

export interface JustificacionDelMes {
  id: number; ieId: string; docentePin: string; fecha: string; motivo: string; estado: string; solicitadaAt: string | null;
  historial: Array<{ decision: string; motivo: string; actorRol: string; decididoAt: string }>;
}

export interface DecisionResult {
  id: number;
  estado: "APROBADO" | "RECHAZADO";
  incidenciasJustificadas: number;
  decision: { id: number; decision: string; motivo: string; actorId: string; actorRol: string; decididoAt: string };
}
