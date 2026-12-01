import "reflect-metadata";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterEach, expect, it, vi } from "vitest";
import { InternalSyncController } from "../src/internal-sync.controller";
import { ReplicaServiceTokenGuard } from "../src/service-token.guard";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../src/db", () => ({ getPool: () => ({ query }) }));
afterEach(() => vi.unstubAllEnvs());

it("exports replica data only with explicit service authentication", async () => {
  @Module({ controllers: [InternalSyncController], providers: [ReplicaServiceTokenGuard] })
  class TestModule {}
  const app = await NestFactory.create(TestModule, { logger: false, abortOnError: false });
  try {
    await app.listen(0, "127.0.0.1");
    const url = `${await app.getUrl()}/api/v1/internal/replica/export`;
    const serviceToken = "a".repeat(43);
    const call = (token?: string) => fetch(url, {
      headers: token ? { "x-service-token": token } : {},
    });
    vi.stubEnv("CONSENT_SERVICE_TOKEN", "c".repeat(43));
    vi.stubEnv("REPLICA_SERVICE_TOKEN", undefined);
    expect((await call(serviceToken)).status).toBe(500);
    vi.stubEnv("REPLICA_SERVICE_TOKEN", serviceToken);
    expect((await call()).status).toBe(401);
    expect((await call("b".repeat(43))).status).toBe(401);
    expect((await call("c".repeat(43))).status).toBe(401);
    expect(query).not.toHaveBeenCalled();
    query.mockResolvedValueOnce({ rows: [{ codigo: "IE-001" }] }).mockResolvedValueOnce({ rows: [] });
    const response = await call(serviceToken);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ ies: [{ codigo: "IE-001" }], docentes: [] });
  } finally {
    await app.close();
  }
});
