import "reflect-metadata";
import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { INestApplication } from "@nestjs/common";

const JWT_SECRET = "test-jwt-secret-0123456789abcdef0123456789";
const ALERTS_TOKEN = "test-alerts-token-0123456789abcdef01234567";
process.env.JWT_SECRET = JWT_SECRET;
process.env.ALERTS_SERVICE_TOKEN = ALERTS_TOKEN;

const query = vi.hoisted(() => vi.fn());
vi.mock("pg", () => ({ Pool: vi.fn(() => ({ query })) }));
process.env.DATABASE_URL = "postgres://u:p@localhost:5432/notif";

vi.mock("../src/consumer.service", () => ({
  NotifConsumer: class {
    published: unknown[] = [];
    async publishAlert(a: unknown) {
      this.published.push(a);
    }
  },
}));

const { NestFactory } = await import("@nestjs/core");
const { AppModule } = await import("../src/app.module");

function token(rol: string, ieScope: string | null) {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = b64({ alg: "HS256", typ: "JWT" });
  const body = b64({ sub: 7, rol, ieScope, docente: rol === "DOCENTE" ? "D-001" : null, exp: Math.floor(Date.now() / 1000) + 3600 });
  const sig = createHmac("sha256", JWT_SECRET).update(`${head}.${body}`).digest("base64url");
  return `Bearer ${head}.${body}.${sig}`;
}

let app: INestApplication;
let baseUrl: string;

beforeAll(async () => {
  query.mockResolvedValue({ rows: [] });
  app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0, "127.0.0.1");
  baseUrl = await app.getUrl();
});
afterAll(async () => {
  await app.close();
});

const call = (method: string, path: string, headers: Record<string, string> = {}, json?: unknown) =>
  fetch(`${baseUrl}${path}`, {
    method,
    headers: { ...(json ? { "content-type": "application/json" } : {}), ...headers },
    body: json ? JSON.stringify(json) : undefined,
  });

const inbox: Array<[string, string]> = [
  ["GET", "/api/v1/notifications"],
  ["GET", "/api/v1/notifications/unread-count"],
  ["POST", "/api/v1/notifications/ack/1"],
  ["DELETE", "/api/v1/notifications/clear"],
];

describe("notification-hub authentication (SR-1, SR-9)", () => {
  it.each(inbox)("%s %s returns 401 without a token", async (method, path) => {
    expect((await call(method, path)).status).toBe(401);
  });

  it.each(inbox)("%s %s returns 403 for DOCENTE and IE-scoped roles", async (method, path) => {
    expect((await call(method, path, { authorization: token("DOCENTE", "IE-001") })).status).toBe(403);
    expect((await call(method, path, { authorization: token("DIRECTOR_IE", "IE-001") })).status).toBe(403);
  });

  it("allows UGEL-wide roles to read the inbox and only ADMINISTRADOR to clear it", async () => {
    expect((await call("GET", "/api/v1/notifications", { authorization: token("ESPECIALISTA_UGEL", null) })).status).toBe(200);
    expect((await call("GET", "/api/v1/notifications/unread-count", { authorization: token("ADMINISTRADOR", null) })).status).toBe(200);
    expect((await call("DELETE", "/api/v1/notifications/clear", { authorization: token("ESPECIALISTA_UGEL", null) })).status).toBe(403);
    expect((await call("DELETE", "/api/v1/notifications/clear", { authorization: token("ADMINISTRADOR", null) })).status).toBe(200);
  });

  it("POST alerts: ADMINISTRADOR or a matching service token only", async () => {
    const body = { tipo: "ServiceDown", mensaje: "db down" };
    const url = "/api/v1/notifications/alerts";
    expect((await call("POST", url, {}, body)).status).toBe(401);
    expect((await call("POST", url, { authorization: token("ESPECIALISTA_UGEL", null) }, body)).status).toBe(403);
    expect((await call("POST", url, { "x-service-token": "wrong-token-0123456789abcdef0123456789" }, body)).status).toBe(401);
    expect((await call("POST", url, { "x-service-token": ALERTS_TOKEN }, body)).status).toBe(201);
    expect((await call("POST", url, { authorization: token("ADMINISTRADOR", null) }, body)).status).toBe(201);
  });

  it("audits denied attempts durably with the directory audit columns", async () => {
    query.mockClear();
    await call("GET", "/api/v1/notifications", { authorization: token("DOCENTE", "IE-001") });
    await call("GET", "/api/v1/notifications");
    const insertCalls = () => query.mock.calls.filter((c) => String(c[0]).includes("INSERT INTO auditoria_accesos"));
    await vi.waitFor(() => expect(insertCalls()).toHaveLength(2));
    const inserts = insertCalls();
    expect(inserts[0][1]).toEqual([7, null, "DOCENTE", expect.any(String), "notifications", "IE-001", false, "role_or_ie_not_allowed"]);
    expect(inserts[1][1].slice(0, 3)).toEqual([null, null, null]);
  });

  it("never fails the request when the audit write fails", async () => {
    query.mockRejectedValueOnce(new Error("db down"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await call("GET", "/api/v1/notifications")).status).toBe(401);
    await vi.waitFor(() => expect(err).toHaveBeenCalled());
    err.mockRestore();
  });

  it("keeps /health public", async () => {
    expect((await call("GET", "/health")).status).toBe(200);
  });
});
