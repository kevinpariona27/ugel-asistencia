import "reflect-metadata";
import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { WebSocket, WebSocketServer } from "ws";
import { flushAccessAudits } from "@ugel/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CacheController, DashboardController, handleUpgrade } from "../src/app";
import { CacheService } from "../src/cache.service";
import { ProjectionService } from "../src/projection.service";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../src/db", () => ({ getPool: () => ({ query }), ensureSchema: vi.fn() }));

const secret = "fixture-only-secret-with-more-than-32-bytes";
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

const admin = bearer(1, "ADMINISTRADOR", null);
const staff = bearer(2, "ESPECIALISTA_UGEL", null);
const director = bearer(3, "DIRECTOR_IE", "IE-001");

it("protects dashboards and cache operations by RBAC and audits decisions", async () => {
  @Module({
    controllers: [DashboardController, CacheController],
    providers: [{ provide: CacheService, useValue: { getOrFetch: (_: string, fetch: () => unknown) => fetch(), getStats: () => ({}), invalidateGranular: () => ({}) } }],
  })
  class TestModule {}
  const app = await NestFactory.create(TestModule, { logger: false, abortOnError: false });
  try {
    await app.listen(0, "127.0.0.1");
    const base = `${await app.getUrl()}/api/v1`;
    const call = (method: string, path: string, token?: string) => fetch(base + path, {
      method,
      headers: { ...(token ? { Authorization: token } : {}), "Content-Type": "application/json" },
      body: method === "POST" ? JSON.stringify({ ieId: "IE-001", date: "2026-11-19" }) : undefined,
    });
    for (const [method, path] of [["GET", "/dashboards/ugel"], ["GET", "/dashboards/ie/IE-001"], ["GET", "/cache/stats"], ["POST", "/cache/invalidate"]]) {
      expect((await call(method, path)).status, `${method} ${path} without token`).toBe(401);
    }
    expect((await call("GET", "/dashboards/ugel", director)).status).toBe(403);
    expect((await call("GET", "/dashboards/ie/IE-001", director)).status).toBe(200);
    expect((await call("GET", "/dashboards/ie/IE-002", director)).status).toBe(403);
    expect((await call("GET", "/dashboards/ugel", bearer(4, "RESPONSABLE_IE", "IE-001"))).status).toBe(403);
    expect((await call("GET", "/dashboards/ie/IE-009", staff)).status).toBe(200);
    expect((await call("GET", "/dashboards/ugel", staff)).status).toBe(200);
    expect((await call("GET", "/cache/stats", staff)).status).toBe(403);
    expect((await call("POST", "/cache/invalidate", staff)).status).toBe(403);
    expect((await call("POST", "/cache/invalidate", admin)).status).toBe(201);
    expect((await call("GET", "/cache/stats", admin)).status).toBe(200);

    // Denials are written before the response, without waiting for the batch.
    expect(audits().filter((row) => row[6] === false)).toHaveLength(9);
    await flushAccessAudits();
    const denials = audits().filter((row) => row[6] === false);
    expect(denials).toHaveLength(9);
    expect(denials[0]).toEqual([null, null, null, "GET", "/api/v1/dashboards/ugel", null, false, expect.any(String)]);
    expect(denials[5]).toEqual([3, null, "DIRECTOR_IE", "GET", "/api/v1/dashboards/ie/IE-002", "IE-002", false, expect.any(String)]);
    expect(audits().filter((row) => row[6] === true).map((row) => row[4])).toEqual([
      "/api/v1/dashboards/ie/IE-001", "/api/v1/dashboards/ie/IE-009", "/api/v1/dashboards/ugel",
    ]);
  } finally {
    await app.close();
  }
});

it("keeps the response status when the audit insert fails", async () => {
  @Module({ controllers: [CacheController], providers: [{ provide: CacheService, useValue: { getStats: () => ({}) } }] })
  class TestModule {}
  const app = await NestFactory.create(TestModule, { logger: false, abortOnError: false });
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await app.listen(0, "127.0.0.1");
    query.mockRejectedValue(new Error("audit table unavailable"));
    const url = `${await app.getUrl()}/api/v1/cache/stats`;
    expect((await fetch(url, { headers: { Authorization: staff } })).status).toBe(403);
    expect((await fetch(url)).status).toBe(401);
    expect((await fetch(url, { headers: { Authorization: admin } })).status).toBe(200);
    expect(log.mock.calls.filter(([line]) => String(line).includes("access_audit_failed"))).toHaveLength(2);
  } finally {
    log.mockRestore();
    await app.close();
  }
});

it("rejects websocket upgrades without a valid token and streams only the actor's scope", async () => {
  const wss = new WebSocketServer({ noServer: true });
  ProjectionService.attachWss(wss);
  const server: Server = createServer();
  server.on("upgrade", (req, socket, head) => void handleUpgrade(wss, req, socket, head));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws/attendance`;
  const rejected = (url: string, headers?: Record<string, string>) => new Promise<number>((resolve, reject) => {
    const socket = new WebSocket(url, { headers });
    socket.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    socket.on("open", () => reject(new Error("upgrade should have been rejected")));
    socket.on("error", () => {});
  });
  const connect = (url: string) => new Promise<{ socket: WebSocket; messages: string[] }>((resolve, reject) => {
    const socket = new WebSocket(url);
    const messages: string[] = [];
    socket.on("message", (data) => messages.push(String(data)));
    socket.on("open", () => resolve({ socket, messages }));
    socket.on("error", reject);
  });
  try {
    expect(await rejected(base)).toBe(401);
    expect(await rejected(`${base}?token=garbage`)).toBe(401);
    expect(await rejected(base, { Authorization: bearer(9, "DOCENTE", "IE-001") })).toBe(403);
    expect(audits().filter((row) => row[6] === false).every((row) => row[4] === "/ws/attendance")).toBe(true);
    expect(audits()).toHaveLength(3);

    const own = await connect(`${base}?token=${bearer(3, "DIRECTOR_IE", "IE-001").slice(7)}`);
    const all = await connect(`${base}?token=${staff.slice(7)}`);
    ProjectionService.broadcast({ type: "consolidated", payload: { ieId: "IE-002" } });
    ProjectionService.broadcast({ type: "consolidated", payload: { ieId: "IE-001" } });
    await vi.waitFor(() => expect(all.messages).toHaveLength(2));
    expect(own.messages).toHaveLength(1);
    expect(own.messages[0]).toContain("IE-001");
    own.socket.close();
    all.socket.close();
  } finally {
    wss.close();
    await new Promise((done) => server.close(done));
  }
});
