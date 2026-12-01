import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { authorize, readActor, readOperationalActor, type Resource } from "../src/index";

const SECRET = "test-jwt-secret-0123456789abcdef0123456789";

function token(claims: Record<string, unknown>, opts: { alg?: string; secret?: string } = {}): string {
  const header = Buffer.from(JSON.stringify({ alg: opts.alg ?? "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 600, ...claims })).toString("base64url");
  const sig = createHmac("sha256", opts.secret ?? SECRET).update(`${header}.${body}`).digest("base64url");
  return `Bearer ${header}.${body}.${sig}`;
}

const admin = token({ sub: 1, rol: "ADMINISTRADOR", ieScope: null });
const especialista = token({ sub: 2, rol: "ESPECIALISTA_UGEL", ieScope: null });
const director1 = token({ sub: 3, rol: "DIRECTOR_IE", ieScope: "IE-001" });
const responsable1 = token({ sub: 4, rol: "RESPONSABLE_IE", ieScope: "IE-001" });
const docente1 = token({ sub: 5, rol: "DOCENTE", ieScope: "IE-001", docente: "D-001" });

describe("readActor: one validator for the five roles", () => {
  const original = process.env.JWT_SECRET;
  beforeEach(() => {
    process.env.JWT_SECRET = SECRET;
  });
  afterEach(() => {
    process.env.JWT_SECRET = original;
  });

  it("accepts all five roles with their scope", () => {
    expect(readActor(admin)).toEqual({ id: "1", role: "ADMINISTRADOR", institution: null });
    expect(readActor(responsable1)).toEqual({ id: "4", role: "RESPONSABLE_IE", institution: "IE-001" });
    expect(readActor(docente1)).toEqual({ id: "5", role: "DOCENTE", institution: "IE-001", teacher: "D-001" });
  });

  it("requires the teacher code claim exactly for DOCENTE tokens (specs/006 SR-2)", () => {
    expect(readActor(token({ sub: 5, rol: "DOCENTE", ieScope: "IE-001" }))).toBeNull();
    expect(readActor(token({ sub: 5, rol: "DOCENTE", ieScope: "IE-001", docente: null }))).toBeNull();
    expect(readActor(token({ sub: 5, rol: "DOCENTE", ieScope: "IE-001", docente: "D 001;" }))).toBeNull();
    expect(readActor(token({ sub: 5, rol: "DOCENTE", ieScope: "IE-001", docente: 7 }))).toBeNull();
    expect(readActor(token({ sub: 3, rol: "DIRECTOR_IE", ieScope: "IE-001", docente: "D-001" }))).toBeNull();
    expect(readActor(token({ sub: 3, rol: "DIRECTOR_IE", ieScope: "IE-001", docente: null })))
      .toEqual({ id: "3", role: "DIRECTOR_IE", institution: "IE-001" });
  });

  it("rejects bad signature, other algorithm, expired token and unknown role", () => {
    expect(readActor(token({ sub: 1, rol: "ADMINISTRADOR", ieScope: null }, { secret: "x".repeat(40) }))).toBeNull();
    expect(readActor(token({ sub: 1, rol: "ADMINISTRADOR", ieScope: null }, { alg: "none" }))).toBeNull();
    expect(readActor(token({ sub: 1, rol: "ADMINISTRADOR", ieScope: null, exp: 1 }))).toBeNull();
    expect(readActor(token({ sub: 1, rol: "ROOT", ieScope: null }))).toBeNull();
  });

  it("rejects IE-scoped roles without an IE and global roles with one", () => {
    expect(readActor(token({ sub: 4, rol: "RESPONSABLE_IE", ieScope: null }))).toBeNull();
    expect(readActor(token({ sub: 2, rol: "ESPECIALISTA_UGEL", ieScope: "IE-001" }))).toBeNull();
  });

  it("returns null when JWT_SECRET is missing or short", () => {
    process.env.JWT_SECRET = "short";
    expect(readActor(admin)).toBeNull();
  });

  it("keeps readOperationalActor limited to its three operational roles", () => {
    expect(readOperationalActor(director1)).toEqual({ id: "3", role: "DIRECTOR_IE", institution: "IE-001" });
    expect(readOperationalActor(docente1)).toBeNull();
    expect(readOperationalActor(responsable1)).toBeNull();
  });
});

describe("authorize: RBAC matrix from institution-directory design", () => {
  beforeEach(() => {
    process.env.JWT_SECRET = SECRET;
  });

  it("answers 401 without a valid token", () => {
    expect(authorize(undefined, "DASHBOARD_IE", "IE-001").status).toBe(401);
    expect(authorize("Bearer nope", "DASHBOARD_IE", "IE-001").status).toBe(401);
  });

  it("limits directors and IE managers to their own IE", () => {
    expect(authorize(director1, "REPORTES", "IE-001").status).toBe(200);
    expect(authorize(director1, "REPORTES", "IE-002").status).toBe(403);
    expect(authorize(responsable1, "IMPORTACION", "IE-001").status).toBe(200);
    expect(authorize(responsable1, "IMPORTACION", "IE-002").status).toBe(403);
  });

  it("requires UGEL staff for lookups without an IE", () => {
    expect(authorize(director1, "DASHBOARD_IE", null).status).toBe(403);
    expect(authorize(especialista, "DASHBOARD_UGEL").status).toBe(200);
    expect(authorize(director1, "DASHBOARD_UGEL").status).toBe(403);
  });

  it("gives global roles every IE where the matrix allows it", () => {
    expect(authorize(especialista, "REPORTES", "IE-093").status).toBe(200);
    expect(authorize(especialista, "CATALOGOS_ESCRIBIR").status).toBe(403);
    expect(authorize(admin, "CATALOGOS_ESCRIBIR").status).toBe(200);
  });

  it("keeps operational endpoints for ADMINISTRADOR only", () => {
    expect(authorize(admin, "OPERACION").status).toBe(200);
    expect(authorize(especialista, "OPERACION").status).toBe(403);
  });

  it("lets directors read their own IE replica and UGEL staff read and sync any (decision 2026-11-30)", () => {
    expect(authorize(director1, "REPLICA_LEER", "IE-001").status).toBe(200);
    expect(authorize(director1, "REPLICA_LEER", "IE-002").status).toBe(403);
    expect(authorize(especialista, "REPLICA_LEER", "IE-093").status).toBe(200);
    expect(authorize(admin, "REPLICA_LEER", "IE-001").status).toBe(200);
    expect(authorize(docente1, "REPLICA_LEER", "IE-001").status).toBe(403);
    expect(authorize(especialista, "REPLICA_SINCRONIZAR").status).toBe(200);
    expect(authorize(admin, "REPLICA_SINCRONIZAR").status).toBe(200);
    expect(authorize(director1, "REPLICA_SINCRONIZAR").status).toBe(403);
    // IE comparison is exact: a case variant of the own IE is another IE.
    expect(authorize(director1, "REPLICA_LEER", "ie-001").status).toBe(403);
    for (const other of [docente1, responsable1]) {
      expect(authorize(other, "REPLICA_LEER", "IE-001").status).toBe(403);
      expect(authorize(other, "REPLICA_SINCRONIZAR").status).toBe(403);
    }
  });

  it("keeps denying DOCENTE every IE-wide resource (specs/006 SR-5)", () => {
    const resources: Resource[] = ["MARCACIONES", "PERMISOS_CREAR", "JUSTIFICACIONES_CREAR", "JUSTIFICACIONES_VER", "DASHBOARD_IE", "REPORTES"];
    for (const r of resources) expect(authorize(docente1, r, "IE-001").status).toBe(403);
  });

  it("grants the own-data resources only to DOCENTE in its IE (specs/006 SR-3, SR-4)", () => {
    for (const r of ["MIS_MARCACIONES", "MIS_JUSTIFICACIONES"] as Resource[]) {
      expect(authorize(docente1, r, "IE-001").status).toBe(200);
      expect(authorize(docente1, r, "IE-002").status).toBe(403);
      expect(authorize(docente1, r).status).toBe(403);
      for (const other of [admin, especialista, director1, responsable1]) expect(authorize(other, r, "IE-001").status).toBe(403);
    }
  });

  it("returns the actor with a granted decision", () => {
    const result = authorize(director1, "AUDITORIA", "IE-001");
    expect(result.status).toBe(200);
    expect(result.status === 200 && result.actor.institution).toBe("IE-001");
  });
});
