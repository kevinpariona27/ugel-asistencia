import { createHmac, timingSafeEqual } from "node:crypto";

export interface OperationalActor {
  id: string;
  role: "DIRECTOR_IE" | "ESPECIALISTA_UGEL" | "ADMINISTRADOR";
  institution: string | null;
}

export function readOperationalActor(authorization: unknown): OperationalActor | null {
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
    if (rol !== "DIRECTOR_IE" && rol !== "ESPECIALISTA_UGEL" && rol !== "ADMINISTRADOR") return null;
    if (ieScope !== null && (typeof ieScope !== "string" || !ieScope.trim())) return null;
    if (rol === "DIRECTOR_IE" ? ieScope === null : ieScope !== null) return null;
    return { id: String(claims.sub), role: rol, institution: ieScope };
  } catch {
    return null;
  }
}
