import { createHmac, timingSafeEqual } from "node:crypto";

/** The five roles issued by institution-directory (ADR-015). */
export type Role = "ADMINISTRADOR" | "ESPECIALISTA_UGEL" | "DIRECTOR_IE" | "RESPONSABLE_IE" | "DOCENTE";

export interface Actor {
  id: string;
  role: Role;
  /** IE the actor is limited to; null for UGEL-wide roles. */
  institution: string | null;
  /** Teacher code (e.g. "D-001") linked to a DOCENTE account; present only for DOCENTE (specs/006). */
  teacher?: string;
}

export interface OperationalActor extends Actor {
  role: "DIRECTOR_IE" | "ESPECIALISTA_UGEL" | "ADMINISTRADOR";
}

const GLOBAL_ROLES: ReadonlySet<string> = new Set(["ADMINISTRADOR", "ESPECIALISTA_UGEL"]);
const IE_SCOPED_ROLES: ReadonlySet<string> = new Set(["DIRECTOR_IE", "RESPONSABLE_IE", "DOCENTE"]);
const TEACHER_CODE = /^[A-Za-z0-9-]{1,32}$/;

/**
 * Single JWT validator for every TypeScript service: HS256 only, constant-time signature check,
 * mandatory numeric exp, known role and a scope consistent with the role. Returns null on any doubt.
 */
export function readActor(authorization: unknown): Actor | null {
  const secret = process.env.JWT_SECRET;
  if (!secret || Buffer.byteLength(secret.trim()) < 32 || typeof authorization !== "string" ||
      authorization.length > 4096) return null;
  const match = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/i.exec(authorization);
  if (!match) return null;
  const [, header, payload, signature] = match;
  const expected = createHmac("sha256", secret).update(`${header}.${payload}`).digest();
  const actual = Buffer.from(signature, "base64url");
  if (actual.length !== expected.length || actual.toString("base64url") !== signature ||
      !timingSafeEqual(actual, expected)) return null;
  try {
    if (JSON.parse(Buffer.from(header, "base64url").toString("utf8"))?.alg !== "HS256") return null;
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!Number.isSafeInteger(claims?.sub) || claims.sub < 1 ||
        !Number.isSafeInteger(claims.exp) || claims.exp <= Math.floor(Date.now() / 1000)) return null;
    const { rol, ieScope } = claims;
    if (!GLOBAL_ROLES.has(rol) && !IE_SCOPED_ROLES.has(rol)) return null;
    if (ieScope !== null && (typeof ieScope !== "string" || !ieScope.trim())) return null;
    if (IE_SCOPED_ROLES.has(rol) ? ieScope === null : ieScope !== null) return null;
    // specs/006 SR-2: a DOCENTE token names exactly one linked teacher; other roles carry none.
    const { docente } = claims;
    if (rol === "DOCENTE") {
      if (typeof docente !== "string" || !TEACHER_CODE.test(docente)) return null;
      return { id: String(claims.sub), role: "DOCENTE", institution: ieScope, teacher: docente };
    }
    if (docente !== undefined && docente !== null) return null;
    return { id: String(claims.sub), role: rol as Role, institution: ieScope };
  } catch {
    return null;
  }
}

/** Operational endpoints (remittance, decisions) accept only directors and UGEL staff. */
export function readOperationalActor(authorization: unknown): OperationalActor | null {
  const actor = readActor(authorization);
  if (!actor || (actor.role !== "DIRECTOR_IE" && actor.role !== "ESPECIALISTA_UGEL" && actor.role !== "ADMINISTRADOR")) {
    return null;
  }
  return actor as OperationalActor;
}
