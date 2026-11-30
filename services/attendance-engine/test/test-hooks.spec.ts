import "reflect-metadata";
import { createHmac } from "node:crypto";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterEach, expect, it, vi } from "vitest";
import { AttendanceController } from "../src/attendance.controller";
import { DiscountEngine } from "../src/discount-engine";
import { PermissionsService } from "../src/permissions.service";
import { ReplicaService } from "../src/replica.service";

vi.mock("../src/db", () => ({ getPool: () => ({ query: vi.fn() }) }));
afterEach(() => vi.unstubAllEnvs());

it("hides POST /replica/force-stale unless ENABLE_TEST_HOOKS=true", async () => {
  const secret = "synthetic-session-secret-for-hook-tests";
  vi.stubEnv("JWT_SECRET", secret);
  vi.stubEnv("ENABLE_TEST_HOOKS", undefined);
  const forceStale = vi.fn().mockResolvedValue(undefined);
  @Module({
    controllers: [AttendanceController],
    providers: [
      { provide: DiscountEngine, useValue: {} },
      { provide: PermissionsService, useValue: {} },
      { provide: ReplicaService, useValue: { checkStaleness: vi.fn().mockResolvedValue({}), setArtificialStaleOffset: forceStale } },
    ],
  })
  class TestModule {}
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${encode({ alg: "HS256" })}.${encode({ sub: 3, rol: "ESPECIALISTA_UGEL", ieScope: null, exp: Math.floor(Date.now() / 1000) + 60 })}`;
  const staff = `Bearer ${unsigned}.${createHmac("sha256", secret).update(unsigned).digest("base64url")}`;
  const app = await NestFactory.create(TestModule, { logger: false, abortOnError: false });
  try {
    await app.listen(0, "127.0.0.1");
    const call = async () => fetch(`${await app.getUrl()}/api/v1/replica/force-stale`, {
      method: "POST",
      headers: { Authorization: staff, "Content-Type": "application/json" },
      body: JSON.stringify({ hours: 25 }),
    });
    vi.stubEnv("ENABLE_TEST_HOOKS", undefined);
    expect((await call()).status).toBe(404);
    vi.stubEnv("ENABLE_TEST_HOOKS", "false");
    expect((await call()).status).toBe(404);
    expect(forceStale).not.toHaveBeenCalled();
    vi.stubEnv("ENABLE_TEST_HOOKS", "true");
    expect((await call()).status).toBe(201);
    expect(forceStale).toHaveBeenCalledWith(25);
  } finally {
    await app.close();
  }
});
