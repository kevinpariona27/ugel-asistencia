import "reflect-metadata";
import { createHmac } from "node:crypto";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterEach, expect, it, vi } from "vitest";
import { AttendanceController } from "../src/attendance.controller";
import { DiscountEngine } from "../src/discount-engine";
import { PermissionsService } from "../src/permissions.service";
import { ReplicaService } from "../src/replica.service";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../src/db", () => ({ getPool: () => ({ query }) }));
afterEach(() => vi.unstubAllEnvs());
/** Data-path queries only: audit inserts into auditoria_accesos are checked in access-audit.spec.ts. */
const dataCalls = () => query.mock.calls.filter(([sql]) => !/auditoria_accesos/.test(String(sql)));

it("applies signed institution scope before reading or writing attendance", async () => {
  const secret = "synthetic-session-secret-for-http-tests";
  vi.stubEnv("JWT_SECRET", secret);
  query.mockResolvedValue({ rows: [{ id: 8 }] });
  const discount = vi.fn().mockResolvedValue({ descuento: 0 });
  const register = vi.fn().mockResolvedValue(9);
  const justify = vi.fn().mockResolvedValue({ id: 10, admisible: true });
  const sync = vi.fn().mockResolvedValue(undefined);
  const status = vi.fn().mockResolvedValue({ isStale: false });
  const forceStale = vi.fn().mockResolvedValue(undefined);
  @Module({
    controllers: [AttendanceController],
    providers: [
      { provide: DiscountEngine, useValue: { calcularDescuentoDocente: discount } },
      { provide: PermissionsService, useValue: { registrarPermiso: register, justificarOmision: justify } },
      { provide: ReplicaService, useValue: { syncFromDirectory: sync, checkStaleness: status, setArtificialStaleOffset: forceStale } },
    ],
  })
  class TestModule {}
  function bearer(sub: number, rol: string, ieScope: string | null) {
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const unsigned = `${encode({ alg: "HS256" })}.${encode({ sub, rol, ieScope, exp: Math.floor(Date.now() / 1000) + 60 })}`;
    return `Bearer ${unsigned}.${createHmac("sha256", secret).update(unsigned).digest("base64url")}`;
  }
  const app = await NestFactory.create(TestModule, { logger: false, abortOnError: false });
  try {
    await app.listen(0, "127.0.0.1");
    const base = `${await app.getUrl()}/api/v1`;
    const own = bearer(1, "DIRECTOR_IE", "IE-001");
    const other = bearer(2, "DIRECTOR_IE", "IE-002");
    const staff = bearer(3, "ESPECIALISTA_UGEL", null);
    const admin = bearer(4, "ADMINISTRADOR", null);
    const request = (path: string, token?: string, body?: object) => fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...(token ? { Authorization: token } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const routes: [string, object?][] = [
      ["/incidences/IE-001/2026-11-19"],
      ["/discounts/IE-001/2026-11/D-001"],
      ["/permissions", { ieId: "IE-001", docentePin: "D-001" }],
      ["/justifications", { ieId: "IE-001", docentePin: "D-001" }],
    ];
    for (const [path, body] of routes) {
      expect((await request(path, undefined, body)).status).toBe(401);
      expect((await request(path, other, body)).status).toBe(403);
    }
    expect((await request("/permissions", own, {})).status).toBe(400);
    expect(dataCalls()).toHaveLength(0);
    for (const operation of [discount, register, justify]) expect(operation).not.toHaveBeenCalled();

    for (const token of [own, staff]) {
      for (const [path, body] of routes) {
        const response = await request(path, token, body);
        expect(response.status).toBe(body ? 201 : 200);
        expect(response.headers.get("cache-control")).toBe("no-store");
      }
    }
    expect(dataCalls()).toHaveLength(2);
    expect(discount).toHaveBeenCalledTimes(2);
    expect(register).toHaveBeenCalledTimes(2);
    expect(justify).toHaveBeenCalledTimes(2);

    const roster = "/replica/docentes/IE-001";
    expect((await request(roster)).status).toBe(401);
    // Replica roster: director of the IE, UGEL staff and admin (decision 2026-11-30); other IE denied.
    expect((await request(roster, other)).status).toBe(403);
    for (const token of [own, staff, admin]) {
      const response = await request(roster, token);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(dataCalls().at(-1)?.[0]).not.toMatch(/\bdni\b|\bconsentimiento\b/i);
    }

    // Sync: UGEL staff and admin; replica status stays ADMINISTRADOR only.
    expect((await request("/replica/status")).status).toBe(401);
    expect((await request("/replica/sync", own, {})).status).toBe(403);
    expect(sync).not.toHaveBeenCalled();
    expect((await request("/replica/status", staff)).status).toBe(403);
    expect((await request("/replica/sync", staff, {})).status).toBe(201);
    expect(sync).toHaveBeenCalledTimes(1);
    expect((await request("/replica/status", admin)).status).toBe(200);
    expect((await request("/replica/sync", admin, {})).status).toBe(201);
    expect(sync).toHaveBeenCalledTimes(2);

    vi.stubEnv("ENABLE_TEST_HOOKS", undefined);
    expect((await request("/replica/force-stale", admin, { hours: 25 })).status).toBe(404);
    vi.stubEnv("ENABLE_TEST_HOOKS", "true");
    vi.stubEnv("NODE_ENV", "production");
    expect((await request("/replica/force-stale", admin, { hours: 25 })).status).toBe(404);
    vi.stubEnv("NODE_ENV", "test");
    expect((await request("/replica/force-stale", own, { hours: 25 })).status).toBe(403);
    expect((await request("/replica/force-stale", staff, { hours: 25 })).status).toBe(403);
    expect(forceStale).not.toHaveBeenCalled();
    expect((await request("/replica/force-stale", admin, { hours: 25 })).status).toBe(201);
    expect(forceStale).toHaveBeenCalledOnce();
    expect(forceStale).toHaveBeenCalledWith(25);
  } finally {
    await app.close();
  }
});
