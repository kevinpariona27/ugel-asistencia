import { describe, expect, it, vi, beforeEach } from "vitest";
import { ForbiddenException, ConflictException, NotFoundException } from "@nestjs/common";
import { MonthlySubmissionService } from "../src/monthly-submission.service";

describe("MonthlySubmissionService (T2: Persistence, Receipts and Scoped Access)", () => {
  let service: MonthlySubmissionService;
  let mockClient: any;
  let mockPool: any;

  const draft = { institution: "IE-001", period: "2026-11", version: "a".repeat(64), declaracionJurada: true };
  const director = { id: "user-dir-1", role: "DIRECTOR_IE", institution: "IE-001" };
  const specialist = { id: "user-esp-1", role: "ESPECIALISTA_UGEL", institution: null };

  beforeEach(() => {
    vi.restoreAllMocks();
    mockClient = {
      query: vi.fn(),
      release: vi.fn(),
    };
    mockPool = {
      connect: vi.fn().mockResolvedValue(mockClient),
      query: vi.fn(),
    };
    service = new MonthlySubmissionService(mockPool);
  });

  it("rejects a new submission without a stored report for the same institution and period", async () => {
    mockClient.query.mockResolvedValue({ rows: [] });
    await expect(service.submitMonthlyClose(director, draft)).rejects.toThrow(ConflictException);
    expect(mockClient.query.mock.calls.some(([sql]: [string]) => sql.includes("INSERT INTO remisiones_mensuales"))).toBe(false);
  });

  it("does not read versions outside the director's institution", async () => {
    await expect(service.getAvailableVersion(director, "IE-002", draft.period)).rejects.toThrow(ForbiddenException);
    expect(mockPool.query).not.toHaveBeenCalled();
  });

  it("creates a submission and history entry atomically when not previously submitted", async () => {
    // 1. BEGIN
    // 2. SELECT existing -> empty
    mockClient.query.mockImplementation((sql: string, params: any[]) => {
      if (sql.includes("BEGIN") || sql.includes("COMMIT")) return Promise.resolve();
      if (sql.includes("FROM remisiones_mensuales") && sql.includes("institution = $1")) {
        return Promise.resolve({ rows: [] });
      }
      if (sql.includes("FROM reportes_generados")) return Promise.resolve({ rows: [{ id: 9 }] });
          if (sql.includes("INSERT INTO remisiones_mensuales")) {
        return Promise.resolve({
          rows: [{
            id: 10,
            institution: draft.institution,
            period: draft.period,
            version: draft.version,
            submitted_by: director.id,
            submitted_at: new Date("2026-11-19T20:00:00Z"),
            receipt: "REC-IE-001-2026-11-ABC123456789",
          }],
        });
      }
      if (sql.includes("INSERT INTO remisiones_historial")) {
        return Promise.resolve({ rows: [{ id: 100 }] });
      }
      return Promise.resolve({ rows: [] });
    });

    const res = await service.submitMonthlyClose(director, draft);

    expect(res.status).toBe("created");
    expect(res.receipt).toBe("REC-IE-001-2026-11-ABC123456789");
    expect(res.submission.institution).toBe("IE-001");
    expect(mockClient.query).toHaveBeenCalledWith("BEGIN");
    expect(mockClient.query).toHaveBeenCalledWith("COMMIT");
    expect(mockClient.release).toHaveBeenCalled();
  });

  it("replays the existing submission with identical receipt and logs history when repeated", async () => {
    const existingDate = new Date("2026-11-19T19:00:00Z");
    mockClient.query.mockImplementation((sql: string) => {
      if (sql.includes("BEGIN") || sql.includes("COMMIT")) return Promise.resolve();
      if (sql.includes("FROM remisiones_mensuales") && sql.includes("institution = $1")) {
        return Promise.resolve({
          rows: [{
            id: 10,
            institution: draft.institution,
            period: draft.period,
            version: draft.version,
            submitted_by: director.id,
            submitted_at: existingDate,
            receipt: "REC-IE-001-2026-11-EXISTING123",
          }],
        });
      }
      if (sql.includes("INSERT INTO remisiones_historial")) {
        return Promise.resolve({ rows: [{ id: 101 }] });
      }
      return Promise.resolve({ rows: [] });
    });

    const res = await service.submitMonthlyClose(director, draft);

    expect(res.status).toBe("replayed");
    expect(res.receipt).toBe("REC-IE-001-2026-11-EXISTING123");
    expect(res.submission.version).toBe(draft.version);
    expect(mockClient.query).toHaveBeenCalledWith("COMMIT");
  });

  it("rejects replacement with conflict (409) if version differs", async () => {
    mockClient.query.mockImplementation((sql: string) => {
      if (sql.includes("BEGIN") || sql.includes("ROLLBACK")) return Promise.resolve();
      if (sql.includes("FROM remisiones_mensuales") && sql.includes("institution = $1")) {
        return Promise.resolve({
          rows: [{
            id: 10,
            institution: draft.institution,
            period: draft.period,
            version: "v0.9-old",
            submitted_by: director.id,
            submitted_at: new Date(),
            receipt: "REC-IE-001-2026-11-OLD",
          }],
        });
      }
      return Promise.resolve({ rows: [] });
    });

    await expect(service.submitMonthlyClose(director, draft)).rejects.toThrow(ConflictException);
    expect(mockClient.query).toHaveBeenCalledWith("ROLLBACK");
  });

  it("rejects unauthorized actor with forbidden (403)", async () => {
    const wrongDirector = { id: "user-dir-2", role: "DIRECTOR_IE", institution: "IE-002" };
    await expect(service.submitMonthlyClose(wrongDirector, draft)).rejects.toThrow(ForbiddenException);
    expect(mockPool.connect).not.toHaveBeenCalled();
  });

  it("allows reading submission only to authorized director of same IE or UGEL specialist", async () => {
    const mockRow = {
      id: 10,
      institution: "IE-001",
      period: "2026-11",
      version: "v1.0",
      submitted_by: "user-dir-1",
      submitted_at: new Date("2026-11-19T20:00:00Z"),
      receipt: "REC-IE-001-2026-11-ABC",
    };

    mockPool.query.mockImplementation((sql: string) => {
      if (sql.includes("FROM remisiones_mensuales")) {
        return Promise.resolve({ rows: [mockRow] });
      }
      if (sql.includes("FROM remisiones_historial")) {
        return Promise.resolve({ rows: [{ id: 1, action: "SUBMITTED", actor_id: "user-dir-1", actor_role: "DIRECTOR_IE" }] });
      }
      return Promise.resolve({ rows: [] });
    });

    // Allowed: Director of IE-001
    const resDir = await service.getSubmission(director, "IE-001", "2026-11");
    expect(resDir.submission.institution).toBe("IE-001");
    expect(resDir.history).toHaveLength(1);

    // Allowed: Specialist
    const resEsp = await service.getSubmission(specialist, "IE-001", "2026-11");
    expect(resEsp.submission.institution).toBe("IE-001");

    // Forbidden: Director of IE-002 trying to read IE-001
    const wrongDir = { id: "dir-2", role: "DIRECTOR_IE", institution: "IE-002" };
    await expect(service.getSubmission(wrongDir, "IE-001", "2026-11")).rejects.toThrow(ForbiddenException);
  });

  it("lists all submissions for specialist/personal and rejects for director", async () => {
    mockPool.query.mockResolvedValue({
      rows: [
        { id: 1, institution: "IE-001", period: "2026-11", version: "v1", receipt: "R1" },
        { id: 2, institution: "IE-002", period: "2026-11", version: "v1", receipt: "R2" },
      ],
    });

    const list = await service.listSubmissions(specialist, "2026-11");
    expect(list).toHaveLength(2);

    await expect(service.listSubmissions(director, "2026-11")).rejects.toThrow(ForbiddenException);
  });

  it("handles concurrent submissions returning identical receipt without duplicate creation (S11)", async () => {
    let committedRow: any = null;

    mockPool.connect = vi.fn().mockImplementation(async () => {
      return {
        query: vi.fn().mockImplementation(async (sql: string, params: any[]) => {
          if (sql.includes("BEGIN") || sql.includes("COMMIT")) return;
          if (sql.includes("FROM remisiones_mensuales") && sql.includes("institution = $1")) {
            return { rows: committedRow ? [committedRow] : [] };
          }
          if (sql.includes("FROM reportes_generados")) return Promise.resolve({ rows: [{ id: 9 }] });
          if (sql.includes("INSERT INTO remisiones_mensuales")) {
            if (committedRow) {
              return { rows: [] };
            }
            committedRow = {
              id: 99,
              institution: draft.institution,
              period: draft.period,
              version: draft.version,
              submitted_by: director.id,
              submitted_at: new Date(),
              receipt: "REC-IE-001-2026-11-CONCURRENT123",
            };
            return { rows: [committedRow] };
          }
          if (sql.includes("INSERT INTO remisiones_historial")) {
            return { rows: [{ id: 1 }] };
          }
          return { rows: [] };
        }),
        release: vi.fn(),
      };
    });

    const [first, second] = await Promise.all([
      service.submitMonthlyClose(director, draft),
      service.submitMonthlyClose(director, draft),
    ]);

    expect(first.receipt).toBe("REC-IE-001-2026-11-CONCURRENT123");
    expect(second.receipt).toBe("REC-IE-001-2026-11-CONCURRENT123");
    expect([first.status, second.status].sort()).toEqual(["created", "replayed"]);
  });
});

it("reads exact preview content only within the director's institution and period", async () => {
  const version = "b".repeat(64);
  const row = { version, content: '"Synthetic CSV"' };
  const query = vi.fn().mockResolvedValue({ rows: [row] });
  const service = new MonthlySubmissionService({ query } as never);
  const actor = { id: "1", role: "DIRECTOR_IE", institution: "IE-001" };
  await expect(service.getVersionPreview(actor, "IE-001", "2026-11", version)).resolves.toEqual(row);
  expect(query).toHaveBeenCalledWith(expect.stringContaining("checksum_sha256 = $3"), ["IE-001", "2026-11", version]);
  await expect(service.getVersionPreview(actor, "IE-002", "2026-11", version)).rejects.toThrow(ForbiddenException);
  expect(query).toHaveBeenCalledTimes(1);
  query.mockResolvedValue({ rows: [] });
  await expect(service.getVersionPreview(actor, "IE-001", "2026-10", version)).rejects.toThrow(NotFoundException);
});
