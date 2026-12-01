import { describe, expect, it } from "vitest";
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { PermissionsService } from "../src/permissions.service";

type Solicitud = { id: number; ie_id: string; docente_pin: string; tipo: string; fecha_inicio: string; estado: string; aprobado_por: string | null };
type Incidencia = { id: number; ie_id: string; docente_pin: string; fecha: string; tipo: string; estado: string; observacion: string | null };

/**
 * In-memory stand-in for the engine tables touched by a decision. It applies writes only on COMMIT,
 * so a rejected decision can be shown to leave state and history untouched.
 */
function fakeDb(solicitudes: Solicitud[], incidencias: Incidencia[]) {
  const state = { solicitudes, incidencias, decisiones: [] as Array<Record<string, unknown>>, outbox: [] as Array<{ tipo: string; payload: any }> };
  const pool = {
    async connect() {
      let staged: typeof state | null = null;
      const client = {
        async query(sql: string, params: unknown[] = []) {
          if (sql === "BEGIN") { staged = structuredClone(state); return { rows: [] }; }
          if (sql === "COMMIT") { Object.assign(state, staged); staged = null; return { rows: [] }; }
          if (sql === "ROLLBACK") { staged = null; return { rows: [] }; }
          const s = staged!;
          if (/FROM permisos_justificaciones[\s\S]*FOR UPDATE/.test(sql)) {
            return { rows: s.solicitudes.filter((r) => r.id === params[0]) };
          }
          if (/UPDATE permisos_justificaciones/.test(sql)) {
            const row = s.solicitudes.find((r) => r.id === params[2] && r.estado === "PENDIENTE");
            if (row) { row.estado = params[0] as string; row.aprobado_por = params[1] as string; }
            return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
          }
          if (/INSERT INTO decisiones_solicitud/.test(sql)) {
            const row = { id: s.decisiones.length + 1, solicitud_id: params[0], decision: params[1], motivo: params[2], actor_id: params[3], actor_rol: params[4], decidido_at: "2026-11-30T12:00:00.000Z" };
            s.decisiones.push(row);
            return { rows: [row] };
          }
          if (/UPDATE incidencias/.test(sql)) {
            const rows = s.incidencias.filter((r) => r.ie_id === params[1] && r.docente_pin === params[2] && r.fecha === params[3] && r.estado !== "JUSTIFICADA");
            for (const r of rows) { r.estado = "JUSTIFICADA"; r.observacion = params[0] as string; }
            return { rows: rows.map((r) => ({ id: r.id, fecha: r.fecha })) };
          }
          if (/INSERT INTO outbox/.test(sql)) {
            s.outbox.push({ tipo: params[0] as string, payload: JSON.parse(params[1] as string) });
            return { rows: [{ id: s.outbox.length }] };
          }
          throw new Error(`unexpected SQL in fake: ${sql}`);
        },
        release() {},
      };
      return client;
    },
    async query() { throw new Error("decisions must run inside a transaction"); },
  };
  return { pool, state };
}

const staff = { id: "2", role: "ESPECIALISTA_UGEL" as const, institution: null };
const omission = (estado = "PENDIENTE"): Solicitud =>
  ({ id: 7, ie_id: "IE-001", docente_pin: "D-001", tipo: "JUSTIFICACION_OMISION", fecha_inicio: "2026-11-19", estado, aprobado_por: null });
const absence = (): Incidencia =>
  ({ id: 11, ie_id: "IE-001", docente_pin: "D-001", fecha: "2026-11-19", tipo: "FALTA_INJUSTIFICADA", estado: "PENDIENTE", observacion: null });

describe("decidirSolicitud (specs/003 SR-2, SR-3)", () => {
  it("approves an omission justification: history row, justified incidence and one outbox event, atomically", async () => {
    const { pool, state } = fakeDb([omission()], [absence()]);
    const result = await new PermissionsService(pool as any).decidirSolicitud(staff, 7, "APROBADO", "  Constancia médica presentada  ");
    expect(result).toMatchObject({ id: 7, estado: "APROBADO", incidenciasJustificadas: 1 });
    expect(result.decision).toMatchObject({ decision: "APROBADO", motivo: "Constancia médica presentada", actorId: "2", actorRol: "ESPECIALISTA_UGEL" });
    expect(state.solicitudes[0]).toMatchObject({ estado: "APROBADO", aprobado_por: "2" });
    expect(state.decisiones).toHaveLength(1);
    expect(state.incidencias[0]).toMatchObject({ estado: "JUSTIFICADA", observacion: "Constancia médica presentada" });
    expect(state.outbox).toEqual([{
      tipo: "IncidenceRecorded",
      payload: expect.objectContaining({ ieId: "IE-001", docentePin: "D-001", date: "2026-11-19", type: "JUSTIFICADA", status: "JUSTIFICADA", incidenceId: 11, schemaVersion: 1 }),
    }]);
  });

  it("rejects without touching the incidence or emitting events, but keeps the history", async () => {
    const { pool, state } = fakeDb([omission()], [absence()]);
    await new PermissionsService(pool as any).decidirSolicitud(staff, 7, "RECHAZADO", "Sin documento de respaldo");
    expect(state.solicitudes[0].estado).toBe("RECHAZADO");
    expect(state.decisiones).toHaveLength(1);
    expect(state.incidencias[0].estado).toBe("PENDIENTE");
    expect(state.outbox).toHaveLength(0);
  });

  it("answers 409 to a second decision and leaves state and history as they were", async () => {
    const { pool, state } = fakeDb([omission()], [absence()]);
    const service = new PermissionsService(pool as any);
    await service.decidirSolicitud(staff, 7, "APROBADO", "Primera decisión");
    await expect(service.decidirSolicitud(staff, 7, "RECHAZADO", "Segunda decisión")).rejects.toBeInstanceOf(ConflictException);
    expect(state.solicitudes[0].estado).toBe("APROBADO");
    expect(state.decisiones).toHaveLength(1);
    expect(state.outbox).toHaveLength(1);
  });

  it("approving a permit records state and history but never touches incidences or the outbox", async () => {
    const permit = { ...omission(), tipo: "PERMISO_CON_GOCE" };
    const { pool, state } = fakeDb([permit], [absence()]);
    const result = await new PermissionsService(pool as any).decidirSolicitud(staff, 7, "APROBADO", "Permiso con documento");
    expect(result).toMatchObject({ estado: "APROBADO", incidenciasJustificadas: 0 });
    expect(state.decisiones).toHaveLength(1);
    expect(state.incidencias[0].estado).toBe("PENDIENTE");
    expect(state.outbox).toHaveLength(0);
  });

  it("emits no duplicate event when the incidence was already justified", async () => {
    const { pool, state } = fakeDb([omission()], [{ ...absence(), estado: "JUSTIFICADA" }]);
    const result = await new PermissionsService(pool as any).decidirSolicitud(staff, 7, "APROBADO", "Ya justificada");
    expect(result.incidenciasJustificadas).toBe(0);
    expect(state.outbox).toHaveLength(0);
  });

  it("answers 404 for an unknown request without writing anything", async () => {
    const { pool, state } = fakeDb([], []);
    await expect(new PermissionsService(pool as any).decidirSolicitud(staff, 99, "APROBADO", "Motivo")).rejects.toBeInstanceOf(NotFoundException);
    expect(state.decisiones).toHaveLength(0);
  });

  it("requires a valid decision, a reason and a positive id (400), and a UGEL role (403), before any write", async () => {
    const { pool, state } = fakeDb([omission()], [absence()]);
    const service = new PermissionsService(pool as any);
    await expect(service.decidirSolicitud(staff, 7, "APROBADO", "   ")).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.decidirSolicitud(staff, 7, "APROBADO", undefined)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.decidirSolicitud(staff, 7, "QUIZAS", "Motivo")).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.decidirSolicitud(staff, 0, "APROBADO", "Motivo")).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.decidirSolicitud({ id: "3", role: "DIRECTOR_IE", institution: "IE-001" }, 7, "APROBADO", "Motivo"))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(state.solicitudes[0].estado).toBe("PENDIENTE");
    expect(state.decisiones).toHaveLength(0);
  });
});
