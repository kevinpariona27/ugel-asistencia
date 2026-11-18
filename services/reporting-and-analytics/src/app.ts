import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import {
  Body,
  Controller,
  Get,
  Inject,
  Module,
  NotFoundException,
  Param,
  Post,
  Query,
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

@Controller("api/v1/dashboards")
class DashboardController {
  constructor(
    @Inject(CacheService) private readonly cache: CacheService,
  ) {}

  @Get("ugel")
  async consolidated(@Query("date") date?: string): Promise<unknown> {
    const cacheKey = `dash:ugel:${date ?? "all"}`;
    const cached = this.cache.get(cacheKey);
    if (cached) {
      return { ...(cached as object), fromCache: true };
    }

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

    const result = {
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

    this.cache.set(cacheKey, result, 300);
    return result;
  }

  @Get("ie/:ieId")
  async ieDashboard(
    @Param("ieId") ieId: string,
    @Query("date") date?: string,
  ): Promise<unknown> {
    const targetDate = date ?? new Date().toISOString().slice(0, 10);
    const cacheKey = `dash:ie:${ieId}:${targetDate}`;
    const cached = this.cache.get(cacheKey);
    if (cached) {
      return { ...(cached as object), fromCache: true };
    }

    const pool = getPool();
    const { rows } = await pool.query(
      `SELECT ie_id, fecha, presentes, faltas, total, sin_datos, updated_at
       FROM proy_consolidado
       WHERE ie_id = $1 AND fecha = $2`,
      [ieId, targetDate],
    );

    let result: unknown;
    if (rows.length > 0) {
      const r = rows[0];
      result = {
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
      result = {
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

    this.cache.set(cacheKey, result, 300);
    return result;
  }
}

@Controller("api/v1/reports")
class ReportController {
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
    @Query("generadoPor") generadoPor = "SISTEMA",
    @Res() res: ServerResponse,
  ) {
    const report = await this.formatsGenerator.generateFormato01(ieId, periodo);
    const exp = await this.exportService.exportFormato01ToCsv(report, generadoPor);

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
    @Query("generadoPor") generadoPor = "SISTEMA",
    @Res() res: ServerResponse,
  ) {
    const report = await this.formatsGenerator.generateFormato02(ieId, periodo);
    const exp = await this.exportService.exportFormato02ToCsv(report, generadoPor);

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
}

@Controller("api/v1/cache")
class CacheController {
  constructor(
    @Inject(CacheService) private readonly cache: CacheService,
  ) {}

  @Get("stats")
  stats() {
    return this.cache.getStats();
  }

  @Post("invalidate")
  invalidate(@Body() body: { ieId: string; date: string }) {
    if (!body?.ieId || !body?.date) {
      return { ok: false, error: "ieId and date are required" };
    }
    const result = this.cache.invalidateGranular(body.ieId, body.date);
    return { ok: true, ...result };
  }
}

@Controller()
class HealthController {
  @Get("health")
  health() {
    return { service: "reporting-and-analytics", status: "ok" };
  }
}

@Module({
  controllers: [DashboardController, ReportController, CacheController, HealthController],
  providers: [ProjectionService, CacheService, FormatsGenerator, ExportService],
})
export class AppModule {}

async function bootstrap() {
  await ensureSchema();
  const app = await NestFactory.create(AppModule);
  app.enableCors();
  const port = Number(process.env.PORT ?? 3004);
  await app.listen(port, "0.0.0.0");
  console.log(`[reporting] escuchando en :${port}`);

  // WebSocket en vivo (ADR-012): /ws/attendance
  const wss = new WebSocketServer({ noServer: true });
  ProjectionService.attachWss(wss);
  app.getHttpServer().on(
    "upgrade",
    (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const url = req.url ?? "";
      if (url.startsWith("/ws/attendance")) {
        wss.handleUpgrade(req, socket, head, (client) => wss.emit("connection", client, req));
      } else {
        socket.destroy();
      }
    },
  );
}
bootstrap();
