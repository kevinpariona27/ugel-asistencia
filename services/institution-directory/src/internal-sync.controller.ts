import { Controller, Get, Header, UseGuards } from "@nestjs/common";
import { getPool } from "./db";
import { DeviceServiceTokenGuard, ReplicaServiceTokenGuard } from "./service-token.guard";

/** Internal replica export for the attendance engine: only with REPLICA_SERVICE_TOKEN. */
@Controller("api/v1/internal")
export class InternalSyncController {
  /** Device catalog for the biometric gateway (SR-3): only with DEVICE_SERVICE_TOKEN. */
  @Get("devices/export")
  @UseGuards(DeviceServiceTokenGuard)
  @Header("Cache-Control", "no-store")
  async exportDevices() {
    const { rows } = await getPool().query(
      `SELECT serial, ie_codigo AS "ieCodigo", estado FROM dispositivos ORDER BY serial`,
    );
    return rows;
  }

  @Get("replica/export")
  @UseGuards(ReplicaServiceTokenGuard)
  @Header("Cache-Control", "no-store")
  async exportMasterData() {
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
