import {
  Controller,
  Get,
  Post,
  Header,
  Inject,
  Param,
  Req,
  UseGuards,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { getPool, LEGAL_CONSENT_TEXT_LEY_29733 } from "./db";
import { AuthService, type TokenPayload } from "./auth.service";
import { MasterPublisherService } from "./publisher.service";
import { RbacGuard, Roles } from "./rbac.guard";
import { ConsentServiceTokenGuard } from "./service-token.guard";

type StaffRequest = { user: TokenPayload; method: string; url: string };

@Controller("api/v1/consent")
export class ConsentController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(MasterPublisherService) private readonly publisher: MasterPublisherService,
  ) {}

  /** Consent state lookup for the gateway (Ley 29733). Only with CONSENT_SERVICE_TOKEN. */
  @Get(":pin")
  @UseGuards(ConsentServiceTokenGuard)
  @Header("Cache-Control", "no-store")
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
  @UseGuards(RbacGuard)
  @Roles("ADMINISTRADOR", "ESPECIALISTA_UGEL", "DIRECTOR_IE")
  @Header("Cache-Control", "no-store")
  async grantConsent(@Param("pin") pin: string, @Req() request: StaffRequest) {
    await this.assertConsentScope(pin, request);

    await getPool().query(
      `INSERT INTO consentimientos (docente_codigo, texto_legal, otorgado_at, revocado_at, estado)
       VALUES ($1, $2, now(), NULL, 'OTORGADO')
       ON CONFLICT (docente_codigo) DO UPDATE
         SET estado = 'OTORGADO', otorgado_at = now(), revocado_at = NULL`,
      [pin, LEGAL_CONSENT_TEXT_LEY_29733],
    );

    await this.publishConsentChange();
    return { docenteCodigo: pin, estado: "OTORGADO", mensaje: "Consentimiento otorgado con éxito" };
  }

  @Post(":pin/revoke")
  @UseGuards(RbacGuard)
  @Roles("ADMINISTRADOR", "ESPECIALISTA_UGEL", "DIRECTOR_IE")
  @Header("Cache-Control", "no-store")
  async revokeConsent(@Param("pin") pin: string, @Req() request: StaffRequest) {
    await this.assertConsentScope(pin, request);

    await getPool().query(
      `INSERT INTO consentimientos (docente_codigo, texto_legal, otorgado_at, revocado_at, estado)
       VALUES ($1, $2, NULL, now(), 'REVOCADO')
       ON CONFLICT (docente_codigo) DO UPDATE
         SET estado = 'REVOCADO', revocado_at = now()`,
      [pin, LEGAL_CONSENT_TEXT_LEY_29733],
    );

    await this.publishConsentChange();
    return { docenteCodigo: pin, estado: "REVOCADO", mensaje: "Consentimiento revocado con éxito" };
  }

  /** The teacher must exist; an IE director may only change consent for teachers of their own IE (Esc-04). */
  private async assertConsentScope(pin: string, request: StaffRequest): Promise<void> {
    const { rows } = await getPool().query(`SELECT codigo, ie_codigo FROM docentes WHERE codigo = $1`, [pin]);
    if (rows.length === 0) {
      throw new NotFoundException(`Docente ${pin} no registrado`);
    }
    const ieCodigo = String(rows[0].ie_codigo);
    const user = request.user;

    if (user.rol === "DIRECTOR_IE" && user.ieScope !== ieCodigo) {
      await this.authService.recordAudit({
        userId: user.sub,
        userEmail: user.email,
        rol: user.rol,
        action: request.method,
        resource: request.url,
        targetIe: ieCodigo,
        granted: false,
        reason: "cross_ie_consent_denied",
      });
      throw new ForbiddenException(
        `Acceso denegado (Esc-04): el usuario con alcance '${user.ieScope}' no gestiona docentes de '${ieCodigo}'`,
      );
    }
  }

  private async publishConsentChange(): Promise<void> {
    await this.publisher.publishMasterDataChanged({
      eventId: randomUUID(),
      schemaVersion: 1,
      entity: "DOCENTE",
      ieId: null,
      version: String(Date.now()),
      operation: "UPSERT",
    });
  }
}

/** IE-bound consent lookup for the gateway: only a grant for a teacher of that IE counts. */
@Controller("api/v1/internal/consent")
@UseGuards(ConsentServiceTokenGuard)
export class ConsentLookupController {
  @Get(":ieId/:pin")
  @Header("Cache-Control", "no-store")
  async lookup(@Param("ieId") ieId: string, @Param("pin") pin: string) {
    const { rows } = await getPool().query(
      `SELECT 1 FROM consentimientos c
       JOIN docentes d ON d.codigo = c.docente_codigo
       WHERE d.codigo = $1 AND d.ie_codigo = $2 AND c.estado = 'OTORGADO'`,
      [pin, ieId],
    );
    return { otorgado: rows.length > 0 };
  }
}
