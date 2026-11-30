import { vi } from "vitest";
vi.mock("../src/db", () => ({ getPool: () => ({ query: vi.fn().mockResolvedValue({ rows: [] }) }) }));
import { createHmac } from "node:crypto";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { expect, it } from "vitest";
import { ReportController } from "../src/app";
import { CacheService } from "../src/cache.service";
import { FormatsGenerator } from "../src/format-generator";
import { ExportService } from "../src/export.service";

it("serves monthly reports only to the authenticated institution or UGEL staff", async () => {
  const secret = "fixture-only-secret-with-more-than-32-bytes";
  vi.stubEnv("JWT_SECRET", secret);
  const generateFormato01 = vi.fn().mockResolvedValue({ ieId: "IE-001" });
  @Module({
    controllers: [ReportController],
    providers: [
      { provide: FormatsGenerator, useValue: { generateFormato01 } },
      { provide: ExportService, useValue: {} },
      { provide: CacheService, useValue: { get: () => undefined, set: vi.fn() } },
    ],
  })
  class TestModule {}
  const app = await NestFactory.create(TestModule, { logger: false, abortOnError: false });
  function authorization(rol: string, ieScope: string | null) {
    const h = Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url");
    const b = Buffer.from(JSON.stringify({ sub: 1, rol, ieScope, exp: Math.floor(Date.now() / 1000) + 60 })).toString("base64url");
    return `Bearer ${h}.${b}.${createHmac("sha256", secret).update(`${h}.${b}`).digest("base64url")}`;
  }
  try {
    await app.listen(0, "127.0.0.1");
    const base = `${await app.getUrl()}/api/v1/reports`;
    const url = `${base}/IE-001/2026-11/format01`;
    expect((await fetch(url)).status).toBe(401);
    expect((await fetch(url, { headers: { authorization: authorization("DIRECTOR_IE", "IE-002") } })).status).toBe(403);
    expect((await fetch(`${base}/checksum/fixture`, { headers: { authorization: authorization("DIRECTOR_IE", "IE-001") } })).status).toBe(403);
    expect(generateFormato01).not.toHaveBeenCalled();
    for (const token of [authorization("DIRECTOR_IE", "IE-001"), authorization("ESPECIALISTA_UGEL", null)]) {
      const response = await fetch(url, { headers: { authorization: token } });
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ ieId: "IE-001" });
    }
  } finally {
    await app.close();
    vi.unstubAllEnvs();
  }
});
