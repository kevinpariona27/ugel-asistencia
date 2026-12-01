import "reflect-metadata";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterEach, expect, it, vi } from "vitest";
import { InternalSyncController } from "../src/internal-sync.controller";
import {
  ConsentServiceTokenGuard,
  DeviceServiceTokenGuard,
  ReplicaServiceTokenGuard,
} from "../src/service-token.guard";
import { ensureSchema, type Queryable } from "../src/db";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../src/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/db")>()),
  getPool: () => ({ query }),
}));
afterEach(() => {
  vi.unstubAllEnvs();
  query.mockReset();
});

it("exports the device catalog only with the dedicated device token", async () => {
  @Module({
    controllers: [InternalSyncController],
    providers: [ReplicaServiceTokenGuard, DeviceServiceTokenGuard, ConsentServiceTokenGuard],
  })
  class TestModule {}
  const app = await NestFactory.create(TestModule, { logger: false, abortOnError: false });
  try {
    await app.listen(0, "127.0.0.1");
    const url = `${await app.getUrl()}/api/v1/internal/devices/export`;
    const deviceToken = "d".repeat(43);
    const call = (token?: string) => fetch(url, { headers: token ? { "x-service-token": token } : {} });
    vi.stubEnv("CONSENT_SERVICE_TOKEN", "c".repeat(43));
    vi.stubEnv("REPLICA_SERVICE_TOKEN", "r".repeat(43));
    vi.stubEnv("DEVICE_SERVICE_TOKEN", deviceToken);
    expect((await call()).status).toBe(401);
    expect((await call("r".repeat(43))).status).toBe(401);
    expect((await call("c".repeat(43))).status).toBe(401);
    expect(query).not.toHaveBeenCalled();

    const rows = Array.from({ length: 93 }, (_, i) => ({
      serial: `SIM-${String(i + 1).padStart(4, "0")}`,
      ieCodigo: `IE-${String(i + 1).padStart(3, "0")}`,
      estado: "OPERATIVO",
    }));
    query.mockResolvedValueOnce({ rows });
    const response = await call(deviceToken);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = (await response.json()) as typeof rows;
    expect(body).toHaveLength(93);
    expect(body[0]).toEqual({ serial: "SIM-0001", ieCodigo: "IE-001", estado: "OPERATIVO" });
    expect(String(query.mock.calls[0][0])).toContain("FROM dispositivos");

    // The device token must not open the replica export either.
    const replica = await fetch(`${await app.getUrl()}/api/v1/internal/replica/export`, {
      headers: { "x-service-token": deviceToken },
    });
    expect(replica.status).toBe(401);
  } finally {
    await app.close();
  }
});

it("seeds the 93 synthetic devices SIM-0001..SIM-0093 idempotently, mapped to IE-001..IE-093", async () => {
  const statements: string[] = [];
  const database: Queryable = {
    async query(statement: string): Promise<void> {
      statements.push(statement);
    },
  };
  await ensureSchema(database);
  const sql = statements.join("\n");
  const deviceSeed = sql.slice(sql.indexOf("INSERT INTO dispositivos"));
  expect(deviceSeed).toContain("generate_series(1, 93)");
  expect(deviceSeed).toContain("'SIM-' || lpad(n::text, 4, '0')");
  expect(deviceSeed).toContain("'IE-' || lpad(n::text, 3, '0')");
  expect(deviceSeed).toContain("ON CONFLICT (serial) DO NOTHING");
  expect(sql).toContain("INSERT INTO ii_ee");
  expect(sql).toMatch(/generate_series\(6, 93\)/);
});
