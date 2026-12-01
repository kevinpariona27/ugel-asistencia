import "reflect-metadata";
import { createHmac } from "node:crypto";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterEach, expect, it, vi } from "vitest";
import { AuthService } from "../src/auth.service";
import { CatalogController } from "../src/app.module";
import { MasterPublisherService } from "../src/publisher.service";
import { RbacGuard } from "../src/rbac.guard";

// specs/006 SR-5: a teacher reads no catalog (other teachers' personal data); staff keep their access.
const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../src/db", () => ({ getPool: () => ({ query }) }));
afterEach(() => vi.unstubAllEnvs());

it("denies the catalog and teacher-link routes to DOCENTE while staff keep reading", async () => {
  const secret = "synthetic-staff-key-for-catalog-tests";
  vi.stubEnv("JWT_SECRET", secret);
  query.mockResolvedValue({ rows: [] });
  @Module({
    controllers: [CatalogController],
    providers: [AuthService, RbacGuard, { provide: MasterPublisherService, useValue: { publishMasterDataChanged: vi.fn() } }],
  })
  class TestModule {}
  const app = await NestFactory.create(TestModule, { logger: false, abortOnError: false });
  const sign = (role: string, ieScope: string | null, docente: string | null = null) => {
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const unsigned = `${encode({ alg: "HS256" })}.${encode({ sub: 1, rol: role, ieScope, docente, exp: Math.floor(Date.now() / 1000) + 60 })}`;
    return `Bearer ${unsigned}.${createHmac("sha256", secret).update(unsigned).digest("base64url")}`;
  };
  try {
    await app.listen(0, "127.0.0.1");
    const base = `${await app.getUrl()}/api/v1`;
    const request = (path: string, token: string, method = "GET") => fetch(base + path, { method, headers: { Authorization: token } });
    const teacher = sign("DOCENTE", "IE-001", "D-001");
    const dataCalls = () => query.mock.calls.filter(([sql]) => !String(sql).includes("auditoria_accesos"));
    for (const path of ["/ie", "/ie/IE-001/docentes", "/ie/IE-002/docentes", "/audit/logs"]) {
      expect((await request(path, teacher)).status).toBe(403);
    }
    expect((await request("/users/5/teacher", teacher, "PUT")).status).toBe(403);
    expect(dataCalls()).toEqual([]);

    expect((await request("/ie", sign("ESPECIALISTA_UGEL", null))).status).toBe(200);
    expect((await request("/ie/IE-001/docentes", sign("DIRECTOR_IE", "IE-001"))).status).toBe(200);
    expect((await request("/ie/IE-002/docentes", sign("DIRECTOR_IE", "IE-001"))).status).toBe(403);
  } finally {
    await app.close();
  }
});
