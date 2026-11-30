import { Controller, Get, Header, Headers, UnauthorizedException } from "@nestjs/common";
import { timingSafeEqual } from "node:crypto";
import { getPool } from "./db";

/** Internal replica export for the attendance engine. */
@Controller("api/v1/internal")
export class InternalSyncController {
  @Get("replica/export")
  @Header("Cache-Control", "no-store")
  async exportMasterData(@Headers("authorization") authorization?: string) {
    const secret = process.env.REPLICA_SERVICE_TOKEN;
    const supplied = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization ?? "")?.[1];
    if (!secret || !/^[A-Za-z0-9_-]{43}$/.test(secret) || !supplied ||
        !timingSafeEqual(Buffer.from(secret), Buffer.from(supplied))) {
      throw new UnauthorizedException("Credencial de servicio requerida");
    }
    const pool = getPool();
    const ies = (await pool.query(`SELECT codigo, nombre, nivel, modalidad FROM ii_ee`)).rows;
    const docentes = (
      await pool.query(
        `SELECT d.codigo, d.nombre, d.ie_codigo, d.dni, d.apellidos, d.estado, c.estado as consentimiento
         FROM docentes d
         LEFT JOIN consentimientos c ON c.docente_codigo = d.codigo`,
      )
    ).rows;
    return {
      version: String(Date.now()),
      timestamp: new Date().toISOString(),
      ies,
      docentes,
    };
  }
}

