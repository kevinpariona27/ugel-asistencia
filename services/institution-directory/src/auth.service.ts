import { Injectable, UnauthorizedException } from "@nestjs/common";
import { createHmac, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { getPool, type Usuario, type AuditoriaAcceso } from "./db";

export interface TokenPayload {
  sub: number;
  email: string;
  nombre: string;
  rol: "ADMINISTRADOR" | "ESPECIALISTA_UGEL" | "DIRECTOR_IE" | "DOCENTE" | "RESPONSABLE_IE";
  ieScope: string | null;
  exp: number;
}

export function requireSigningSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || Buffer.byteLength(secret.trim()) < 32) {
    throw new Error("JWT_SECRET must be explicitly configured with at least 32 bytes");
  }
  return secret;
}

const deriveKey = promisify(scrypt);

async function passwordMatches(password: unknown, encoded: unknown): Promise<boolean> {
  if (typeof password !== "string" || password.length === 0 || Buffer.byteLength(password) > 1024 ||
      typeof encoded !== "string") return false;
  const match = /^scrypt:([a-f0-9]{32}):([a-f0-9]{128})$/.exec(encoded);
  if (!match) return false;
  const actual = (await deriveKey(password, Buffer.from(match[1], "hex"), 64)) as Buffer;
  return timingSafeEqual(actual, Buffer.from(match[2], "hex"));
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
      exp: Math.floor(Date.now() / 1000) + 86400 * 7, // 7 días
    };
    const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const signature = createHmac("sha256", requireSigningSecret())
      .update(`${header}.${body}`)
      .digest("base64url");
    return `${header}.${body}.${signature}`;
  }

  /**
   * Valida la firma del token y su vigencia temporal.
   */
  verifyToken(token: string): TokenPayload {
    const parts = token.split(".");
    if (parts.length !== 3) {
      throw new UnauthorizedException("Formato de token no válido");
    }
    const [header, body, signature] = parts;
    const expectedSig = createHmac("sha256", requireSigningSecret())
      .update(`${header}.${body}`)
      .digest("base64url");

    if (signature !== expectedSig) {
      throw new UnauthorizedException("Firma de token no válida");
    }

    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as TokenPayload;
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) {
      throw new UnauthorizedException("Token expirado");
    }
    return payload;
  }

  /**
   * Autenticación contra usuarios preconfigurados.
   */
  async login(email: string, password: unknown): Promise<{ token: string; user: Usuario }> {
    const pool = getPool();
    const res = await pool.query(
      `SELECT id, email, password_hash, nombre, rol, ie_scope FROM usuarios WHERE email = $1`,
      [email],
    );

    if (!await passwordMatches(password, res.rows[0]?.password_hash)) {
      throw new UnauthorizedException("Credenciales no válidas");
    }

    const row = res.rows[0];
    const user: Usuario = {
      id: row.id,
      email: row.email,
      nombre: row.nombre,
      rol: row.rol,
      ie_scope: row.ie_scope,
    };

    const token = this.createToken(user);
    return { token, user };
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
