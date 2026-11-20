import { describe, expect, it, vi, beforeEach } from "vitest";
import { MonthlySubmissionController } from "../src/app";
import type { MonthlySubmissionService } from "../src/monthly-submission.service";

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

  it("extracts actor from headers and calls submitMonthlyClose", async () => {
    const req = {
      headers: {
        "x-user-id": "dir-10",
        "x-user-role": "DIRECTOR_IE",
        "x-user-institution": "IE-001",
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
      { id: "dir-10", role: "DIRECTOR_IE", institution: "IE-001" },
      body,
    );
  });

  it("delegates getOne with extracted actor", async () => {
    const req = {
      headers: {
        "x-user-id": "esp-1",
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
      { id: "esp-1", role: "ESPECIALISTA_UGEL", institution: null },
      "IE-001",
      "2026-11",
    );
  });

  it("delegates list with extracted actor and period query", async () => {
    const req = {
      headers: {
        "x-user-id": "pers-1",
        "x-user-role": "ESPECIALISTA_UGEL",
      },
    };
    (mockService.listSubmissions as any).mockResolvedValue([]);

    await controller.list(req, "2026-11");
    expect(mockService.listSubmissions).toHaveBeenCalledWith(
      { id: "pers-1", role: "ESPECIALISTA_UGEL", institution: null },
      "2026-11",
    );
  });
});
