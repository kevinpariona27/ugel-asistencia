import { Body, Controller, Get, Inject, Param, Post, Req, UnauthorizedException, ForbiddenException, BadRequestException, NotFoundException, Injectable, UseGuards, Header, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { readOperationalActor } from "@ugel/contracts";
import { PermissionsService, type PermisoSolicitud, type JustificacionOmisionSolicitud } from "./permissions.service";
import { DiscountEngine } from "./discount-engine";
import { ReplicaService } from "./replica.service";
import { getPool } from "./db";

@Injectable()
class AttendanceInstitutionGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{
      headers: { authorization?: string };
      method: string;
      params?: { ieId?: unknown };
      body?: { ieId?: unknown };
    }>();
    const actor = readOperationalActor(request.headers.authorization);
    if (!actor) throw new UnauthorizedException("Sesión operativa requerida");

    const institution = request.method === "POST" ? request.body?.ieId : request.params?.ieId;
    if (typeof institution !== "string" || !institution.trim()) {
      throw new BadRequestException("Se requiere una institución válida.");
    }
    if (actor.role === "DIRECTOR_IE" && actor.institution !== institution) {
      throw new ForbiddenException("La operación no corresponde a su institución.");
    }
    return true;
  }
}

@Injectable()
class AttendanceUgelGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{ headers: { authorization?: string } }>();
    const actor = readOperationalActor(request.headers.authorization);
    if (!actor) throw new UnauthorizedException("Sesión operativa requerida");
    if (actor.institution !== null) throw new ForbiddenException("Se requiere alcance UGEL");
    return true;
  }
}

@Controller("api/v1")
export class AttendanceController {
  constructor(
    @Inject(PermissionsService) private readonly permissions: PermissionsService,
    @Inject(DiscountEngine) private readonly discounts: DiscountEngine,
    @Inject(ReplicaService) private readonly replica: ReplicaService,
  ) {}

  @Post("permissions")
  @UseGuards(AttendanceInstitutionGuard)
  @Header("Cache-Control", "no-store")
  async registrarPermiso(@Body() body: PermisoSolicitud) {
    const id = await this.permissions.registrarPermiso(body);
    return { id, status: "registrado", message: "Permiso/licencia registrada para evaluacion" };
  }

  @Post("justifications")
  @UseGuards(AttendanceInstitutionGuard)
  @Header("Cache-Control", "no-store")
  async justificarOmision(@Body() body: JustificacionOmisionSolicitud) {
    return await this.permissions.justificarOmision(body);
  }

  @Post("permissions/:id/resolve")
  @Header("Cache-Control", "no-store")
  async resolver(
    @Param("id") id: string,
    @Body() body: { decision: "APROBADO" | "RECHAZADO"; motivo?: string },
    @Req() req: any,
  ) {
    const actor = readOperationalActor(req.headers?.authorization);
    if (!actor) throw new UnauthorizedException("Sesión operativa requerida");
    if (actor.institution !== null) throw new ForbiddenException("Se requiere alcance UGEL");
    await this.permissions.resolverSolicitudConRol(actor, Number(id), body.decision, actor.id, body.motivo);
    return { id: Number(id), estado: body.decision };
  }

  @Get("discounts/:ieId/:periodo/:docentePin")
  @UseGuards(AttendanceInstitutionGuard)
  @Header("Cache-Control", "no-store")
  async liquidarDocente(
    @Param("ieId") ieId: string,
    @Param("periodo") periodo: string,
    @Param("docentePin") docentePin: string,
  ) {
    return await this.discounts.calcularDescuentoDocente(periodo, ieId, docentePin);
  }

  @Get("incidences/:ieId/:fecha")
  @UseGuards(AttendanceInstitutionGuard)
  @Header("Cache-Control", "no-store")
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
  @UseGuards(AttendanceUgelGuard)
  @Header("Cache-Control", "no-store")
  async getReplicaStatus() {
    return await this.replica.checkStaleness();
  }

  /** Forzar sincronización manual de la réplica */
  @Post("replica/sync")
  @UseGuards(AttendanceUgelGuard)
  @Header("Cache-Control", "no-store")
  async triggerReplicaSync() {
    await this.replica.syncFromDirectory();
    return { status: "ok", message: "Réplica sincronizada con institution-directory" };
  }

  /** Forzar desfase de tiempo para validar alerta ReplicaStale (>24h) en tests */
  @Post("replica/force-stale")
  @UseGuards(AttendanceUgelGuard)
  @Header("Cache-Control", "no-store")
  async forceStale(@Body() body: { hours?: number }) {
    if (process.env.NODE_ENV === "production" ||
      (process.env.ENABLE_TEST_HOOKS !== "true")) {
      throw new NotFoundException();
    }
    const hours = body?.hours ?? 25;
    if (!Number.isFinite(hours) || hours < 0 || hours > 168) {
      throw new BadRequestException("El desfase debe estar entre 0 y 168 horas.");
    }
    await this.replica.setArtificialStaleOffset(hours);
    return await this.replica.checkStaleness();
  }

  /** Consulta de docentes en la réplica local de attendance-engine */
  @Get("replica/docentes/:ieId")
  @UseGuards(AttendanceInstitutionGuard)
  @Header("Cache-Control", "no-store")
  async getReplicaDocentes(@Param("ieId") ieId: string) {
    const pool = getPool();
    const { rows } = await pool.query(
      `SELECT codigo, nombre, ie_codigo, apellidos, estado, updated_at
       FROM _replica_docentes
       WHERE ie_codigo = $1
       ORDER BY codigo`,
      [ieId],
    );
    return rows;
  }
}
