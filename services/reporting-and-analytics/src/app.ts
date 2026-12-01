import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import {
  Body,
  Controller,
  Delete,
  Put,
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UseGuards,
  Get,
  Inject,
  Header,
  Module,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import { ProjectionService } from "./projection.service";
import { CacheService } from "./cache.service";
import { FormatsGenerator } from "./format-generator";
import { ExportService } from "./export.service";
import { getPool, ensureSchema } from "./db";
import { authorize, buildAccessAudit, readActor, recordAccessAudit } from "@ugel/contracts";
import { enforce, type AccessRequest } from "./access";
import { MonthlySubmissionService, type ActorContext } from "./monthly-submission.service";

@Controller("api/v1/submissions/monthly")
export class MonthlySubmissionController {
  constructor(
    @Inject(MonthlySubmissionService)
    private readonly submissionService: MonthlySubmissionService,
  ) {}

  /** REPORTES: UGEL staff and the director of the target IE; the service keeps the finer per-endpoint rules. */
  private extractActor(req: any, institution?: unknown): Promise<ActorContext> {
    return enforce(req, "REPORTES", institution);
  }

  @Post()
  async submit(
    @Req() req: any,
    @Body() body: { institution: string; period: string; version: string },
  ) {
    const actor = await this.extractActor(req, body?.institution);
    return await this.submissionService.submitMonthlyClose(actor, body);
  }

  /** specs/004 SR-2: close state of every known IE for a period (UGEL staff only, checked in the service). */
  @Get("tracking")
  async tracking(@Req() req: any, @Query("period") period: string) {
    return await this.submissionService.trackSubmissions(await this.extractActor(req), period);
  }

  /** specs/004 SR-3: UGEL staff observe a submitted close with a mandatory reason. */
  @Post(":institution/:period/observation")
  async observe(
    @Req() req: any,
    @Param("institution") institution: string,
    @Param("period") period: string,
    @Body() body: { motivo?: unknown; numero_version?: unknown },
  ) {
    const actor = await this.extractActor(req, institution);
    return await this.submissionService.observeSubmission(actor, institution, period, body?.motivo, body?.numero_version);
  }

  /** specs/005 SR-5: UGEL staff vise the current version of a single-teacher school's close. */
  @Post(":institution/:period/visado")
  async visar(
    @Req() req: any,
    @Param("institution") institution: string,
    @Param("period") period: string,
    @Body() body: { numero_version?: unknown },
  ) {
    const actor = await this.extractActor(req, institution);
    return await this.submissionService.visarSubmission(actor, institution, period, body?.numero_version);
  }

  /** specs/005 SR-2/SR-3: deadline, single-teacher flag and sworn statement text for a closing. */
  @Get(":institution/:period/rules")
  async rules(@Req() req: any, @Param("institution") institution: string, @Param("period") period: string) {
    return await this.submissionService.getClosingRules(await this.extractActor(req, institution), institution, period);
  }

  @Get(":institution/:period/version")
  async getVersion(@Req() req: any, @Param("institution") institution: string, @Param("period") period: string) {
    return { report: await this.submissionService.getAvailableVersion(await this.extractActor(req, institution), institution, period) };
  }

  @Get(":institution/:period/version/:version")
  @Header("Cache-Control", "no-store")
  async getVersionPreview(
    @Req() req: any,
    @Param("institution") institution: string,
    @Param("period") period: string,
    @Param("version") version: string,
  ) {
    return await this.submissionService.getVersionPreview(await this.extractActor(req, institution), institution, period, version);
  }

  @Get(":institution/:period")
  async getOne(
    @Req() req: any,
    @Param("institution") institution: string,
    @Param("period") period: string,
  ) {
    const actor = await this.extractActor(req, institution);
    return await this.submissionService.getSubmission(actor, institution, period);
  }

  @Get()
  async list(@Req() req: any, @Query("period") period?: string) {
    const actor = await this.extractActor(req);
    return await this.submissionService.listSubmissions(actor, period);
  }
}

/** specs/005 SR-1/SR-4: remission configuration; writes are restricted to the administrator in the service. */
@Controller("api/v1/remission-config")
export class RemissionConfigController {
  constructor(
    @Inject(MonthlySubmissionService)
    private readonly submissionService: MonthlySubmissionService,
  ) {}

  @Put("institutions/:institution")
  async setInstitution(@Req() req: any, @Param("institution") institution: string, @Body() body: { unidocente?: unknown }) {
    const actor = await enforce(req, "REPORTES", null);
    return await this.submissionService.setInstitutionConfig(actor, institution, body?.unidocente);
  }

  @Get("non-working")
  async listNonWorking(@Req() req: any, @Query("year") year?: string) {
    await enforce(req, "REPORTES", null);
    return await this.submissionService.listNonWorkingDays(year);
  }

  @Put("non-working/:fecha")
  async setNonWorking(@Req() req: any, @Param("fecha") fecha: string, @Body() body: { descripcion?: unknown }) {
    const actor = await enforce(req, "REPORTES", null);
    return await this.submissionService.setNonWorkingDay(actor, fecha, body?.descripcion);
  }

  @Delete("non-working/:fecha")
  async deleteNonWorking(@Req() req: any, @Param("fecha") fecha: string) {
    const actor = await enforce(req, "REPORTES", null);
    return await this.submissionService.deleteNonWorkingDay(actor, fecha);
  }
}

@Controller("api/v1/dashboards")
export class DashboardController {
  constructor(
    @Inject(CacheService) private readonly cache: CacheService,
  ) {}

  @Get("ugel")
  async consolidated(@Req() req: AccessRequest, @Query("date") date?: string): Promise<unknown> {
    await enforce(req, "DASHBOARD_UGEL", null, { auditGranted: true });
    const cacheKey = `dash:ugel:${date ?? "all"}`;
    return this.cache.getOrFetch(cacheKey, async () => {
      const pool = getPool();
      const query = date
        ? `SELECT ie_id, fecha, presentes, faltas, total, sin_datos, updated_at
           FROM proy_consolidado
           WHERE fecha = $1
           ORDER BY ie_id`
        : `SELECT ie_id, fecha, presentes, faltas, total, sin_datos, updated_at
           FROM proy_consolidado
           ORDER BY fecha DESC, ie_id ASC
           LIMIT 200`;
      const params = date ? [date] : [];

      const { rows } = await pool.query(query, params);

      let totalPresentes = 0;
      let totalFaltas = 0;
      let sinDatosCount = 0;

      for (const r of rows) {
        totalPresentes += Number(r.presentes);
        totalFaltas += Number(r.faltas);
        if (r.sin_datos) sinDatosCount++;
      }

      return {
        generatedAt: new Date().toISOString(),
        filtroFecha: date ?? null,
        totalIes: rows.length,
        resumen: {
          totalPresentes,
          totalFaltas,
          iesSinDatos: sinDatosCount,
        },
        ies: rows,
      };
    }, 300);
  }

  @Get("ie/:ieId")
  async ieDashboard(
    @Req() req: AccessRequest,
    @Param("ieId") ieId: string,
    @Query("date") date?: string,
  ): Promise<unknown> {
    await enforce(req, "DASHBOARD_IE", ieId, { auditGranted: true });
    const targetDate = date ?? new Date().toISOString().slice(0, 10);
    const cacheKey = `dash:ie:${ieId}:${targetDate}`;
    return this.cache.getOrFetch(cacheKey, async () => {
      const pool = getPool();
      const { rows } = await pool.query(
        `SELECT ie_id, fecha, presentes, faltas, total, sin_datos, updated_at
         FROM proy_consolidado
         WHERE ie_id = $1 AND fecha = $2`,
        [ieId, targetDate],
      );

      if (rows.length > 0) {
        const r = rows[0];
        return {
          generatedAt: new Date().toISOString(),
          ieId: r.ie_id,
          fecha: r.fecha,
          presentes: Number(r.presentes),
          faltas: Number(r.faltas),
          total: Number(r.total),
          sin_datos: Boolean(r.sin_datos),
          updatedAt: r.updated_at,
        };
      } else {
        // RF-12 / HU-01: Estado "sin datos" explícito
        return {
          generatedAt: new Date().toISOString(),
          ieId,
          fecha: targetDate,
          presentes: 0,
          faltas: 0,
          total: 0,
          sin_datos: true,
          estado: "SIN_DATOS",
          mensaje: "Sin marcaciones consolidadas para el periodo (RF-12, HU-01)",
        };
      }
    }, 300);
  }
}

type ReportRequest = IncomingMessage & {
  params?: { ieId?: string };
  reportActorId: string;
};

@Injectable()
class ReportAccessGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<ReportRequest & AccessRequest>();
    http.getResponse<ServerResponse>().setHeader("Cache-Control", "no-store");
    // Routes without :ieId (checksum lookup, batch generation) carry no IE, so only UGEL-wide roles pass.
    const actor = await enforce(request, "REPORTES", request.params?.ieId, { auditGranted: true });
    request.reportActorId = actor.id;
    return true;
  }
}

@Controller("api/v1/reports")
@UseGuards(ReportAccessGuard)
export class ReportController {
  constructor(
    @Inject(FormatsGenerator) private readonly formatsGenerator: FormatsGenerator,
    @Inject(ExportService) private readonly exportService: ExportService,
    @Inject(CacheService) private readonly cache: CacheService,
  ) {}

  @Get(":ieId/:periodo/format01")
  async getFormat01(
    @Param("ieId") ieId: string,
    @Param("periodo") periodo: string,
  ) {
    const cacheKey = `report:f01:${ieId}:${periodo}`;
    const cached = this.cache.get(cacheKey);
    if (cached) return { ...(cached as object), fromCache: true };

    const report = await this.formatsGenerator.generateFormato01(ieId, periodo);
    this.cache.set(cacheKey, report, 300);
    return report;
  }

  @Get(":ieId/:periodo/format01/export")
  async exportFormat01(
    @Param("ieId") ieId: string,
    @Param("periodo") periodo: string,
    @Req() req: ReportRequest,
    @Res() res: ServerResponse,
  ) {
    const report = await this.formatsGenerator.generateFormato01(ieId, periodo);
    const exp = await this.exportService.exportFormato01ToCsv(report, req.reportActorId);

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${exp.filename}"`);
    res.setHeader("X-Checksum-SHA256", exp.checksumSha256);
    res.setHeader("X-Report-Id", String(exp.recordId));
    res.setHeader("ETag", `"${exp.checksumSha256}"`);
    res.end(exp.csv);
  }

  @Get(":ieId/:periodo/format02")
  async getFormat02(
    @Param("ieId") ieId: string,
    @Param("periodo") periodo: string,
  ) {
    const cacheKey = `report:f02:${ieId}:${periodo}`;
    const cached = this.cache.get(cacheKey);
    if (cached) return { ...(cached as object), fromCache: true };

    const report = await this.formatsGenerator.generateFormato02(ieId, periodo);
    this.cache.set(cacheKey, report, 300);
    return report;
  }

  @Get(":ieId/:periodo/format02/export")
  async exportFormat02(
    @Param("ieId") ieId: string,
    @Param("periodo") periodo: string,
    @Req() req: ReportRequest,
    @Res() res: ServerResponse,
  ) {
    const report = await this.formatsGenerator.generateFormato02(ieId, periodo);
    const exp = await this.exportService.exportFormato02ToCsv(report, req.reportActorId);

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${exp.filename}"`);
    res.setHeader("X-Checksum-SHA256", exp.checksumSha256);
    res.setHeader("X-Report-Id", String(exp.recordId));
    res.setHeader("ETag", `"${exp.checksumSha256}"`);
    res.end(exp.csv);
  }

  @Get("checksum/:checksum")
  async getByChecksum(@Param("checksum") checksum: string) {
    const pool = getPool();
    const { rows } = await pool.query(
      `SELECT id, tipo, ie_id, periodo, formato, checksum_sha256, contenido, generado_por, generado_at
       FROM reportes_generados
       WHERE checksum_sha256 = $1`,
      [checksum],
    );
    if (rows.length === 0) {
      throw new NotFoundException(`No report found with checksum ${checksum}`);
    }
    return rows[0];
  }

  @Get("history/:ieId")
  async getHistory(@Param("ieId") ieId: string) {
    const pool = getPool();
    const { rows } = await pool.query(
      `SELECT id, tipo, ie_id, periodo, formato, checksum_sha256, generado_por, generado_at
       FROM reportes_generados
       WHERE ie_id = $1
       ORDER BY generado_at DESC
       LIMIT 50`,
      [ieId],
    );
    return { ieId, count: rows.length, reports: rows };
  }

  /**
   * Esc-05: Generación masiva de Formatos 01 y 02 para las 93 II.EE. en < 1 minuto.
   */
  @Get("batch-generate/:periodo")
  async batchGenerate(
    @Param("periodo") periodo: string,
    @Query("limit") limitStr?: string,
  ) {
    const total = limitStr ? Math.min(parseInt(limitStr, 10), 93) : 93;
    const start = performance.now();
    const latencies: number[] = [];

    const promises = Array.from({ length: total }, async (_, i) => {
      const ieId = `IE-${String(i + 1).padStart(3, "0")}`;
      const t0 = performance.now();
      const [f01, f02] = await Promise.all([
        this.formatsGenerator.generateFormato01(ieId, periodo),
        this.formatsGenerator.generateFormato02(ieId, periodo),
      ]);
      const elapsed = performance.now() - t0;
      latencies.push(elapsed);
      return { ieId, f01Docentes: f01.totalDocentes, f02Filas: f02.filas.length };
    });

    const results = await Promise.all(promises);
    const durationMs = Math.round(performance.now() - start);
    latencies.sort((a, b) => a - b);
    const p95 = Math.round(latencies[Math.floor(latencies.length * 0.95)] || 0);

    return {
      periodo,
      totalIes: total,
      generatedPairs: results.length,
      durationMs,
      durationSeconds: parseFloat((durationMs / 1000).toFixed(2)),
      p95Ms: p95,
      compliantUnder1Min: durationMs < 60000,
      note: "Esc-05: Generación de 93 pares de Formatos 01/02 en < 1 min",
    };
  }
}

@Controller("api/v1/cache")
export class CacheController {
  constructor(
    @Inject(CacheService) private readonly cache: CacheService,
  ) {}

  @Get("stats")
  async stats(@Req() req: AccessRequest) {
    await enforce(req, "OPERACION", null);
    return this.cache.getStats();
  }

  @Post("invalidate")
  async invalidate(@Req() req: AccessRequest, @Body() body: { ieId: string; date: string }) {
    await enforce(req, "OPERACION", null);
    if (!body?.ieId || !body?.date) {
      return { ok: false, error: "ieId and date are required" };
    }
    const result = this.cache.invalidateGranular(body.ieId, body.date);
    return { ok: true, ...result };
  }
}

/**
 * Live attendance socket (ADR-012). The token travels in the Authorization header or the `token`
 * query parameter; the upgrade is rejected with 401/403 otherwise, and the client only receives
 * events of its scope (UGEL roles: every IE; IE-scoped roles: their IE).
 */
export async function handleUpgrade(wss: WebSocketServer, req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
  const url = new URL(req.url ?? "", "http://localhost");
  if (url.pathname !== "/ws/attendance") {
    socket.destroy();
    return;
  }
  const queryToken = url.searchParams.get("token");
  const authorization = req.headers.authorization ?? (queryToken ? `Bearer ${queryToken}` : undefined);
  const institution = readActor(authorization)?.institution;
  const audited = { method: req.method ?? "GET", url: url.pathname };
  const result = authorize(authorization, "DASHBOARD_IE", institution);
  await recordAccessAudit(getPool, buildAccessAudit(result, audited, "DASHBOARD_IE", institution));
  if (result.status !== 200) {
    const line = result.status === 401 ? "401 Unauthorized" : "403 Forbidden";
    socket.end(`HTTP/1.1 ${line}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    return;
  }
  wss.handleUpgrade(req, socket, head, (client) => {
    ProjectionService.setClientScope(client, result.actor.institution);
    wss.emit("connection", client, req);
  });
}

@Controller()
class HealthController {
  @Get("health")
  health() {
    return { service: "reporting-and-analytics", status: "ok" };
  }
}

@Module({
  controllers: [
    DashboardController,
    ReportController,
    CacheController,
    HealthController,
    MonthlySubmissionController,
    RemissionConfigController,
  ],
  providers: [
    ProjectionService,
    CacheService,
    FormatsGenerator,
    ExportService,
    MonthlySubmissionService,
  ],
})
export class AppModule {}

async function bootstrap() {
  await ensureSchema();
  const app = await NestFactory.create(AppModule);
  app.enableCors();
  const port = Number(process.env.PORT ?? 3004);
  await app.listen(port, process.env.HTTP_BIND_HOST ?? "0.0.0.0");
  console.log(`[reporting] escuchando en :${port}`);

  // WebSocket en vivo (ADR-012): /ws/attendance
  const wss = new WebSocketServer({ noServer: true });
  ProjectionService.attachWss(wss);
  app.getHttpServer().on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    void handleUpgrade(wss, req, socket, head);
  });
}
if (process.env.NODE_ENV !== "test" && !process.env.VITEST) {
  bootstrap();
}
