import { Controller, Get, Post, Header, Headers, Inject, Param, ForbiddenException, UnauthorizedException } from "@nestjs/common";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { readOperationalActor } from "@ugel/contracts";
import { getPool, LEGAL_CONSENT_TEXT_LEY_29733 } from "./db";
import { MasterPublisherService } from "./publisher.service";

function requireUgelActor(authorization?: string): void {
  const actor = readOperationalActor(authorization);
  if (!actor) throw new UnauthorizedException("Sesión operativa requerida");
  if (actor.institution !== null) throw new ForbiddenException("Se requiere alcance UGEL");
}

@Controller("api/v1/consent")
export class ConsentController {
  constructor(
    @Inject(MasterPublisherService) private readonly publisher: MasterPublisherService,
  ) {}

  @Get(":pin")
  @Header("Cache-Control", "no-store")
  async getConsent(@Param("pin") pin: string, @Headers("authorization") authorization?: string) {
    requireUgelActor(authorization);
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
  @Header("Cache-Control", "no-store")
  async grantConsent(@Param("pin") pin: string, @Headers("authorization") authorization?: string) {
    requireUgelActor(authorization);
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
  @Header("Cache-Control", "no-store")
  async revokeConsent(@Param("pin") pin: string, @Headers("authorization") authorization?: string) {
    requireUgelActor(authorization);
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

@Controller("api/v1/internal/consent")
export class ConsentLookupController {
  @Get(":ieId/:pin")
  @Header("Cache-Control", "no-store")
  async lookup(
    @Param("ieId") ieId: string,
    @Param("pin") pin: string,
    @Headers("authorization") authorization?: string,
  ) {
    const secret = process.env.CONSENT_SERVICE_TOKEN;
    const supplied = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization ?? "")?.[1];
    if (!secret || !/^[A-Za-z0-9_-]{43}$/.test(secret) || !supplied ||
        !timingSafeEqual(Buffer.from(secret), Buffer.from(supplied))) {
      throw new UnauthorizedException("Credencial de servicio requerida");
    }
    const { rows } = await getPool().query(
      `SELECT 1 FROM consentimientos c
       JOIN docentes d ON d.codigo = c.docente_codigo
       WHERE d.codigo = $1 AND d.ie_codigo = $2 AND c.estado = 'OTORGADO'`,
      [pin, ieId],
    );
    return { otorgado: rows.length > 0 };
  }
}
