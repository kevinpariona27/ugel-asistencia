import { Injectable, ForbiddenException } from "@nestjs/common";
import type { Pool } from "pg";
import { getPool } from "./db";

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

  async resolverSolicitud(
    id: number,
    decision: "APROBADO" | "RECHAZADO",
    aprobadoPor: string,
    motivoResolucion?: string,
  ): Promise<void> {
    const pool = this.getDb();
    const res = await pool.query(
      `UPDATE permisos_justificaciones
       SET estado = $1, aprobado_at = now(), aprobado_por = $2
       WHERE id = $3
       RETURNING ie_id, docente_pin, tipo, fecha_inicio, estado`,
      [decision, aprobadoPor, id],
    );

    if (res.rows.length > 0 && decision === "APROBADO") {
      const r = res.rows[0];
      if (r.tipo === "JUSTIFICACION_OMISION") {
        const obs = motivoResolucion ?? "Omisión justificada formalmente por director";
        await pool.query(
          `UPDATE incidencias
           SET estado = 'JUSTIFICADA', observacion = $1
           WHERE ie_id = $2 AND docente_pin = $3 AND fecha = $4`,
          [obs, r.ie_id, r.docente_pin, r.fecha_inicio],
        );
      }
    }
  }

  async resolverSolicitudConRol(
    actor: { id: string; role: string },
    id: number,
    decision: "APROBADO" | "RECHAZADO",
    aprobadoPor: string,
    motivoResolucion?: string,
  ): Promise<void> {
    if (
      actor.role !== "ESPECIALISTA_UGEL" &&
      actor.role !== "ADMINISTRADOR" &&
      actor.role !== "PERSONAL"
    ) {
      throw new ForbiddenException(
        "Solo Personal o Especialistas de UGEL pueden resolver incidencias formales (S4)",
      );
    }
    await this.resolverSolicitud(id, decision, aprobadoPor, motivoResolucion);
  }
}
