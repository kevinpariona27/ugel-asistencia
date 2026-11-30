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


} from "./db";
import { ConsentController, ConsentLookupController } from "./consent.controller";
import { InternalSyncController } from "./internal-sync.controller";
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
    ConsentLookupController,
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
  await app.listen(port, process.env.HTTP_BIND_HOST ?? "0.0.0.0");
  console.log(`[institution-directory] escuchando en :${port}`);
}
bootstrap();
