import "reflect-metadata";
import { createHmac } from "node:crypto";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { flushAccessAudits } from "@ugel/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AttendanceController } from "../src/attendance.controller";
import { DiscountEngine } from "../src/discount-engine";
import { PermissionsService } from "../src/permissions.service";
import { ReplicaService } from "../src/replica.service";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../src/db", () => ({ getPool: () => ({ query }) }));

const secret = "synthetic-session-secret-for-audit-tests";
beforeEach(async () => {
  // Drain batched audit rows left by the previous test before resetting the mock.
  await flushAccessAudits();
  vi.stubEnv("JWT_SECRET", secret);
  query.mockReset().mockResolvedValue({ rows: [] });
});
afterEach(() => vi.unstubAllEnvs());

function bearer(sub: number, rol: string, ieScope: string | null) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${encode({ alg: "HS256" })}.${encode({ sub, rol, ieScope, docente: rol === "DOCENTE" ? "D-001" : null, exp: Math.floor(Date.now() / 1000) + 60 })}`;
  return `Bearer ${unsigned}.${createHmac("sha256", secret).update(unsigned).digest("base64url")}`;
}
// One entry per audit row; batched granted reads arrive as multi-row inserts of 8 columns per row.
const audits = () => query.mock.calls
  .filter(([sql]) => /INSERT INTO auditoria_accesos/.test(String(sql)))
  .flatMap(([, params]) => {
    const values = params as unknown[];
    return Array.from({ length: values.length / 8 }, (_, i) => values.slice(i * 8, i * 8 + 8));
  });

const decide = vi.fn();
async function withApp(run: (call: (method: string, path: string, token?: string, body?: object) => Promise<Response>) => Promise<void>) {
  const resolve = decide.mockReset().mockResolvedValue({ id: 5, estado: "APROBADO" });
  @Module({
    controllers: [AttendanceController],
    providers: [
      { provide: DiscountEngine, useValue: { calcularDescuentoDocente: vi.fn().mockResolvedValue({}) } },
      { provide: PermissionsService, useValue: { registrarPermiso: vi.fn().mockResolvedValue(1), justificarOmision: vi.fn().mockResolvedValue({}), decidirSolicitud: resolve } },
      { provide: ReplicaService, useValue: { syncFromDirectory: vi.fn(), checkStaleness: vi.fn().mockResolvedValue({}) } },
    ],
  })
  class TestModule {}
  const app = await NestFactory.create(TestModule, { logger: false, abortOnError: false });
  try {
    await app.listen(0, "127.0.0.1");
    const base = `${await app.getUrl()}/api/v1`;
    await run((method, path, token, body) => fetch(base + path, {
      method,
      headers: { ...(token ? { Authorization: token } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }));
  } finally {
    await app.close();
  }
}

it("answers 403, not 401, to a valid DOCENTE or RESPONSABLE_IE token", async () => {
  await withApp(async (call) => {
    for (const token of [bearer(1, "DOCENTE", "IE-001"), bearer(2, "RESPONSABLE_IE", "IE-001")]) {
      for (const [method, path, body] of [
        ["GET", "/incidences/IE-001/2026-11-19"],
        ["GET", "/discounts/IE-001/2026-11/D-001"],
        ["POST", "/permissions", { ieId: "IE-001" }],
        ["POST", "/justifications", { ieId: "IE-001" }],
        ["POST", "/permissions/5/resolve", { decision: "APROBADO" }],
        ["GET", "/replica/status"],
      ] as [string, string, object?][]) {
        expect((await call(method, path, token, body)).status, `${method} ${path}`).toBe(403);
      }
    }
    expect((await call("GET", "/incidences/IE-001/2026-11-19", "Bearer not.a.token")).status).toBe(401);
  });
});

it("limits replica operations to ADMINISTRADOR, opens roster and sync to staff, and UGEL decisions to approvers", async () => {
  await withApp(async (call) => {
    const staff = bearer(3, "ESPECIALISTA_UGEL", null);
    const admin = bearer(4, "ADMINISTRADOR", null);
    for (const [method, path] of [["GET", "/replica/status"], ["POST", "/replica/force-stale"]]) {
      expect((await call(method, path, staff, method === "POST" ? {} : undefined)).status, `${method} ${path}`).toBe(403);
    }
    expect((await call("POST", "/replica/sync", staff, {})).status).toBe(201);
    expect((await call("GET", "/replica/docentes/IE-001", staff)).status).toBe(200);
    await flushAccessAudits();
    // The roster holds teachers' personal data: granted reads are audited.
    expect(audits().some((row) => row[4] === "/api/v1/replica/docentes/IE-001" && row[6] === true)).toBe(true);
    expect((await call("GET", "/replica/status", admin)).status).toBe(200);
    expect((await call("POST", "/replica/sync", admin, {})).status).toBe(201);
    expect((await call("GET", "/replica/docentes/IE-001", admin)).status).toBe(200);
    expect((await call("POST", "/permissions/5/resolve", staff, { decision: "APROBADO" })).status).toBe(201);
    expect((await call("POST", "/permissions/5/resolve", bearer(5, "DIRECTOR_IE", "IE-001"), { decision: "APROBADO" })).status).toBe(403);
  });
});

it("routes justification decisions with the actor taken from the token, never from the body (specs/003 SR-1)", async () => {
  await withApp(async (call) => {
    const path = "/justifications/5/decision";
    const body = { decision: "APROBADO", motivo: "Constancia presentada", actorId: "999", role: "ADMINISTRADOR" };
    expect((await call("POST", path, undefined, body)).status).toBe(401);
    expect((await call("POST", path, bearer(5, "DIRECTOR_IE", "IE-001"), body)).status).toBe(403);
    expect(decide).not.toHaveBeenCalled();
    const response = await call("POST", path, bearer(3, "ESPECIALISTA_UGEL", null), body);
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ id: "3", role: "ESPECIALISTA_UGEL" }), 5, "APROBADO", "Constancia presentada");
  });
});

it("audits every denial and granted marking reads, and a failing insert never changes the response", async () => {
  await withApp(async (call) => {
    expect((await call("GET", "/incidences/IE-001/2026-11-19")).status).toBe(401);
    expect((await call("GET", "/incidences/IE-001/2026-11-19", bearer(7, "DIRECTOR_IE", "IE-002"))).status).toBe(403);
    expect((await call("GET", "/incidences/IE-001/2026-11-19", bearer(8, "DIRECTOR_IE", "IE-001"))).status).toBe(200);
    expect((await call("GET", "/discounts/IE-001/2026-11/D-001", bearer(9, "ESPECIALISTA_UGEL", null))).status).toBe(200);
    // Denials are written before the response, without waiting for the batch.
    expect(audits().filter((row) => row[6] === false)).toHaveLength(2);
    await flushAccessAudits();
    // [user_id, user_email, rol, action, resource, target_ie, granted, reason]
    expect(audits()).toEqual([
      [null, null, null, "GET", "/api/v1/incidences/IE-001/2026-11-19", "IE-001", false, expect.any(String)],
      [7, null, "DIRECTOR_IE", "GET", "/api/v1/incidences/IE-001/2026-11-19", "IE-001", false, expect.any(String)],
      [8, null, "DIRECTOR_IE", "GET", "/api/v1/incidences/IE-001/2026-11-19", "IE-001", true, expect.any(String)],
      [9, null, "ESPECIALISTA_UGEL", "GET", "/api/v1/discounts/IE-001/2026-11/D-001", "IE-001", true, expect.any(String)],
    ]);

    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    query.mockImplementation(async (sql: string) => {
      if (/auditoria_accesos/.test(sql)) throw new Error("audit table unavailable");
      return { rows: [] };
    });
    expect((await call("GET", "/incidences/IE-001/2026-11-19", bearer(7, "DIRECTOR_IE", "IE-002"))).status).toBe(403);
    expect((await call("GET", "/incidences/IE-001/2026-11-19", bearer(8, "DIRECTOR_IE", "IE-001"))).status).toBe(200);
    await flushAccessAudits();
    // Both the denial (written at once) and the granted read (written by the batch) are logged.
    expect(log.mock.calls.filter(([line]) => String(line).includes("access_audit_failed"))).toHaveLength(2);
    log.mockRestore();
  });
});
