import "reflect-metadata";
import { createHmac } from "node:crypto";
import { BadRequestException, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AttendanceController } from "../src/attendance.controller";
import { DiscountEngine } from "../src/discount-engine";
import { PermissionsService } from "../src/permissions.service";
import { ReplicaService } from "../src/replica.service";

vi.mock("../src/db", () => ({ getPool: () => ({ query: vi.fn().mockResolvedValue({ rows: [] }) }) }));

const secret = "synthetic-session-secret-for-closing-tests";
beforeEach(() => vi.stubEnv("JWT_SECRET", secret));
afterEach(() => vi.unstubAllEnvs());

function bearer(sub: number, rol: string, ieScope: string | null) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${encode({ alg: "HS256" })}.${encode({ sub, rol, ieScope, exp: Math.floor(Date.now() / 1000) + 60 })}`;
  return `Bearer ${unsigned}.${createHmac("sha256", secret).update(unsigned).digest("base64url")}`;
}

describe("monthly closing queries (specs/003 SR-5)", () => {
  it("lists the month's incidences with their justification and separates no data from no incidences", async () => {
    const query = vi.fn(async (sql: string) => {
      if (/FROM consolidaciones_diarias/.test(sql)) return { rows: [{ dias: "3" }] };
      return {
        rows: [
          { id: "11", docente_pin: "D-001", fecha: "2026-11-19", tipo: "FALTA_INJUSTIFICADA", minutos_tardanza: 0, estado: "PENDIENTE", observacion: null, justificacion_id: "7", justificacion_estado: "PENDIENTE", justificacion_motivo: "Cita médica", justificacion_solicitada_at: new Date("2026-11-20T10:00:00Z") },
          { id: "12", docente_pin: "D-002", fecha: "2026-11-20", tipo: "TARDANZA", minutos_tardanza: 12, estado: "JUSTIFICADA", observacion: "ok", justificacion_id: null, justificacion_estado: null, justificacion_motivo: null, justificacion_solicitada_at: null },
        ],
      };
    });
    const result = await new PermissionsService({ query } as any).incidenciasDelMes("IE-001", "2026-11");
    expect(query.mock.calls.every(([, params]) => (params as unknown[])[0] === "IE-001" && (params as unknown[])[1] === "2026-11")).toBe(true);
    expect(result).toMatchObject({ ieId: "IE-001", periodo: "2026-11", diasConDatos: 3, sinDatos: false, pendientes: 1 });
    expect(result.incidencias[0]).toEqual({
      id: 11, docentePin: "D-001", fecha: "2026-11-19", tipo: "FALTA_INJUSTIFICADA", minutosTardanza: 0, estado: "PENDIENTE", observacion: null,
      justificacion: { id: 7, estado: "PENDIENTE", motivo: "Cita médica", solicitadaAt: "2026-11-20T10:00:00.000Z" },
    });
    expect(result.incidencias[1].justificacion).toBeNull();

    const empty = await new PermissionsService({ query: vi.fn(async (sql: string) => ({ rows: /consolidaciones/.test(sql) ? [{ dias: "0" }] : [] })) } as any)
      .incidenciasDelMes("IE-002", "2026-11");
    expect(empty).toMatchObject({ diasConDatos: 0, sinDatos: true, pendientes: 0, incidencias: [] });
  });

  it("returns justifications with their decision history, oldest decision first", async () => {
    const query = vi.fn(async () => ({
      rows: [{
        id: "7", ie_id: "IE-001", docente_pin: "D-001", fecha: "2026-11-19", motivo: "Cita médica", estado: "APROBADO", solicitado_at: new Date("2026-11-20T10:00:00Z"),
        historial: [{ decision: "APROBADO", motivo: "Constancia válida", actorRol: "ESPECIALISTA_UGEL", decididoAt: "2026-11-21T09:00:00+00:00" }],
      }],
    }));
    const [row] = await new PermissionsService({ query } as any).justificacionesDelMes("IE-001", "2026-11");
    expect(row).toEqual({
      id: 7, ieId: "IE-001", docentePin: "D-001", fecha: "2026-11-19", motivo: "Cita médica", estado: "APROBADO", solicitadaAt: "2026-11-20T10:00:00.000Z",
      historial: [{ decision: "APROBADO", motivo: "Constancia válida", actorRol: "ESPECIALISTA_UGEL", decididoAt: "2026-11-21T09:00:00+00:00" }],
    });
  });

  it("rejects malformed periods before querying", async () => {
    const query = vi.fn();
    const service = new PermissionsService({ query } as any);
    for (const bad of ["2026-13", "2026-1", "nov-2026", ""]) {
      await expect(service.incidenciasDelMes("IE-001", bad)).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.justificacionesPendientes(bad)).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(query).not.toHaveBeenCalled();
  });
});

describe("closing query routes enforce role and IE from the token (specs/003 SR-1)", () => {
  async function withApp(run: (call: (path: string, token?: string) => Promise<Response>, service: Record<string, any>) => Promise<void>) {
    const service = {
      incidenciasDelMes: vi.fn().mockResolvedValue({ incidencias: [] }),
      justificacionesDelMes: vi.fn().mockResolvedValue([]),
      justificacionesPendientes: vi.fn().mockResolvedValue([]),
    };
    @Module({
      controllers: [AttendanceController],
      providers: [
        { provide: DiscountEngine, useValue: {} },
        { provide: PermissionsService, useValue: service },
        { provide: ReplicaService, useValue: {} },
      ],
    })
    class TestModule {}
    const app = await NestFactory.create(TestModule, { logger: false, abortOnError: false });
    try {
      await app.listen(0, "127.0.0.1");
      const base = `${await app.getUrl()}/api/v1`;
      await run((path, token) => fetch(base + path, { headers: token ? { Authorization: token } : {} }), service);
    } finally {
      await app.close();
    }
  }

  it("lets a director read only their IE month and keeps the pending inbox for UGEL staff", async () => {
    await withApp(async (call, service) => {
      const own = bearer(3, "DIRECTOR_IE", "IE-001");
      const staff = bearer(2, "ESPECIALISTA_UGEL", null);
      for (const path of ["/incidences/IE-001/month/2026-11", "/justifications/IE-001/2026-11"]) {
        expect((await call(path)).status, path).toBe(401);
        expect((await call(path.replace("IE-001", "IE-002"), own)).status, path).toBe(403);
        const response = await call(path, own);
        expect(response.status, path).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect((await call(path, staff)).status, path).toBe(200);
      }
      expect((await call("/justifications/pending", own)).status).toBe(403);
      expect((await call("/justifications/pending?periodo=2026-11", staff)).status).toBe(200);
      expect(service.justificacionesPendientes).toHaveBeenCalledWith("2026-11");
      expect(service.incidenciasDelMes).not.toHaveBeenCalledWith("IE-002", expect.anything());
    });
  });
});
