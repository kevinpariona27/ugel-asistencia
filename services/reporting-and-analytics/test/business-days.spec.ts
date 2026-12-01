import { describe, expect, it } from "vitest";
import { classifyDeadline, remissionDeadline } from "../src/business-days";

// specs/005 SR-1/SR-2: third business day of the following month (R.S.G. 326-2017-MINEDU 6.2.1).
const nonWorking = new Set([
  "2026-01-01", "2026-01-02", "2026-04-02", "2026-04-03", "2026-12-08", "2026-12-09", "2026-12-25", "2027-01-01",
]);

describe("remissionDeadline", () => {
  it.each([
    ["2026-11", "2026-12-03"], // Tue 1, Wed 2, Thu 3
    ["2025-12", "2026-01-07"], // Thu 1 holiday, Fri 2 public-sector non-working day
    ["2026-03", "2026-04-07"], // Wed 1, Holy Thursday and Friday skipped, Mon 6, Tue 7
    ["2026-12", "2027-01-06"], // Fri 1 holiday, weekend skipped
    ["2026-01", "2026-02-04"], // Feb 2026 starts on Sunday
  ])("for period %s is %s", (period, expected) => {
    expect(remissionDeadline(period, nonWorking).date).toBe(expected);
  });

  it("ends at midnight Lima time (UTC-5) of the deadline date", () => {
    expect(remissionDeadline("2026-11", nonWorking).endsAt.toISOString()).toBe("2026-12-04T05:00:00.000Z");
  });

  it("rejects an invalid period", () => {
    expect(() => remissionDeadline("2026-13", nonWorking)).toThrow();
  });
});

describe("classifyDeadline", () => {
  const deadline = remissionDeadline("2026-11", nonWorking);
  it.each([
    ["2026-12-03T23:00:00-05:00", null, "A_TIEMPO"],
    ["2026-12-04T00:00:01-05:00", null, "FUERA_DE_PLAZO"],
    [null, "2026-12-03T12:00:00-05:00", "EN_PLAZO"],
    [null, "2026-12-04T00:00:01-05:00", "VENCIDO"],
  ])("first submission %s at %s is %s", (submittedAt, now, expected) => {
    expect(classifyDeadline(deadline, submittedAt ? new Date(submittedAt) : null, new Date(now ?? "2027-01-01T00:00:00Z")))
      .toBe(expected);
  });
});
