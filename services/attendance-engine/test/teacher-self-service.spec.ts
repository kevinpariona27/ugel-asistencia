import "reflect-metadata";
import { createHmac } from "node:crypto";
import { Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AttendanceController } from "../src/attendance.controller";
import { DiscountEngine } from "../src/discount-engine";
import { PermissionsService } from "../src/permissions.service";
import { ReplicaService } from "../src/replica.service";

// specs/006 SR-3/SR-4/SR-5: the teacher reads and justifies only its own data; the code comes from the token.
const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../src/db", () => ({ getPool: () => ({ query }) }));

const secret = "synthetic-session-secret-for-teacher-tests";
function bearer(sub: number, rol: string, ieScope: string | null, docente: string | null = null) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${encode({ alg: "HS256" })}.${encode({ sub, rol, ieScope, docente, exp: Math.floor(Date.now() / 1000) + 60 })}`;
  return `Bearer ${unsigned}.${createHmac("sha256", secret).update(unsigned).digest("base64url")}`;
}
const teacher = bearer(5, "DOCENTE", "IE-001", "D-001");
const director = bearer(1, "DIRECTOR_IE", "IE-001");
const staff = bearer(3, "ESPECIALISTA_UGEL", null);

describe("teacher self-service routes", () => {
  let app: INestApplication;
  let base: string;
  const history = vi.fn();
  const ownJustification = vi.fn();
  const justify = vi.fn();
  const closing = vi.fn();

  beforeAll(async () => {
    vi.stubEnv("JWT_SECRET", secret);
    @Module({
      controllers: [AttendanceController],
      providers: [
        { provide: DiscountEngine, useValue: {} },
        { provide: PermissionsService, useValue: { historialDocente: history, justificarPropia: ownJustification, justificarOmision: justify, incidenciasDelMes: closing } },
        { provide: ReplicaService, useValue: {} },
      ],
    })
    class TestModule {}
    app = await NestFactory.create(TestModule, { logger: false, abortOnError: false });
    await app.listen(0, "127.0.0.1");
    base = `${await app.getUrl()}/api/v1`;
  });
  afterAll(async () => {
    await app?.close();
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    query.mockReset().mockResolvedValue({ rows: [] });
    for (const fn of [history, ownJustification, justify, closing]) fn.mockReset().mockResolvedValue({ ok: true });
  });

  const request = (path: string, token?: string, body?: object) => fetch(base + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...(token ? { Authorization: token } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  it("reads the history of the teacher named by the token", async () => {
    const response = await request("/me/attendance?periodo=2026-11&docentePin=D-002&ieId=IE-002", teacher);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(history).toHaveBeenCalledWith("IE-001", "D-001", "2026-11");
  });

  it("files a justification for the token's teacher and IE", async () => {
    const body = { fechaOmision: "2026-11-30", motivo: "Constancia médica" };
    expect((await request("/me/justifications", teacher, body)).status).toBe(201);
    expect(ownJustification).toHaveBeenCalledWith(
      { id: "5", role: "DOCENTE", institution: "IE-001", teacher: "D-001" }, body,
    );
  });

  it("rejects anonymous calls with 401 and other roles with 403 before any work", async () => {
    for (const [path, body] of [["/me/attendance?periodo=2026-11"], ["/me/justifications", { fechaOmision: "2026-11-30", motivo: "x" }]] as [string, object?][]) {
      expect((await request(path, undefined, body)).status).toBe(401);
      for (const token of [director, staff]) expect((await request(path, token, body)).status).toBe(403);
    }
    expect(history).not.toHaveBeenCalled();
    expect(ownJustification).not.toHaveBeenCalled();
  });

  it("keeps denying the teacher the IE-wide routes (SR-5)", async () => {
    expect((await request("/incidences/IE-001/month/2026-11", teacher)).status).toBe(403);
    expect((await request("/justifications", teacher, { ieId: "IE-001", docentePin: "D-001", fechaOmision: "2026-11-30", motivo: "x" })).status).toBe(403);
    expect((await request("/justifications/pending?periodo=2026-11", teacher)).status).toBe(403);
    expect(closing).not.toHaveBeenCalled();
    expect(justify).not.toHaveBeenCalled();
  });
});

describe("PermissionsService teacher operations", () => {
  const actor = { id: "5", role: "DOCENTE" as const, institution: "IE-001", teacher: "D-001" };
  let service: PermissionsService;
  let incidenceExists: boolean;
  let ownIncidence: { estado: string; pendiente: boolean };

  beforeEach(() => {
    incidenceExists = true;
    ownIncidence = { estado: "PENDIENTE", pendiente: false };
    query.mockReset().mockImplementation(async (sql: string) => {
      if (/FROM marcaciones/.test(sql)) return { rows: [{ fecha: "2026-11-30", hora: "07:00", type: "IN", status: "ACCEPTED" }] };
      if (/FROM incidencias i\s+WHERE i\.ie_id = \$1 AND i\.docente_pin = \$2/.test(sql)) return { rows: incidenceExists ? [ownIncidence] : [] };
      if (/COUNT\(\*\) AS dias/.test(sql)) return { rows: [{ dias: 3 }] };
      if (/INSERT INTO permisos_justificaciones/.test(sql)) return { rows: [{ id: 44 }] };
      return { rows: [] };
    });
    service = new PermissionsService();
  });
  const calls = (pattern: RegExp) => query.mock.calls.filter(([sql]) => pattern.test(String(sql)));

  it("filters marks and incidences by the teacher's IE and code", async () => {
    const result = await service.historialDocente("IE-001", "D-001", "2026-11");
    expect(result).toMatchObject({ ieId: "IE-001", docentePin: "D-001", periodo: "2026-11", sinMarcaciones: false });
    expect(result.marcaciones).toEqual([{ fecha: "2026-11-30", hora: "07:00", tipo: "IN", estado: "ACCEPTED" }]);
    const [marksSql, marksParams] = calls(/FROM marcaciones/)[0];
    expect(marksSql).toMatch(/America\/Lima/);
    expect(marksParams).toEqual(["IE-001", "D-001", "2026-11"]);
    const [incSql, incParams] = calls(/FROM incidencias i/)[0];
    expect(incSql).toMatch(/i\.docente_pin = \$3/);
    expect(incParams).toEqual(["IE-001", "2026-11", "D-001"]);
  });

  it("files an own justification with the teacher as author", async () => {
    const result = await service.justificarPropia(actor, { fechaOmision: "2026-11-30", motivo: "  Constancia médica  " }, new Date("2026-12-01T12:00:00Z"));
    expect(result).toMatchObject({ id: 44, admisible: true });
    const [sql, params] = calls(/INSERT INTO permisos_justificaciones/)[0];
    expect(sql).toMatch(/solicitado_por, solicitado_rol/);
    expect(params).toEqual(expect.arrayContaining(["IE-001", "D-001", "2026-11-30", "Constancia médica", "5", "DOCENTE"]));
  });

  it("rejects another teacher's code with 403 and invalid input with 400, without writes", async () => {
    await expect(service.justificarPropia(actor, { docentePin: "D-002", fechaOmision: "2026-11-30", motivo: "Ajena" })).rejects.toMatchObject({ status: 403 });
    await expect(service.justificarPropia(actor, { fechaOmision: "2026-02-30", motivo: "Fecha inválida" })).rejects.toMatchObject({ status: 400 });
    await expect(service.justificarPropia(actor, { fechaOmision: "2026-11-30", motivo: " " })).rejects.toMatchObject({ status: 400 });
    expect(calls(/INSERT/)).toEqual([]);
  });

  it("returns 404 without writes when the teacher has no incidence that day", async () => {
    incidenceExists = false;
    await expect(service.justificarPropia(actor, { fechaOmision: "2026-11-29", motivo: "Sin incidencia" })).rejects.toMatchObject({ status: 404 });
    expect(calls(/INSERT/)).toEqual([]);
  });

  it.each([
    ["already justified", { estado: "JUSTIFICADA", pendiente: false }],
    ["already waiting for a decision", { estado: "PENDIENTE", pendiente: true }],
  ])("returns 409 without writes when the incidence is %s", async (_label, state) => {
    ownIncidence = state;
    await expect(service.justificarPropia(actor, { fechaOmision: "2026-11-30", motivo: "Repetida" }, new Date("2026-12-01T12:00:00Z")))
      .rejects.toMatchObject({ status: 409 });
    expect(calls(/INSERT/)).toEqual([]);
  });

  it("answers 'extemporánea' outside the 24 h window without writes", async () => {
    const result = await service.justificarPropia(actor, { fechaOmision: "2026-11-28", motivo: "Tarde" }, new Date("2026-12-01T12:00:00Z"));
    expect(result).toMatchObject({ admisible: false });
    expect(calls(/INSERT/)).toEqual([]);
  });
});
