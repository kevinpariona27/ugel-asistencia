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
         documento_adjunto, horas_descuento, estado, trace_id
       ) VALUES ($1, $2, 'JUSTIFICACION_OMISION', $3, $3, $4, $5, 0, 'PENDIENTE', $6)
       RETURNING id`,
      [
        solicitud.ieId,
        solicitud.docentePin,
        solicitud.fechaOmision,
        solicitud.motivo,
        solicitud.documentoAdjunto ?? null,
        solicitud.traceId ?? null,
      ],
    );
    return {
      id: Number(res.rows[0].id),
      admisible: true,
      mensaje: "Justificación de omisión presentada dentro del plazo de 24 h",
    };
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

export interface DecisionResult {
  id: number;
  estado: "APROBADO" | "RECHAZADO";
  incidenciasJustificadas: number;
  decision: { id: number; decision: string; motivo: string; actorId: string; actorRol: string; decididoAt: string };
}
