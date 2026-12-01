vi.mock("../src/db", () => ({ getPool: () => ({ query: vi.fn().mockResolvedValue({ rows: [] }) }) }));
import { createHmac } from "node:crypto";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { MonthlySubmissionController, RemissionConfigController } from "../src/app";
import type { MonthlySubmissionService } from "../src/monthly-submission.service";

const secret = "fixture-only-signing-secret-at-least-32-bytes";
beforeEach(() => vi.stubEnv("JWT_SECRET", secret));
afterEach(() => vi.unstubAllEnvs());

function auth(sub: number, rol: string, ieScope: string | null) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ sub, rol, ieScope, exp: Math.floor(Date.now() / 1000) + 60 })).toString("base64url");
  const value = `${header}.${payload}`;
  return { authorization: `Bearer ${value}.${createHmac("sha256", secret).update(value).digest("base64url")}` };
}

describe("MonthlySubmissionController (HTTP Seam)", () => {
  let controller: MonthlySubmissionController;
  let mockService: Partial<MonthlySubmissionService>;

  beforeEach(() => {
    mockService = {
      submitMonthlyClose: vi.fn(),
      getSubmission: vi.fn(),
      listSubmissions: vi.fn(),
    };
    controller = new MonthlySubmissionController(mockService as MonthlySubmissionService);
  });

  it("extracts actor from signed claims and calls submitMonthlyClose", async () => {
    const req = {
      headers: {
        ...auth(10, "DIRECTOR_IE", "IE-001"),
        "x-user-role": "DIRECTOR_IE",
        "x-user-institution": "IE-002",
      },
    };
    const body = { institution: "IE-001", period: "2026-11", version: "v1.0" };
    (mockService.submitMonthlyClose as any).mockResolvedValue({
      status: "created",
      receipt: "REC-IE-001-2026-11-TEST",
      submission: { ...body, id: 1, submitted_by: "dir-10", submitted_at: new Date(), receipt: "REC-IE-001-2026-11-TEST" },
    });

    const res = await controller.submit(req, body);
    expect(res.status).toBe("created");
    expect(mockService.submitMonthlyClose).toHaveBeenCalledWith(
      { id: "10", role: "DIRECTOR_IE", institution: "IE-001" },
      body,
    );
  });

  it("delegates getOne with extracted actor", async () => {
    const req = {
      headers: {
        ...auth(11, "ESPECIALISTA_UGEL", null),
        "x-user-role": "ESPECIALISTA_UGEL",
      },
    };
    (mockService.getSubmission as any).mockResolvedValue({
      submission: { id: 1, institution: "IE-001", period: "2026-11", receipt: "REC-1" },
      history: [],
    });

    const res = await controller.getOne(req, "IE-001", "2026-11");
    expect(res.submission.receipt).toBe("REC-1");
    expect(mockService.getSubmission).toHaveBeenCalledWith(
      { id: "11", role: "ESPECIALISTA_UGEL", institution: null },
      "IE-001",
      "2026-11",
    );
  });

  it("delegates list with extracted actor and period query", async () => {
    const req = {
      headers: {
        ...auth(12, "ESPECIALISTA_UGEL", null),
        "x-user-role": "ESPECIALISTA_UGEL",
      },
    };
    (mockService.listSubmissions as any).mockResolvedValue([]);

    await controller.list(req, "2026-11");
    expect(mockService.listSubmissions).toHaveBeenCalledWith(
      { id: "12", role: "ESPECIALISTA_UGEL", institution: null },
      "2026-11",
    );
  });
});

it("rejects requests without a verified session before listing submissions", async () => {
  const listSubmissions = vi.fn();
  const controller = new MonthlySubmissionController({ listSubmissions } as unknown as MonthlySubmissionService);
  await expect(controller.list({ headers: {} }, "2026-11")).rejects.toMatchObject({ status: 401 });
  expect(listSubmissions).not.toHaveBeenCalled();
});

it("returns available version metadata only through the scoped authenticated lookup", async () => {
  const version = { version: "a".repeat(64), generatedAt: "2026-11-19T18:00:00Z" };
  const getAvailableVersion = vi.fn().mockResolvedValue(version);
  const controller = new MonthlySubmissionController({ getAvailableVersion } as unknown as MonthlySubmissionService);
  await expect(controller.getVersion({ headers: auth(10, "DIRECTOR_IE", "IE-001") }, "IE-001", "2026-11")).resolves.toEqual({ report: version });
  expect(getAvailableVersion).toHaveBeenCalledWith({ id: "10", role: "DIRECTOR_IE", institution: "IE-001" }, "IE-001", "2026-11");
  await expect(controller.getVersion({ headers: {} }, "IE-001", "2026-11")).rejects.toMatchObject({ status: 401 });
  expect(getAvailableVersion).toHaveBeenCalledTimes(1);
});

describe("MonthlySubmissionController R2 routes (specs/004)", () => {
  const service = {
    observeSubmission: vi.fn().mockResolvedValue({ submission: { estado: "OBSERVADO" } }),
    trackSubmissions: vi.fn().mockResolvedValue({ period: "2026-11", institutions: [] }),
  };
  const controller = new MonthlySubmissionController(service as unknown as MonthlySubmissionService);

  it("observes with the actor from the token, ignoring identity headers", async () => {
    const req = { headers: { ...auth(21, "ESPECIALISTA_UGEL", null), "x-user-role": "ADMINISTRADOR" } };
    await controller.observe(req, "IE-001", "2026-11", { motivo: "Revisar D-002", numero_version: 1 });
    expect(service.observeSubmission).toHaveBeenCalledWith(
      { id: "21", role: "ESPECIALISTA_UGEL", institution: null }, "IE-001", "2026-11", "Revisar D-002", 1,
    );
  });

  it("rejects an anonymous observation with 401 and a director of another IE with 403", async () => {
    service.observeSubmission.mockClear();
    await expect(controller.observe({ headers: {} }, "IE-001", "2026-11", { motivo: "x" }))
      .rejects.toMatchObject({ status: 401 });
    await expect(controller.observe({ headers: auth(12, "DIRECTOR_IE", "IE-002") }, "IE-001", "2026-11", { motivo: "x" }))
      .rejects.toMatchObject({ status: 403 });
    expect(service.observeSubmission).not.toHaveBeenCalled();
  });

  it("passes the tracking period with the token actor and rejects anonymous reads", async () => {
    await controller.tracking({ headers: auth(21, "ESPECIALISTA_UGEL", null) }, "2026-11");
    expect(service.trackSubmissions).toHaveBeenCalledWith({ id: "21", role: "ESPECIALISTA_UGEL", institution: null }, "2026-11");
    await expect(controller.tracking({ headers: {} }, "2026-11")).rejects.toMatchObject({ status: 401 });
  });
});

describe("specs/005 routes", () => {
  const service = {
    visarSubmission: vi.fn().mockResolvedValue({ visado: { numero_version: 1 } }),
    getClosingRules: vi.fn().mockResolvedValue({ deadline: "2026-12-03" }),
    setInstitutionConfig: vi.fn().mockResolvedValue({ institution: "IE-001", unidocente: true }),
    setNonWorkingDay: vi.fn().mockResolvedValue({}),
    deleteNonWorkingDay: vi.fn().mockResolvedValue({}),
    listNonWorkingDays: vi.fn().mockResolvedValue([]),
  };
  const submissions = new MonthlySubmissionController(service as unknown as MonthlySubmissionService);
  const config = new RemissionConfigController(service as unknown as MonthlySubmissionService);

  it("vises with the token actor and the requested version", async () => {
    await submissions.visar({ headers: auth(21, "ESPECIALISTA_UGEL", null) }, "IE-001", "2026-11", { numero_version: 2 });
    expect(service.visarSubmission).toHaveBeenCalledWith({ id: "21", role: "ESPECIALISTA_UGEL", institution: null }, "IE-001", "2026-11", 2);
  });

  it("rejects anonymous visado and a director of another IE reading rules", async () => {
    await expect(submissions.visar({ headers: {} }, "IE-001", "2026-11", { numero_version: 1 })).rejects.toMatchObject({ status: 401 });
    await expect(submissions.rules({ headers: auth(12, "DIRECTOR_IE", "IE-002") }, "IE-001", "2026-11")).rejects.toMatchObject({ status: 403 });
  });

  it("passes configuration writes with the token actor and rejects anonymous calls", async () => {
    await config.setInstitution({ headers: auth(31, "ADMINISTRADOR", null) }, "IE-001", { unidocente: true });
    expect(service.setInstitutionConfig).toHaveBeenCalledWith({ id: "31", role: "ADMINISTRADOR", institution: null }, "IE-001", true);
    await expect(config.setNonWorking({ headers: {} }, "2026-12-24", { descripcion: "x" })).rejects.toMatchObject({ status: 401 });
    await expect(config.deleteNonWorking({ headers: {} }, "2026-12-24")).rejects.toMatchObject({ status: 401 });
  });
});
