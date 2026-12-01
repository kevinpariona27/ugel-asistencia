import { Injectable, UnauthorizedException } from "@nestjs/common";
import { createHmac } from "crypto";
import { readRequiredSecret } from "@ugel/contracts";
import { getPool, type Usuario } from "./db";
import { safeEqual, verifyPassword } from "./password";

export interface TokenPayload {
  sub: number;
  email: string;
  nombre: string;
  rol: "ADMINISTRADOR" | "ESPECIALISTA_UGEL" | "DIRECTOR_IE" | "DOCENTE" | "RESPONSABLE_IE";
  ieScope: string | null;
  /** specs/006: teacher code of a linked DOCENTE account; null for every other role. */
  docente: string | null;
  exp: number;
}

/** Access token lifetime: one working day. */
export const TOKEN_TTL_SECONDS = 8 * 3600;

const INVALID_CREDENTIALS = "Credenciales no válidas";

/** Failed attempts allowed inside the window before the account is locked (the 6th attempt is refused). */
const MAX_FAILED_ATTEMPTS = 5;
/** Window counting failures, and fixed duration of the lock once it trips. */
const LOCKOUT_MINUTES = 15;

/** Returns the signing secret; throws when JWT_SECRET is missing or shorter than 32 characters. */
export function requireSigningSecret(): string {
  return readRequiredSecret("JWT_SECRET");
}

/** JWT_SECRET is read on every use so a missing secret fails loudly instead of using a default. */
function jwtSecret(): string {
  return requireSigningSecret();
}

function sign(input: string): string {
  return createHmac("sha256", jwtSecret()).update(input).digest("base64url");
}

function decodeSegment(segment: string): any {
  try {
    return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch {
    throw new UnauthorizedException("Formato de token no válido");
  }
}

@Injectable()
export class AuthService {
  /**
   * Genera un JWT HMAC-SHA256 estándar sin dependencias externas pesadas.
   */
  createToken(user: Usuario): string {
    const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
    const payload: TokenPayload = {
      sub: user.id,
      email: user.email,
      nombre: user.nombre,
      rol: user.rol,
      ieScope: user.ie_scope,
      docente: user.rol === "DOCENTE" ? user.docente_codigo ?? null : null,
      exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS,
    };
    const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
    return `${header}.${body}.${sign(`${header}.${body}`)}`;
  }

  /**
   * Valida algoritmo, firma (en tiempo constante) y vigencia temporal del token.
   */
  verifyToken(token: string): TokenPayload {
    const parts = token.split(".");
    if (parts.length !== 3) {
      throw new UnauthorizedException("Formato de token no válido");
    }
    const [header, body, signature] = parts;

    const decodedHeader = decodeSegment(header);
    if (decodedHeader?.alg !== "HS256") {
      throw new UnauthorizedException("Algoritmo de token no permitido");
    }

    if (!safeEqual(signature, sign(`${header}.${body}`))) {
      throw new UnauthorizedException("Firma de token no válida");
    }

    const payload = decodeSegment(body) as TokenPayload;
    if (typeof payload?.exp !== "number" || payload.exp < Math.floor(Date.now() / 1000)) {
      throw new UnauthorizedException("Token expirado");
    }
    return payload;
  }

  /**
   * Autentica verificando la contraseña contra el hash scrypt almacenado.
   * Email desconocido y contraseña incorrecta devuelven el mismo error.
   */
  async login(email: unknown, password: unknown): Promise<{ token: string; user: Usuario }> {
    if (typeof email !== "string" || typeof password !== "string" || !email || !password ||
      Buffer.byteLength(password) > 1024) {
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }

    // One normalized key for the lookup, the counters and the lock (SR-2).
    const attemptKey = email.trim().toLowerCase();
    const outcome = await this.authenticateSerialized(attemptKey, password);
    if (outcome.kind !== "ok") {
      await this.recordAudit({
        userEmail: email,
        action: "POST",
        resource: "/api/v1/auth/login",
        granted: false,
        reason: outcome.kind === "locked" ? "account_locked" : "invalid_credentials",
      });
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }
    const row = outcome.row;

    // specs/006 SR-2: a DOCENTE account needs a link to an active teacher of its own IE.
    if (row.rol === "DOCENTE" &&
        !(row.docente_codigo && row.docente_estado === "ACTIVO" && row.docente_ie === row.ie_scope)) {
      await this.recordAudit({
        userEmail: email,
        action: "POST",
        resource: "/api/v1/auth/login",
        granted: false,
        reason: "teacher_link_missing",
      });
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }

    const user: Usuario = {
      id: row.id,
      email: row.email,
      nombre: row.nombre,
      rol: row.rol,
      ie_scope: row.ie_scope,
      docente_codigo: row.rol === "DOCENTE" ? row.docente_codigo : null,
    };

    return { token: this.createToken(user), user };
  }

  /**
   * Check lock, verify password and record the failure inside one transaction serialized per email
   * (pg_advisory_xact_lock), so parallel requests cannot exceed MAX_FAILED_ATTEMPTS verifications.
   * The 5th failure inside the window sets a fixed LOCKOUT_MINUTES lock from that moment.
   */
  private async authenticateSerialized(
    attemptKey: string,
    password: string,
  ): Promise<{ kind: "ok"; row: Record<string, any> } | { kind: "locked" | "invalid" }> {
    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [attemptKey]);

      const lock = await client.query(
        `SELECT 1 FROM login_bloqueos WHERE email = $1 AND bloqueado_hasta > now()`,
        [attemptKey],
      );
      if (lock.rows.length > 0) {
        await client.query("COMMIT");
        return { kind: "locked" };
      }

      const res = await client.query(
        `SELECT u.id, u.email, u.password_hash, u.nombre, u.rol, u.ie_scope, u.docente_codigo,
                d.estado AS docente_estado, d.ie_codigo AS docente_ie
         FROM usuarios u LEFT JOIN docentes d ON d.codigo = u.docente_codigo
         WHERE lower(u.email) = $1`,
        [attemptKey],
      );
      const row = res.rows[0];
      if (row && verifyPassword(password, String(row.password_hash ?? ""))) {
        await client.query(`DELETE FROM login_intentos WHERE email = $1`, [attemptKey]);
        await client.query("COMMIT");
        return { kind: "ok", row };
      }

      await client.query(`INSERT INTO login_intentos (email, intento_at) VALUES ($1, now())`, [attemptKey]);
      const recent = await client.query(
        `SELECT count(*)::int AS n FROM login_intentos
         WHERE email = $1 AND intento_at > now() - make_interval(mins => $2)`,
        [attemptKey, LOCKOUT_MINUTES],
      );
      if (Number(recent.rows[0]?.n ?? 0) >= MAX_FAILED_ATTEMPTS) {
        await client.query(
          `INSERT INTO login_bloqueos (email, bloqueado_hasta)
           VALUES ($1, now() + make_interval(mins => $2))
           ON CONFLICT (email) DO UPDATE SET bloqueado_hasta = EXCLUDED.bloqueado_hasta`,
          [attemptKey, LOCKOUT_MINUTES],
        );
        await client.query(`DELETE FROM login_intentos WHERE email = $1`, [attemptKey]);
      }
      // Opportunistic purge so unknown emails do not accumulate forever.
      await client.query(`DELETE FROM login_intentos WHERE intento_at < now() - interval '1 day'`);
      await client.query(`DELETE FROM login_bloqueos WHERE bloqueado_hasta < now() - interval '1 day'`);
      await client.query("COMMIT");
      return { kind: "invalid" };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Auditoría inmutable de accesos según RF-18 y Esc-04.
   */
  async recordAudit(params: {
    userId?: number | null;
    userEmail?: string | null;
    rol?: string | null;
    action: string;
    resource: string;
    targetIe?: string | null;
    granted: boolean;
    reason?: string | null;
  }): Promise<void> {
    try {
      const pool = getPool();
      await pool.query(
        `INSERT INTO auditoria_accesos (
           user_id, user_email, rol, action, resource, target_ie, granted, reason
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          params.userId ?? null,
          params.userEmail ?? null,
          params.rol ?? null,
          params.action,
          params.resource,
          params.targetIe ?? null,
          params.granted,
          params.reason ?? null,
        ],
      );
    } catch {
      // En pruebas unitarias donde la BD no tiene el esquema aún, no lanzar error
    }
  }
}
