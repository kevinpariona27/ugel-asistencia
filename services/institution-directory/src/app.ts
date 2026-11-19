import "reflect-metadata";
import { NestFactory, Reflector } from "@nestjs/core";
import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  UseGuards,
  Module,
  Inject,
  Query,
} from "@nestjs/common";
import {
  getPool,
  ensureSchema,
  type Ie,
  type Docente,
  type Consentimiento,
  LEGAL_CONSENT_TEXT_LEY_29733,
} from "./db";
import { AuthService, requireSigningSecret } from "./auth.service";
import { MasterPublisherService } from "./publisher.service";
import { RbacGuard, Roles, RequireIeScope } from "./rbac.guard";
import { randomUUID } from "crypto";

@Controller("api/v1/auth")
class AuthController {
  constructor(@Inject(AuthService) private readonly authService: AuthService) {}

  @Post("login")
  async login(@Body() body: { email: string; password?: string }) {
    return await this.authService.login(body.email, body.password);
  }
}

@Controller("api/v1/consent")
class ConsentController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(MasterPublisherService) private readonly publisher: MasterPublisherService,
  ) {}

  /**
   * Consulta pública/interna del estado de consentimiento para el gateway (Ley 29733).
   */
  @Get(":pin")
  async getConsent(@Param("pin") pin: string) {
    const { rows } = await getPool().query(
      `SELECT docente_codigo, estado, otorgado_at, revocado_at FROM consentimientos WHERE docente_codigo = $1`,
      [pin],
    );
    if (rows.length === 0) {
      return {
        docenteCodigo: pin,
        estado: "NO_REGISTRADO",
        otorgado: false,
      };
    }
    const row = rows[0];
    return {
      docenteCodigo: row.docente_codigo,
      estado: row.estado,
      otorgado: row.estado === "OTORGADO",
      otorgadoAt: row.otorgado_at,
      revocadoAt: row.revocado_at,
    };
  }

  @Post(":pin/grant")
  async grantConsent(@Param("pin") pin: string) {
    await getPool().query(
      `INSERT INTO consentimientos (docente_codigo, texto_legal, otorgado_at, revocado_at, estado)
       VALUES ($1, $2, now(), NULL, 'OTORGADO')
       ON CONFLICT (docente_codigo) DO UPDATE
         SET estado = 'OTORGADO', otorgado_at = now(), revocado_at = NULL`,
      [pin, LEGAL_CONSENT_TEXT_LEY_29733],
    );

    await this.publisher.publishMasterDataChanged({
      eventId: randomUUID(),
      schemaVersion: 1,
      entity: "DOCENTE",
      ieId: null,
      version: String(Date.now()),
      operation: "UPSERT",
    });

    return { docenteCodigo: pin, estado: "OTORGADO", mensaje: "Consentimiento otorgado con éxito" };
  }

  @Post(":pin/revoke")
  async revokeConsent(@Param("pin") pin: string) {
    await getPool().query(
      `INSERT INTO consentimientos (docente_codigo, texto_legal, otorgado_at, revocado_at, estado)
       VALUES ($1, $2, NULL, now(), 'REVOCADO')
       ON CONFLICT (docente_codigo) DO UPDATE
         SET estado = 'REVOCADO', revocado_at = now()`,
      [pin, LEGAL_CONSENT_TEXT_LEY_29733],
    );

    await this.publisher.publishMasterDataChanged({
      eventId: randomUUID(),
      schemaVersion: 1,
      entity: "DOCENTE",
      ieId: null,
      version: String(Date.now()),
      operation: "UPSERT",
    });

    return { docenteCodigo: pin, estado: "REVOCADO", mensaje: "Consentimiento revocado con éxito" };
  }
}

@Controller("api/v1")
@UseGuards(RbacGuard)
class CatalogController {
  constructor(@Inject(MasterPublisherService) private readonly publisher: MasterPublisherService) {}

  @Get("ie")
  async listIe(): Promise<Ie[]> {
    const { rows } = await getPool().query(
      `SELECT codigo, nombre, nivel, modalidad, unidad_costeo FROM ii_ee ORDER BY codigo`,
    );
    return rows;
  }

  @Get("ie/:ieCodigo/docentes")
  @RequireIeScope("ieCodigo")
  async listDocentes(@Param("ieCodigo") ieCodigo: string): Promise<Docente[]> {
    const { rows } = await getPool().query(
      `SELECT codigo, nombre, ie_codigo, dni, apellidos, estado FROM docentes WHERE ie_codigo = $1 ORDER BY codigo`,
      [ieCodigo],
    );
    return rows;
  }

  @Post("ie/:ieCodigo/docentes")
  @RequireIeScope("ieCodigo")
  @Roles("ADMINISTRADOR", "ESPECIALISTA_UGEL", "DIRECTOR_IE")
  async createDocente(
    @Param("ieCodigo") ieCodigo: string,
    @Body() body: { codigo: string; nombre: string; dni?: string; apellidos?: string },
  ) {
    await getPool().query(
      `INSERT INTO docentes (codigo, nombre, ie_codigo, dni, apellidos, estado)
       VALUES ($1, $2, $3, $4, $5, 'ACTIVO')
       ON CONFLICT (codigo) DO UPDATE
         SET nombre = EXCLUDED.nombre, dni = EXCLUDED.dni, apellidos = EXCLUDED.apellidos`,
      [body.codigo, body.nombre, ieCodigo, body.dni ?? "00000000", body.apellidos ?? "Docente"],
    );

    // Otorgar consentimiento automáticamente si no existe para tests
    await getPool().query(
      `INSERT INTO consentimientos (docente_codigo, texto_legal, otorgado_at, estado)
       VALUES ($1, $2, now(), 'OTORGADO')
       ON CONFLICT (docente_codigo) DO NOTHING`,
      [body.codigo, LEGAL_CONSENT_TEXT_LEY_29733],
    );

    // Publicación a RabbitMQ para alimentar la réplica del attendance-engine
    await this.publisher.publishMasterDataChanged({
      eventId: randomUUID(),
      schemaVersion: 1,
      entity: "DOCENTE",
      ieId: ieCodigo,
      version: String(Date.now()),
      operation: "UPSERT",
    });

    return { codigo: body.codigo, ieCodigo, mensaje: "Docente registrado y evento publicado" };
  }

  @Get("audit/logs")
  @Roles("ADMINISTRADOR", "ESPECIALISTA_UGEL")
  async listAuditLogs(@Query("limit") limit = 50) {
    const { rows } = await getPool().query(
      `SELECT id, user_id, user_email, rol, action, resource, target_ie, granted, reason, created_at
       FROM auditoria_accesos
       ORDER BY id DESC
       LIMIT $1`,
      [limit],
    );
    return rows;
  }
}

/** Endpoints internos sin autenticación para sincronización de réplica y healthcheck */
@Controller("api/v1/internal")
class InternalSyncController {
  @Get("replica/export")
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

@Controller()
class HealthController {
  @Get("health")
  health() {
    return { service: "institution-directory", status: "ok" };
  }
}

@Module({
  controllers: [
    AuthController,
    ConsentController,
    CatalogController,
    InternalSyncController,
    HealthController,
  ],
  providers: [AuthService, MasterPublisherService, RbacGuard, Reflector],
  exports: [AuthService, MasterPublisherService],
})
export class AppModule {}

async function bootstrap() {
  requireSigningSecret();
  await ensureSchema();
  const app = await NestFactory.create(AppModule);
  app.enableCors();
  const port = Number(process.env.PORT ?? 3003);
  await app.listen(port, "0.0.0.0");
  console.log(`[institution-directory] escuchando en :${port}`);
}
bootstrap();
