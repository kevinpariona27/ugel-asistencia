import { Body, Controller, Get, Inject, Param, Post, Req } from "@nestjs/common";
import { PermissionsService, type PermisoSolicitud, type JustificacionOmisionSolicitud } from "./permissions.service";
import { DiscountEngine } from "./discount-engine";
import { ReplicaService } from "./replica.service";
import { getPool } from "./db";

@Controller("api/v1")
export class AttendanceController {
  constructor(
    @Inject(PermissionsService) private readonly permissions: PermissionsService,
    @Inject(DiscountEngine) private readonly discounts: DiscountEngine,
    @Inject(ReplicaService) private readonly replica: ReplicaService,
  ) {}

  @Post("permissions")
  async registrarPermiso(@Body() body: PermisoSolicitud) {
    const id = await this.permissions.registrarPermiso(body);
    return { id, status: "registrado", message: "Permiso/licencia registrada para evaluacion" };
  }

  @Post("justifications")
  async justificarOmision(@Body() body: JustificacionOmisionSolicitud) {
    return await this.permissions.justificarOmision(body);
  }

  @Post("permissions/:id/resolve")
  async resolver(
    @Param("id") id: string,
    @Body() body: { decision: "APROBADO" | "RECHAZADO"; aprobadoPor: string; motivo?: string },
    @Req() req: any,
  ) {
    const role = req?.headers?.["x-user-role"] ?? "ESPECIALISTA_UGEL";
    const actor = { id: body.aprobadoPor, role: String(role) };
    await this.permissions.resolverSolicitudConRol(actor, Number(id), body.decision, body.aprobadoPor, body.motivo);
    return { id: Number(id), estado: body.decision };
  }

  @Get("discounts/:ieId/:periodo/:docentePin")
  async liquidarDocente(
    @Param("ieId") ieId: string,
    @Param("periodo") periodo: string,
    @Param("docentePin") docentePin: string,
  ) {
    return await this.discounts.calcularDescuentoDocente(periodo, ieId, docentePin);
  }

  @Get("incidences/:ieId/:fecha")
  async listarIncidencias(
    @Param("ieId") ieId: string,
    @Param("fecha") fecha: string,
  ) {
    const pool = getPool();
    const res = await pool.query(
      `SELECT id, ie_id, docente_pin, fecha, tipo, minutos_tardanza, regla_aplicada, estado, observacion
       FROM incidencias
       WHERE ie_id = $1 AND fecha = $2
       ORDER BY id`,
      [ieId, fecha],
    );
    return res.rows;
  }

  /** Estado de salud y frescura de la réplica (I-4 / umbral 24 h) */
  @Get("replica/status")
  async getReplicaStatus() {
    return await this.replica.checkStaleness();
  }

  /** Forzar sincronización manual de la réplica */
  @Post("replica/sync")
  async triggerReplicaSync() {
    await this.replica.syncFromDirectory();
    return { status: "ok", message: "Réplica sincronizada con institution-directory" };
  }

  /** Forzar desfase de tiempo para validar alerta ReplicaStale (>24h) en tests */
  @Post("replica/force-stale")
  async forceStale(@Body() body: { hours?: number }) {
    await this.replica.setArtificialStaleOffset(body.hours ?? 25);
    return await this.replica.checkStaleness();
  }

  /** Consulta de docentes en la réplica local de attendance-engine */
  @Get("replica/docentes/:ieId")
  async getReplicaDocentes(@Param("ieId") ieId: string) {
    const pool = getPool();
    const { rows } = await pool.query(
      `SELECT codigo, nombre, ie_codigo, dni, apellidos, estado, consentimiento, updated_at
       FROM _replica_docentes
       WHERE ie_codigo = $1
       ORDER BY codigo`,
      [ieId],
    );
    return rows;
  }
}
