import { describe, expect, it, vi, beforeEach } from "vitest";
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { MonthlySubmissionService } from "../src/monthly-submission.service";

// specs/004 (R2): observation by UGEL staff and a new submitted version.
const director = { id: "11", role: "DIRECTOR_IE", institution: "IE-001" };
const specialist = { id: "21", role: "ESPECIALISTA_UGEL", institution: null };
const v1 = "a".repeat(64);
const v2 = "b".repeat(64);

function current(overrides: Record<string, unknown> = {}) {
  return {
    id: 10, institution: "IE-001", period: "2026-11", version: v1, submitted_by: "11",
    submitted_at: new Date("2026-11-30T15:00:00Z"), receipt: "REC-IE-001-2026-11-AAAAAAAAAAAA",
    estado: "REMITIDO", numero_version: 1, observacion: null, ...overrides,
  };
}

const writes = (client: any) =>
  client.query.mock.calls
    .map(([sql]: [string]) => sql)
    .filter((sql: string) => /^\s*(INSERT|UPDATE|DELETE)/i.test(sql));

describe("MonthlySubmissionService R2", () => {
  let client: any;
  let pool: any;
  let service: MonthlySubmissionService;
  let row: ReturnType<typeof current> | undefined;
  let reportExists: boolean;

  beforeEach(() => {
    row = current();
    reportExists = true;
    client = {
      release: vi.fn(),
      query: vi.fn(async (sql: string, params: any[] = []) => {
        if (/FROM remisiones_mensuales/.test(sql) && /FOR UPDATE/.test(sql)) return { rows: row ? [row] : [] };
        if (/FROM reportes_generados/.test(sql)) return { rows: reportExists ? [{ id: 9 }] : [] };
        if (/^\s*UPDATE remisiones_mensuales/.test(sql) && /'OBSERVADO', observacion = \$1/.test(sql)) {
          return { rows: [{ ...row, estado: "OBSERVADO", observacion: params[0] }] };
        }
        if (/^\s*UPDATE remisiones_mensuales/.test(sql)) {
          const [version, receipt, submitted_by, submitted_at, numero_version] = params;
          return { rows: [{ ...row, version, receipt, submitted_by, submitted_at, numero_version, estado: "REMITIDO", observacion: null }] };
        }
        return { rows: [] };
      }),
    };
    pool = { connect: vi.fn().mockResolvedValue(client), query: vi.fn() };
    service = new MonthlySubmissionService(pool);
  });

  describe("observeSubmission", () => {
    it("moves a REMITIDO close to OBSERVADO and records actor, reason and version in history", async () => {
      const result = await service.observeSubmission(specialist, "IE-001", "2026-11", "  Falta justificar D-002  ", 1);
      expect(result.submission.estado).toBe("OBSERVADO");
      const update = client.query.mock.calls.find(([sql]: [string]) => /^\s*UPDATE remisiones_mensuales/.test(sql));
      expect(update[0]).toMatch(/estado = 'OBSERVADO'/);
      expect(update[1]).toContain("Falta justificar D-002");
      const history = client.query.mock.calls.find(([sql]: [string]) => /INSERT INTO remisiones_historial/.test(sql));
      expect(history[0]).toMatch(/'OBSERVED'/);
      expect(history[1]).toEqual([10, "21", "ESPECIALISTA_UGEL", "Falta justificar D-002", 1]);
      expect(client.query).toHaveBeenCalledWith("COMMIT");
    });

    it("returns 409 without writes when the observed version is no longer the current one", async () => {
      row = current({ numero_version: 2, version: v2 });
      await expect(service.observeSubmission(specialist, "IE-001", "2026-11", "Motivo válido", 1))
        .rejects.toThrow(ConflictException);
      expect(writes(client)).toEqual([]);
    });

    it.each([undefined, 0, "1", 1.5])("rejects expected version %j with 400 before any write", async (expected) => {
      await expect(service.observeSubmission(specialist, "IE-001", "2026-11", "Motivo válido", expected))
        .rejects.toThrow(BadRequestException);
      expect(pool.connect).not.toHaveBeenCalled();
    });

    it("rejects directors before touching the database", async () => {
      await expect(service.observeSubmission(director, "IE-001", "2026-11", "Motivo válido")).rejects.toThrow(ForbiddenException);
      expect(pool.connect).not.toHaveBeenCalled();
    });

    it.each(["", "  ", "ab", "x".repeat(501)])("rejects reason %j with 400 before any write", async (motivo) => {
      await expect(service.observeSubmission(specialist, "IE-001", "2026-11", motivo)).rejects.toThrow(BadRequestException);
      expect(pool.connect).not.toHaveBeenCalled();
    });

    it("returns 404 without writes when the close was never submitted", async () => {
      row = undefined;
      await expect(service.observeSubmission(specialist, "IE-001", "2026-11", "Motivo válido", 1)).rejects.toThrow(NotFoundException);
      expect(writes(client)).toEqual([]);
      expect(client.query).toHaveBeenCalledWith("ROLLBACK");
    });

    it("returns 409 without writes when the close is already OBSERVADO", async () => {
      row = current({ estado: "OBSERVADO", observacion: "Previa" });
      await expect(service.observeSubmission(specialist, "IE-001", "2026-11", "Otra vez", 1)).rejects.toThrow(ConflictException);
      expect(writes(client)).toEqual([]);
    });
  });

  describe("submitMonthlyClose after an observation", () => {
    it("stores a new version with a new receipt and returns the close to REMITIDO", async () => {
      row = current({ estado: "OBSERVADO", observacion: "Corregir" });
      const result = await service.submitMonthlyClose(director, { institution: "IE-001", period: "2026-11", version: v2, declaracionJurada: true });
      expect(result.status).toBe("resubmitted");
      expect(result.receipt).toMatch(/^REC-IE-001-2026-11-[0-9A-F]{12}$/);
      expect(result.receipt).not.toBe(current().receipt);
      const update = client.query.mock.calls.find(([sql]: [string]) => /^\s*UPDATE remisiones_mensuales/.test(sql));
      expect(update[0]).toMatch(/estado = 'REMITIDO'/);
      expect(update[1]).toEqual(expect.arrayContaining([v2, 2, "11"]));
      const version = client.query.mock.calls.find(([sql]: [string]) => /INSERT INTO remisiones_versiones/.test(sql));
      expect(version[1]).toEqual(expect.arrayContaining([10, 2, v2, result.receipt]));
      const history = client.query.mock.calls.find(([sql]: [string]) => /INSERT INTO remisiones_historial/.test(sql));
      expect(history[0]).toMatch(/'RESUBMITTED'/);
    });

    it("rejects resubmitting the observed version with 409 and no writes", async () => {
      row = current({ estado: "OBSERVADO", observacion: "Corregir" });
      await expect(service.submitMonthlyClose(director, { institution: "IE-001", period: "2026-11", version: v1, declaracionJurada: true }))
        .rejects.toThrow(ConflictException);
      expect(writes(client)).toEqual([]);
    });

    it("rejects an unverifiable new version with 409 and no writes", async () => {
      row = current({ estado: "OBSERVADO", observacion: "Corregir" });
      reportExists = false;
      await expect(service.submitMonthlyClose(director, { institution: "IE-001", period: "2026-11", version: v2, declaracionJurada: true }))
        .rejects.toThrow(ConflictException);
      expect(writes(client)).toEqual([]);
    });

    it("keeps the R1 rule while REMITIDO: a different version is 409", async () => {
      await expect(service.submitMonthlyClose(director, { institution: "IE-001", period: "2026-11", version: v2, declaracionJurada: true }))
        .rejects.toThrow(ConflictException);
      expect(writes(client)).toEqual([]);
    });
  });

  it("records version 1 for a first submission", async () => {
    row = undefined;
    client.query.mockImplementation(async (sql: string) => {
      if (/FROM remisiones_mensuales/.test(sql)) return { rows: [] };
      if (/FROM reportes_generados/.test(sql)) return { rows: [{ id: 9 }] };
      if (/INSERT INTO remisiones_mensuales/.test(sql)) return { rows: [current()] };
      return { rows: [] };
    });
    await service.submitMonthlyClose(director, { institution: "IE-001", period: "2026-11", version: v1, declaracionJurada: true });
    const version = client.query.mock.calls.find(([sql]: [string]) => /INSERT INTO remisiones_versiones/.test(sql));
    expect(version[1]).toEqual(expect.arrayContaining([10, 1, v1, current().receipt]));
  });

  describe("trackSubmissions", () => {
    it("rejects directors and invalid periods without querying", async () => {
      await expect(service.trackSubmissions(director, "2026-11")).rejects.toThrow(ForbiddenException);
      await expect(service.trackSubmissions(specialist, "2026-13")).rejects.toThrow(BadRequestException);
      expect(pool.query).not.toHaveBeenCalled();
    });

    it("lists every known IE with NO_REMITIDO when it has no close", async () => {
      pool.query.mockResolvedValue({ rows: [
        { institution: "IE-001", estado: "OBSERVADO", numero_version: 1 },
        { institution: "IE-002", estado: "NO_REMITIDO", numero_version: null },
      ] });
      const result = await service.trackSubmissions(specialist, "2026-11");
      expect(result.period).toBe("2026-11");
      expect(result.institutions.map((i: any) => i.estado)).toEqual(["OBSERVADO", "NO_REMITIDO"]);
      const [sql, params] = pool.query.mock.calls[0];
      expect(sql).toMatch(/proy_consolidado/);
      expect(sql).toMatch(/COALESCE\(m\.estado, 'NO_REMITIDO'\)/);
      expect(params).toEqual(["2026-11"]);
    });
  });
});
