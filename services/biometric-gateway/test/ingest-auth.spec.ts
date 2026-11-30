import "reflect-metadata";
import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { INestApplication } from "@nestjs/common";

const JWT_SECRET = "test-jwt-secret-0123456789abcdef0123456789";
process.env.JWT_SECRET = JWT_SECRET;

const audits = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock("../src/db", () => ({
  recordAccessAudit: async (e: Record<string, unknown>) => { audits.push(e); },
  quarantineRaw: async () => 1,
  getQuarantined: async () => [{ id: 1, reason: "malformed_batch_payload" }],
}));

const { NestFactory } = await import("@nestjs/core");
const { Module, Controller, Get } = await import("@nestjs/common");
const { IngestController } = await import("../src/ingest.controller");
const { PublisherService } = await import("../src/publisher.service");
const { IdempotencyService } = await import("../src/idempotency.service");
const { ConsentGateService } = await import("../src/consent-gate.service");
const { DeviceRegistryService } = await import("../src/device-registry.service");

@Controller()
class HealthController {
  @Get("health")
  health() {
    return { status: "ok" };
  }
}

@Module({
  controllers: [HealthController, IngestController],
  providers: [
    { provide: PublisherService, useValue: {} },
    { provide: IdempotencyService, useValue: {} },
    { provide: ConsentGateService, useValue: {} },
    { provide: DeviceRegistryService, useValue: {} },
  ],
})
class TestModule {}

function token(rol: string, ieScope: string | null, expOffset = 3600) {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = b64({ alg: "HS256", typ: "JWT" });
  const body = b64({ sub: 7, rol, ieScope, exp: Math.floor(Date.now() / 1000) + expOffset });
  const sig = createHmac("sha256", JWT_SECRET).update(`${head}.${body}`).digest("base64url");
  return `Bearer ${head}.${body}.${sig}`;
}

let app: INestApplication;
let baseUrl: string;

beforeAll(async () => {
  app = await NestFactory.create(TestModule, { logger: false });
  await app.listen(0, "127.0.0.1");
  baseUrl = await app.getUrl();
});
afterAll(async () => {
  await app.close();
});

const get = (path: string, authorization?: string) =>
  fetch(`${baseUrl}${path}`, { headers: authorization ? { authorization } : {} });

describe("gateway quarantine authentication (SR-1, SR-9)", () => {
  it("returns 401 without a token and with an expired token", async () => {
    expect((await get("/api/v1/ingest/quarantine")).status).toBe(401);
    expect((await get("/api/v1/ingest/quarantine", token("ADMINISTRADOR", null, -10))).status).toBe(401);
  });

  it("returns 403 for roles outside OPERACION, including IE-scoped ones", async () => {
    expect((await get("/api/v1/ingest/quarantine", token("DIRECTOR_IE", "IE-001"))).status).toBe(403);
    expect((await get("/api/v1/ingest/quarantine", token("ESPECIALISTA_UGEL", null))).status).toBe(403);
  });

  it("returns 200 for ADMINISTRADOR", async () => {
    const res = await get("/api/v1/ingest/quarantine", token("ADMINISTRADOR", null));
    expect(res.status).toBe(200);
    expect(await res.json()).toHaveLength(1);
  });

  it("logs denied attempts", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await get("/api/v1/ingest/quarantine", token("DIRECTOR_IE", "IE-001"));
    expect(warn.mock.calls.some((c) => String(c[0]).includes("access_denied"))).toBe(true);
    warn.mockRestore();
  });

  it("persists denied and granted quarantine reads in the audit table", async () => {
    audits.length = 0;
    await get("/api/v1/ingest/quarantine", token("DIRECTOR_IE", "IE-001"));
    await get("/api/v1/ingest/quarantine");
    await get("/api/v1/ingest/quarantine", token("ADMINISTRADOR", null));
    expect(audits.map((a) => [a.granted, a.reason])).toEqual([
      [false, "role_or_ie_not_allowed"],
      [false, "invalid_or_missing_token"],
      [true, null],
    ]);
  });

  it("keeps /health public", async () => {
    expect((await get("/health")).status).toBe(200);
  });
});
