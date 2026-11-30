import "reflect-metadata";
import { beforeEach, describe, expect, it, vi } from "vitest";

const quarantined: Array<{ raw: string; reason: string }> = [];
vi.mock("../src/db", () => ({
  quarantineRaw: async (raw: string, reason: string) => { quarantined.push({ raw, reason }); return quarantined.length; },
  getQuarantined: async () => [],
  recordAccessAudit: async () => {},
}));

const { IngestController } = await import("../src/ingest.controller");
const { IdempotencyService } = await import("../src/idempotency.service");

const stored: Array<{ status: string; reviewReason: string | null }> = [];
const store = {
  find: async () => null,
  insert: async (r: { status: string; reviewReason: string | null }) => { stored.push(r); },
  recordDuplicateInWindow: async () => {},
  recordDuplicateOutsideWindow: async () => {},
};

function controller(consent: { granted: boolean; reason?: string }) {
  return new IngestController(
    { publishAttendance: async () => {} } as never,
    new IdempotencyService(store as never),
    { checkConsent: async () => consent } as never,
    { resolve: async () => "IE-001" } as never,
  );
}

const goodMark = { userPin: "1", type: "IN", deviceTimestamp: new Date().toISOString() };

beforeEach(() => { quarantined.length = 0; stored.length = 0; });

describe("ingest mark validation (SR-3)", () => {
  it("quarantines null and non-object marks without a 500 and keeps processing the rest", async () => {
    const res = await controller({ granted: true }).simulate(
      { deviceSerial: "SIM-0001", marks: [goodMark, null, 5, "x", [1], goodMark] } as never,
    );
    expect(res.quarantined).toBe(4);
    expect(res.accepted).toBe(2);
    expect(quarantined.every((q) => q.reason === "invalid_mark_schema")).toBe(true);
  });
});

describe("consent review reasons (SR-4)", () => {
  it.each([
    [{ granted: false, reason: "consent_unavailable" }, "consent_unavailable"],
    [{ granted: false, reason: "consent_service_unauthorized" }, "consent_service_unauthorized"],
    [{ granted: false, reason: "consent_required_or_revoked" }, "consent_required_or_revoked"],
    [{ granted: false }, "consent_required_or_revoked"],
  ])("stores the consent reason %j as %s and keeps the mark FOR_REVIEW", async (consent, expected) => {
    const res = await controller(consent).simulate({ deviceSerial: "SIM-0001", marks: [goodMark] } as never);
    expect(res.forReview).toBe(1);
    expect(stored).toEqual([expect.objectContaining({ status: "FOR_REVIEW", reviewReason: expected })]);
  });
});
