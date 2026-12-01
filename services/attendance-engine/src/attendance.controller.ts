import { Body, Controller, Get, Inject, Param, Post, Query, Req, BadRequestException, NotFoundException, Injectable, UseGuards, Header, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { readActor, type Resource } from "@ugel/contracts";
import { enforce, type AccessRequest } from "./access";
import { PermissionsService, type PermisoSolicitud, type JustificacionOmisionSolicitud } from "./permissions.service";
import { DiscountEngine } from "./discount-engine";
import { ReplicaService } from "./replica.service";
import { getPool } from "./db";

type IeSource = "params" | "body";

/** Builds a guard that applies one RBAC matrix resource, taking the target IE from the route or the body. */
function accessGuard(resource: Resource, source: IeSource, options: { auditGranted?: boolean } = {}) {
  @Injectable()
  class ResourceGuard implements CanActivate {
    async canActivate(context: ExecutionContext): Promise<boolean> {
      const request = context.switchToHttp().getRequest<AccessRequest & {
        params?: { ieId?: unknown };
        body?: { ieId?: unknown };
      }>();
      await enforce(request, resource, request[source]?.ieId, { requireIe: true, ...options });
      return true;
    }
  }
  return ResourceGuard;
}

/** Operations without a target IE (replica, UGEL-wide decisions) apply the resource with no IE scope. */
function unscopedGuard(resource: Resource) {
  @Injectable()
  class UnscopedGuard implements CanActivate {
    async canActivate(context: ExecutionContext): Promise<boolean> {
      await enforce(context.switchToHttp().getRequest<AccessRequest>(), resource, null);
      return true;
    }
  }
  return UnscopedGuard;
}

const PermissionCreateGuard = accessGuard("PERMISOS_CREAR", "body");
// Justifications are filed by the same roles that file permissions (director of the IE, UGEL staff).
const JustificationCreateGuard = accessGuard("PERMISOS_CREAR", "body");
const PermissionResolveGuard = unscopedGuard("PERMISOS_APROBAR");
const MarkingReadGuard = accessGuard("MARCACIONES", "params", { auditGranted: true });
const OperationGuard = unscopedGuard("OPERACION");
// The roster carries teachers' personal data: granted reads are audited.
const ReplicaReadGuard = accessGuard("REPLICA_LEER", "params", { auditGranted: true });
const ReplicaSyncGuard = unscopedGuard("REPLICA_SINCRONIZAR");
const JustificationReadGuard = accessGuard("JUSTIFICACIONES_VER", "params", { auditGranted: true });

/**
 * specs/006: own-data resources for a linked teacher. The IE comes from the token, so only DOCENTE
 * passes (every other role has no scope on these resources) and handlers read the code from the token.
 */
function selfGuard(resource: Resource, options: { auditGranted?: boolean } = {}) {
  @Injectable()
  class SelfGuard implements CanActivate {
    async canActivate(context: ExecutionContext): Promise<boolean> {
      const request = context.switchToHttp().getRequest<AccessRequest>();
      await enforce(request, resource, readActor(request.headers?.authorization)?.institution ?? null, options);
      return true;
    }
  }
  return SelfGuard;
}
const OwnHistoryGuard = selfGuard("MIS_MARCACIONES", { auditGranted: true });
const OwnJustificationGuard = selfGuard("MIS_JUSTIFICACIONES");

@Controller("api/v1")
export class AttendanceController {
  constructor(
    @Inject(PermissionsService) private readonly permissions: PermissionsService,
    @Inject(DiscountEngine) private readonly discounts: DiscountEngine,
    @Inject(ReplicaService) private readonly replica: ReplicaService,
  ) {}

  @Post("permissions")
  @UseGuards(PermissionCreateGuard)
  @Header("Cache-Control", "no-store")
  async registrarPermiso(@Body() body: PermisoSolicitud) {
    const id = await this.permissions.registrarPermiso(body);
    return { id, status: "registrado", message: "Permiso/licencia registrada para evaluacion" };
  }

  @Post("justifications")
  @UseGuards(JustificationCreateGuard)
  @Header("Cache-Control", "no-store")
  async justificarOmision(@Body() body: JustificacionOmisionSolicitud, @Req() req: any) {
    // The author is recorded from the token (specs/006); the guard already validated it.
    return await this.permissions.justificarOmision(body, undefined, readActor(req.headers?.authorization));
  }

  /** specs/006 SR-3: the linked teacher's own marks and incidences for a month. */
  @Get("me/attendance")
  @UseGuards(OwnHistoryGuard)
  @Header("Cache-Control", "no-store")
  async miAsistencia(@Query("periodo") periodo: string, @Req() req: any) {
    const actor = readActor(req.headers?.authorization)!; // validated by OwnHistoryGuard
    return await this.permissions.historialDocente(actor.institution!, actor.teacher!, periodo);
  }

  /** specs/006 SR-4: the linked teacher justifies one of its own incidences within 24 h. */
  @Post("me/justifications")
  @UseGuards(OwnJustificationGuard)
  @Header("Cache-Control", "no-store")
  async miJustificacion(@Body() body: { docentePin?: unknown; fechaOmision?: unknown; motivo?: unknown }, @Req() req: any) {
    const actor = readActor(req.headers?.authorization)!; // validated by OwnJustificationGuard
    return await this.permissions.justificarPropia(actor, body ?? {});
  }

  /** Personal decides a pending justification with a mandatory reason (specs/003 SR-2). */
  @Post("justifications/:id/decision")
  @UseGuards(PermissionResolveGuard)
  @Header("Cache-Control", "no-store")
  async decidirJustificacion(
    @Param("id") id: string,
    @Body() body: { decision?: unknown; motivo?: unknown },
    @Req() req: any,
  ) {
    const actor = readActor(req.headers?.authorization)!; // validated by PermissionResolveGuard
    return await this.permissions.decidirSolicitud(actor, Number(id), body?.decision, body?.motivo);
  }

  /** Legacy route for permissions and justifications; same rules as the decision route. */
  @Post("permissions/:id/resolve")
  @UseGuards(PermissionResolveGuard)
  @Header("Cache-Control", "no-store")
  async resolver(
    @Param("id") id: string,
    @Body() body: { decision?: unknown; motivo?: unknown },
    @Req() req: any,
  ) {
    const actor = readActor(req.headers?.authorization)!; // validated by PermissionResolveGuard
    return await this.permissions.decidirSolicitud(actor, Number(id), body?.decision, body?.motivo);
  }

  @Get("discounts/:ieId/:periodo/:docentePin")
  @UseGuards(MarkingReadGuard)
  @Header("Cache-Control", "no-store")
  async liquidarDocente(
    @Param("ieId") ieId: string,
    @Param("periodo") periodo: string,
    @Param("docentePin") docentePin: string,
  ) {
    return await this.discounts.calcularDescuentoDocente(periodo, ieId, docentePin);
  }

  /** Monthly closing of one IE: incidences, their justification and pending count (specs/003 SR-5). */
  @Get("incidences/:ieId/month/:periodo")
  @UseGuards(MarkingReadGuard)
  @Header("Cache-Control", "no-store")
  async incidenciasDelMes(@Param("ieId") ieId: string, @Param("periodo") periodo: string) {
    return await this.permissions.incidenciasDelMes(ieId, periodo);
  }

  /** Pending omission justifications for Personal (UGEL approvers only). */
  @Get("justifications/pending")
  @UseGuards(PermissionResolveGuard)
  @Header("Cache-Control", "no-store")
  async justificacionesPendientes(@Query("periodo") periodo?: string) {
    return await this.permissions.justificacionesPendientes(periodo);
  }

  /** Omission justifications of one IE and month with their decision history. */
  @Get("justifications/:ieId/:periodo")
  @UseGuards(JustificationReadGuard)
  @Header("Cache-Control", "no-store")
  async justificacionesDelMes(@Param("ieId") ieId: string, @Param("periodo") periodo: string) {
    return await this.permissions.justificacionesDelMes(ieId, periodo);
  }

  @Get("incidences/:ieId/:fecha")
  @UseGuards(MarkingReadGuard)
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
  @UseGuards(OperationGuard)
  @Header("Cache-Control", "no-store")
  async getReplicaStatus() {
    return await this.replica.checkStaleness();
  }

  /** Forzar sincronización manual de la réplica */
  @Post("replica/sync")
  @UseGuards(ReplicaSyncGuard)
  @Header("Cache-Control", "no-store")
  async triggerReplicaSync() {
    await this.replica.syncFromDirectory();
    return { status: "ok", message: "Réplica sincronizada con institution-directory" };
  }

  /** Forzar desfase de tiempo para validar alerta ReplicaStale (>24h) en tests */
  @Post("replica/force-stale")
  @UseGuards(OperationGuard)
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
  @UseGuards(ReplicaReadGuard)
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
