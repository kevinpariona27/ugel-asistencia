import "reflect-metadata";
import { createHmac } from "node:crypto";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterEach, expect, it, vi } from "vitest";
import { ConsentController, ConsentLookupController } from "../src/consent.controller";
import { MasterPublisherService } from "../src/publisher.service";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../src/db", () => ({
  getPool: () => ({ query }),
  LEGAL_CONSENT_TEXT_LEY_29733: "Synthetic fixture",
}));
afterEach(() => vi.unstubAllEnvs());

it("separates service lookups from staff changes over HTTP", async () => {
  const serviceToken = "a".repeat(43);
  const signingSecret = "synthetic-staff-key-for-testing-only";
  vi.stubEnv("CONSENT_SERVICE_TOKEN", serviceToken);
  vi.stubEnv("JWT_SECRET", signingSecret);
  const publish = vi.fn().mockResolvedValue(undefined);
  @Module({
    controllers: [ConsentController, ConsentLookupController],
    providers: [{ provide: MasterPublisherService, useValue: { publishMasterDataChanged: publish } }],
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
    const request = (path: string, token?: string, method = "GET") =>
      fetch(base + path, { method, headers: token ? { Authorization: `Bearer ${token}` } : {} });
    const staff = sign("ESPECIALISTA_UGEL", null);
    expect((await request("/internal/consent/IE-001/D-001")).status).toBe(401);
    expect((await request("/internal/consent/IE-001/D-001", staff)).status).toBe(401);
    expect((await request("/consent/D-001")).status).toBe(401);
    expect((await request("/consent/D-001/grant", serviceToken, "POST")).status).toBe(401);
    expect((await request("/consent/D-001/revoke", sign("DIRECTOR_IE", "IE-001"), "POST")).status).toBe(403);
    expect(query).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();

    query.mockResolvedValueOnce({ rows: [{ "?column?": 1 }] }).mockResolvedValueOnce({ rows: [] });
    const allowed = await request("/internal/consent/IE-001/D-001", serviceToken);
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("cache-control")).toBe("no-store");
    expect(await allowed.json()).toEqual({ otorgado: true });
    const unknown = await request("/internal/consent/IE-002/D-001", serviceToken);
    expect(await unknown.json()).toEqual({ otorgado: false });
    expect(query).toHaveBeenNthCalledWith(2, expect.stringContaining("d.ie_codigo = $2"), ["D-001", "IE-002"]);

    query.mockResolvedValueOnce({ rows: [] });
    expect((await request("/consent/D-001/revoke", staff, "POST")).status).toBe(201);
    expect(publish).toHaveBeenCalledTimes(1);
  } finally {
    await app.close();
  }
});
