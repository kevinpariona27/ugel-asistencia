import { describe, expect, it, vi, beforeEach } from "vitest";
import { ForbiddenException, ConflictException, NotFoundException } from "@nestjs/common";
import { PermissionsService } from "../src/permissions.service";
import { DiscountEngine } from "../src/discount-engine";

describe("T4 Reconciliation: Incidence Resolution and Monthly Consolidation", () => {
  let permissionsService: PermissionsService;
  let discountEngine: DiscountEngine;
  let mockPool: any;

  beforeEach(() => {
    vi.restoreAllMocks();
    mockPool = {
      query: vi.fn(),
      // Decisions run in a transaction; the client shares the same SQL stub as the pool.
      connect: async () => ({ query: (sql: string, params: any[]) => mockPool.query(sql, params), release: () => {} }),
    };
    permissionsService = new PermissionsService(mockPool as any);
    discountEngine = new DiscountEngine(mockPool as any);
  });

  it("reconciles consolidation when Personal resolves an incidence from PENDIENTE to APROBADO (S4, S5)", async () => {
    // 1. Initial State: 1 falta injustificada pendiente
    let incidenciaEstado = "PENDIENTE";
    let solicitudEstado = "PENDIENTE";

    mockPool.query.mockImplementation((sql: string, params: any[]) => {
      // Docente skeleton
      if (sql.includes("FROM docentes_skeleton")) {
        return Promise.resolve({ rows: [{ remuneracion: 3100.0 }] });
      }
      // Jornadas
      if (sql.includes("FROM jornadas_laborales")) {
        return Promise.resolve({ rows: [{ horas_jornada_diaria: 6 }] });
      }
      // Incidencias query
      if (sql.includes("FROM incidencias") && sql.includes("estado != 'JUSTIFICADA'")) {
        if (incidenciaEstado === "JUSTIFICADA") {
          return Promise.resolve({ rows: [] });
        }
        return Promise.resolve({
          rows: [{ tipo: "FALTA_INJUSTIFICADA", minutos_tardanza: 0, estado: "PENDIENTE" }],
        });
      }
      // Permisos particulares
      if (sql.includes("FROM permisos_justificaciones") && sql.includes("tipo = 'PERMISO_SIN_GOCE'")) {
        return Promise.resolve({ rows: [] });
      }
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) return Promise.resolve({ rows: [] });
      // Locked read of the request
      if (sql.includes("FROM permisos_justificaciones") && sql.includes("FOR UPDATE")) {
        return Promise.resolve({
          rows: [{ id: 42, ie_id: "IE-001", docente_pin: "D-001", tipo: "JUSTIFICACION_OMISION", fecha_inicio: "2026-11-19", estado: solicitudEstado }],
        });
      }
      // Update permisos_justificaciones
      if (sql.includes("UPDATE permisos_justificaciones")) {
        solicitudEstado = params[0];
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      if (sql.includes("INSERT INTO decisiones_solicitud")) {
        return Promise.resolve({ rows: [{ id: 1, decision: params[1], motivo: params[2], actor_id: params[3], actor_rol: params[4], decidido_at: new Date() }] });
      }
      if (sql.includes("INSERT INTO outbox")) return Promise.resolve({ rows: [{ id: 1 }] });
      // Update incidencias
      if (sql.includes("UPDATE incidencias")) {
        incidenciaEstado = "JUSTIFICADA";
        return Promise.resolve({ rows: [{ id: 11, fecha: "2026-11-19" }], rowCount: 1 });
      }
      return Promise.resolve({ rows: [] });
    });

    // Step A: Calculate discount BEFORE resolution
    const beforeDiscount = await discountEngine.calcularDescuentoDocente("2026-11", "IE-001", "D-001");
    expect(beforeDiscount.diasFalta).toBe(1);
    expect(beforeDiscount.totalDescuentoSoles).toBeGreaterThan(0);
    expect(beforeDiscount.totalDescuentoSoles).toBe(103.33);

    // Step B: Personal resolves the justification
    const actor = { id: "pers-01", role: "ESPECIALISTA_UGEL" };
    await permissionsService.decidirSolicitud({ ...actor, institution: null } as any, 42, "APROBADO", "Justificación aprobada");

    // Step C: Calculate discount AFTER resolution -> must reflect 0 dias falta and 0 descuento
    const afterDiscount = await discountEngine.calcularDescuentoDocente("2026-11", "IE-001", "D-001");
    expect(afterDiscount.diasFalta).toBe(0);
    expect(afterDiscount.totalDescuentoSoles).toBe(0.00);
  });

  it("rejects resolution if actor is not Personal / Especialista UGEL (S4)", async () => {
    const directorActor = { id: "dir-001", role: "DIRECTOR_IE" };
    await expect(
      permissionsService.decidirSolicitud({ ...directorActor, institution: "IE-001" } as any, 42, "APROBADO", "Motivo"),
    ).rejects.toThrow(ForbiddenException);
  });
});
