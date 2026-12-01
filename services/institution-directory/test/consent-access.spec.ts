import "reflect-metadata";
import { createHmac } from "node:crypto";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterEach, expect, it, vi } from "vitest";
import { AuthService } from "../src/auth.service";
import { ConsentController, ConsentLookupController } from "../src/consent.controller";
import { MasterPublisherService } from "../src/publisher.service";
import { RbacGuard } from "../src/rbac.guard";
import { ConsentServiceTokenGuard } from "../src/service-token.guard";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../src/db", () => ({
  getPool: () => ({ query }),
  LEGAL_CONSENT_TEXT_LEY_29733: "Synthetic fixture",
}));
afterEach(() => vi.unstubAllEnvs());

it("separates service lookups from staff changes over HTTP", async () => {
  const serviceToken = "a".repeat(43);
  const replicaToken = "r".repeat(43);
  const signingSecret = "synthetic-staff-key-for-testing-only";
  vi.stubEnv("CONSENT_SERVICE_TOKEN", serviceToken);
  vi.stubEnv("REPLICA_SERVICE_TOKEN", replicaToken);
  vi.stubEnv("JWT_SECRET", signingSecret);
  const publish = vi.fn().mockResolvedValue(undefined);
  @Module({
    controllers: [ConsentController, ConsentLookupController],
    providers: [
      AuthService,
      RbacGuard,
      ConsentServiceTokenGuard,
      { provide: MasterPublisherService, useValue: { publishMasterDataChanged: publish } },
    ],
  })
  class TestModule {}
  const app = await NestFactory.create(TestModule, { logger: false, abortOnError: false });
  const sign = (role: string, ieScope: string | null) => {
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const unsigned = `${encode({ alg: "HS256" })}.${encode({ sub: 1, rol: role, ieScope, exp: Math.floor(Date.now() / 1000) + 60 })}`;
    return `${unsigned}.${createHmac("sha256", signingSecret).update(unsigned).digest("base64url")}`;
  };
  try {
    await app.listen(0, "127.0.0.1");
    const base = `${await app.getUrl()}/api/v1`;
    const asBearer = (token?: string) => (token ? { Authorization: `Bearer ${token}` } : {});
    const asService = (token?: string) => (token ? { "x-service-token": token } : {});
    const request = (path: string, headers: Record<string, string> = {}, method = "GET") =>
      fetch(base + path, { method, headers });
    const staff = sign("ESPECIALISTA_UGEL", null);
    expect((await request("/internal/consent/IE-001/D-001")).status).toBe(401);
    expect((await request("/internal/consent/IE-001/D-001", asBearer(staff))).status).toBe(401);
    expect((await request("/internal/consent/IE-001/D-001", asService(replicaToken))).status).toBe(401);
    expect((await request("/consent/D-001")).status).toBe(401);
    expect((await request("/consent/D-001", asService(replicaToken))).status).toBe(401);
    expect((await request("/consent/D-001/grant", asService(serviceToken), "POST")).status).toBe(401);
    expect((await request("/consent/D-001/revoke", asBearer(sign("DOCENTE", "IE-001")), "POST")).status).toBe(403);
    expect(query.mock.calls.filter(([sql]) => !String(sql).includes("auditoria_accesos"))).toEqual([]);
    expect(publish).not.toHaveBeenCalled();

    query.mockResolvedValueOnce({ rows: [{ "?column?": 1 }] }).mockResolvedValueOnce({ rows: [] });
    const allowed = await request("/internal/consent/IE-001/D-001", asService(serviceToken));
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("cache-control")).toBe("no-store");
    expect(await allowed.json()).toEqual({ otorgado: true });
    const unknown = await request("/internal/consent/IE-002/D-001", asService(serviceToken));
    expect(await unknown.json()).toEqual({ otorgado: false });
    expect(query).toHaveBeenCalledWith(expect.stringContaining("d.ie_codigo = $2"), ["D-001", "IE-002"]);

    query.mockReset();
    query.mockImplementation(async (sql: string) => ({
      rows: String(sql).includes("FROM docentes") ? [{ codigo: "D-001", ie_codigo: "IE-001" }] : [],
    }));
    const revoked = await request("/consent/D-001/revoke", asBearer(staff), "POST");
    expect(revoked.status).toBe(201);
    expect(publish).toHaveBeenCalledTimes(1);
  } finally {
    await app.close();
  }
});
