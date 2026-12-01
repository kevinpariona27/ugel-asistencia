import "reflect-metadata";
import { Reflector } from "@nestjs/core";
import {
  Controller,
  Get,
  Post,
  Put,
  Body,
  Param,
  UseGuards,
  Module,
  Inject,
  Query,
} from "@nestjs/common";
import { getPool, type Ie, type Docente } from "./db";
import { AuthService } from "./auth.service";
import { MasterPublisherService } from "./publisher.service";
import { RbacGuard, Roles, RequireIeScope } from "./rbac.guard";
import { ConsentServiceTokenGuard, DeviceServiceTokenGuard, ReplicaServiceTokenGuard } from "./service-token.guard";
import { ConsentController, ConsentLookupController } from "./consent.controller";
import { InternalSyncController } from "./internal-sync.controller";
import { randomUUID } from "crypto";
import { linkTeacherAccount } from "./teacher-link";

@Controller("api/v1/auth")
class AuthController {
  constructor(@Inject(AuthService) private readonly authService: AuthService) {}

  @Post("login")
  async login(@Body() body: { email?: unknown; password?: unknown } | undefined) {
    return await this.authService.login(body?.email, body?.password);
  }
}

@Controller("api/v1")
@UseGuards(RbacGuard)
export class CatalogController {
  constructor(@Inject(MasterPublisherService) private readonly publisher: MasterPublisherService) {}

  // specs/006 SR-5: catalogs hold other teachers' personal data, so DOCENTE never reads them.
  @Get("ie")
  @Roles("ADMINISTRADOR", "ESPECIALISTA_UGEL", "DIRECTOR_IE", "RESPONSABLE_IE")
  async listIe(): Promise<Ie[]> {
    const { rows } = await getPool().query(
      `SELECT codigo, nombre, nivel, modalidad, unidad_costeo FROM ii_ee ORDER BY codigo`,
    );
    return rows;
  }

  /** specs/006 SR-1: only the administrator links a DOCENTE account to a teacher (or unlinks it with null). */
  @Put("users/:id/teacher")
  @Roles("ADMINISTRADOR")
  async linkTeacher(@Param("id") id: string, @Body() body: { docenteCodigo?: unknown } | undefined) {
    return await linkTeacherAccount(getPool(), id, body?.docenteCodigo === undefined ? undefined : body.docenteCodigo);
  }

  @Get("ie/:ieCodigo/docentes")
  @RequireIeScope("ieCodigo")
  @Roles("ADMINISTRADOR", "ESPECIALISTA_UGEL", "DIRECTOR_IE", "RESPONSABLE_IE")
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
  providers: [AuthService, MasterPublisherService, RbacGuard, ConsentServiceTokenGuard, ReplicaServiceTokenGuard, DeviceServiceTokenGuard, Reflector],
  exports: [AuthService, MasterPublisherService],
})
export class AppModule {}
