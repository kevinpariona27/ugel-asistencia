import { Body, Controller, Get, Inject, Param, Post } from "@nestjs/common";
import { PermissionsService, type PermisoSolicitud, type JustificacionOmisionSolicitud } from "./permissions.service";
import { DiscountEngine } from "./discount-engine";
import { getPool } from "./db";

@Controller("api/v1")
export class AttendanceController {
  constructor(
    @Inject(PermissionsService) private readonly permissions: PermissionsService,
    @Inject(DiscountEngine) private readonly discounts: DiscountEngine,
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
    @Body() body: { decision: "APROBADO" | "RECHAZADO"; aprobadoPor: string },
  ) {
    await this.permissions.resolverSolicitud(Number(id), body.decision, body.aprobadoPor);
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
       ORDER BY docente_pin ASC`,
      [ieId, fecha],
    );
    return { ieId, fecha, incidencias: res.rows };
  }
}
