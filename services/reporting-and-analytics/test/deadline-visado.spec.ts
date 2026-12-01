import { beforeEach, describe, expect, it, vi } from "vitest";
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { DECLARACION_JURADA, MonthlySubmissionService } from "../src/monthly-submission.service";

// specs/005: remission deadline, sworn statement and visado for single-teacher schools.
const director = { id: "11", role: "DIRECTOR_IE", institution: "IE-001" };
const specialist = { id: "21", role: "ESPECIALISTA_UGEL", institution: null };
const admin = { id: "31", role: "ADMINISTRADOR", institution: null };
const v1 = "a".repeat(64);
const calendar = ["2026-12-08", "2026-12-09", "2026-12-25"].map((f) => ({ f }));

const writes = (client: any) =>
  client.query.mock.calls.map(([sql]: [string]) => sql).filter((sql: string) => /^\s*(INSERT|UPDATE|DELETE)/i.test(sql));

describe("specs/005 service rules", () => {
  let client: any;
  let pool: any;
  let service: MonthlySubmissionService;
  let close: Record<string, unknown> | undefined;
  let unidocente: boolean;
  let alreadyVisado: boolean;

  beforeEach(() => {
    close = {
      id: 10, institution: "IE-001", period: "2026-11", version: v1, receipt: "REC-1", submitted_by: "11",
      submitted_at: new Date("2026-12-02T15:00:00Z"), estado: "REMITIDO", numero_version: 1, observacion: null,
    };
    unidocente = true;
    alreadyVisado = false;
    client = {
      release: vi.fn(),
      query: vi.fn(async (sql: string) => {
        if (/FROM remisiones_mensuales/.test(sql) && /FOR UPDATE/.test(sql)) return { rows: close ? [close] : [] };
        if (/FROM remision_config_ie/.test(sql)) return { rows: [{ unidocente }] };
        if (/FROM reportes_generados/.test(sql)) return { rows: [{ id: 9 }] };
        if (/^\s*INSERT INTO remisiones_mensuales/.test(sql)) return { rows: [close] };
        if (/^\s*UPDATE remisiones_versiones/.test(sql)) return { rows: alreadyVisado ? [] : [{ numero_version: 1 }] };
        return { rows: [] };
      }),
    };
    pool = {
      connect: vi.fn().mockResolvedValue(client),
      query: vi.fn(async (sql: string) => {
        if (/FROM calendario_no_laborable/.test(sql)) return { rows: calendar };
        return { rows: [] };
      }),
    };
    service = new MonthlySubmissionService(pool);
  });

  describe("sworn statement (SR-3)", () => {
    it.each([undefined, false, "true"])("rejects declaracionJurada=%j with 400 before any write", async (value) => {
      await expect(service.submitMonthlyClose(director, { institution: "IE-001", period: "2026-11", version: v1, declaracionJurada: value } as any))
        .rejects.toThrow(BadRequestException);
      expect(pool.connect).not.toHaveBeenCalled();
    });

    it("stores the accepted statement text with the submission history", async () => {
      close = undefined;
      client.query.mockImplementation(async (sql: string) => {
        if (/FROM reportes_generados/.test(sql)) return { rows: [{ id: 9 }] };
        if (/^\s*INSERT INTO remisiones_mensuales/.test(sql)) {
          return { rows: [{ id: 10, institution: "IE-001", period: "2026-11", version: v1, receipt: "REC-1", submitted_by: "11", submitted_at: new Date(), estado: "REMITIDO", numero_version: 1, observacion: null }] };
        }
        return { rows: [] };
      });
      await service.submitMonthlyClose(director, { institution: "IE-001", period: "2026-11", version: v1, declaracionJurada: true });
      const history = client.query.mock.calls.find(([sql]: [string]) => /INSERT INTO remisiones_historial/.test(sql));
      expect(history[0]).toMatch(/declaracion/);
      expect(history[1]).toContain(DECLARACION_JURADA);
    });
  });

  describe("deadline in tracking (SR-1, SR-2)", () => {
    it("returns the deadline and classifies each IE", async () => {
      pool.query.mockImplementation(async (sql: string) => {
        if (/FROM calendario_no_laborable/.test(sql)) return { rows: calendar };
        return { rows: [
          { institution: "IE-001", estado: "REMITIDO", first_submitted_at: new Date("2026-12-02T15:00:00Z"), unidocente: true, visado_at: null },
          { institution: "IE-002", estado: "REMITIDO", first_submitted_at: new Date("2026-12-04T06:00:00Z"), unidocente: false, visado_at: null },
          { institution: "IE-003", estado: "NO_REMITIDO", first_submitted_at: null, unidocente: false, visado_at: null },
        ] };
      });
      const result = await service.trackSubmissions(specialist, "2026-11", new Date("2026-12-10T00:00:00Z"));
      expect(result.deadline).toBe("2026-12-03");
      expect(result.institutions.map((i: any) => [i.institution, i.plazo])).toEqual([
        ["IE-001", "A_TIEMPO"], ["IE-002", "FUERA_DE_PLAZO"], ["IE-003", "VENCIDO"],
      ]);
      expect(result.institutions[0].pendienteVisado).toBe(true);
      expect(result.institutions[1].pendienteVisado).toBe(false);
    });
  });

  describe("visarSubmission (SR-5, SR-7)", () => {
    it("records visado for the current version of a single-teacher school", async () => {
      const result = await service.visarSubmission(specialist, "IE-001", "2026-11", 1);
      expect(result.visado).toMatchObject({ numero_version: 1 });
      const update = client.query.mock.calls.find(([sql]: [string]) => /^\s*UPDATE remisiones_versiones/.test(sql));
      expect(update[0]).toMatch(/visado_at IS NULL/);
      expect(update[1]).toEqual(expect.arrayContaining(["21", 10, 1]));
      const history = client.query.mock.calls.find(([sql]: [string]) => /INSERT INTO remisiones_historial/.test(sql));
      expect(history[0]).toMatch(/'VISADO'/);
      expect(client.query).toHaveBeenCalledWith("COMMIT");
    });

    it("rejects directors and invalid versions before touching the database", async () => {
      await expect(service.visarSubmission(director, "IE-001", "2026-11", 1)).rejects.toThrow(ForbiddenException);
      await expect(service.visarSubmission(specialist, "IE-001", "2026-11", 0)).rejects.toThrow(BadRequestException);
      expect(pool.connect).not.toHaveBeenCalled();
    });

    it("returns 404 without writes when there is no close", async () => {
      close = undefined;
      await expect(service.visarSubmission(specialist, "IE-001", "2026-11", 1)).rejects.toThrow(NotFoundException);
      expect(writes(client)).toEqual([]);
    });

    it.each([
      ["a school that is not single-teacher", () => { unidocente = false; }],
      ["an observed close", () => { close!.estado = "OBSERVADO"; }],
      ["a version that is no longer current", () => { close!.numero_version = 2; }],
    ])("returns 409 without writes for %s", async (_label, arrange) => {
      arrange();
      await expect(service.visarSubmission(specialist, "IE-001", "2026-11", 1)).rejects.toThrow(ConflictException);
      expect(writes(client)).toEqual([]);
    });

    it("returns 409 when the version already has a visado", async () => {
      alreadyVisado = true;
      await expect(service.visarSubmission(specialist, "IE-001", "2026-11", 1)).rejects.toThrow(ConflictException);
      expect(client.query).toHaveBeenCalledWith("ROLLBACK");
    });
  });

  describe("administrator configuration (SR-1, SR-4)", () => {
    it("lets only the administrator mark a single-teacher school", async () => {
      await expect(service.setInstitutionConfig(specialist, "IE-001", true)).rejects.toThrow(ForbiddenException);
      await expect(service.setInstitutionConfig(admin, "IE-001", "yes")).rejects.toThrow(BadRequestException);
      pool.query.mockResolvedValueOnce({ rows: [{ institution: "IE-001", unidocente: true }] });
      const result = await service.setInstitutionConfig(admin, "IE-001", true);
      expect(result).toMatchObject({ institution: "IE-001", unidocente: true });
      expect(pool.query.mock.calls.at(-1)[0]).toMatch(/INSERT INTO remision_config_ie[\s\S]*ON CONFLICT/);
    });

    it("lets only the administrator edit the non-working calendar", async () => {
      await expect(service.setNonWorkingDay(specialist, "2026-12-24", "Día no laborable")).rejects.toThrow(ForbiddenException);
      await expect(service.setNonWorkingDay(admin, "2026-02-30", "Inválida")).rejects.toThrow(BadRequestException);
      await expect(service.setNonWorkingDay(admin, "2026-12-24", " ")).rejects.toThrow(BadRequestException);
      await expect(service.deleteNonWorkingDay(director, "2026-12-08")).rejects.toThrow(ForbiddenException);
      pool.query.mockResolvedValueOnce({ rows: [] });
      await expect(service.deleteNonWorkingDay(admin, "2026-12-24")).rejects.toThrow(NotFoundException);
    });
  });
});
