import { expect, it } from "vitest";
import { decideSubmission } from "../src/monthly-submission";

const draft = { institution: "IE-001", period: "2026-11", version: "report-1" };
const director = { id: "director-1", role: "DIRECTOR_IE", institution: "IE-001" };
const now = "2026-11-19T15:00:00Z";

it("accepts a scoped draft, replays the same version, and rejects replacements and actors outside scope", () => {
  const first = decideSubmission(director, draft, null, now);
  expect(first).toEqual({ kind: "created", submission: { ...draft, submittedBy: director.id, submittedAt: now } });
  if (first.kind !== "created") throw new Error("Expected a new submission");
  const record = first.submission;
  expect(decideSubmission(director, draft, record, "2026-11-20T15:00:00Z")).toEqual({ kind: "replayed", submission: record });
  expect(decideSubmission(director, { ...draft, version: "report-2" }, record, now)).toEqual({ kind: "conflict" });
  expect(decideSubmission({ ...director, institution: "IE-002" }, draft, record, now)).toEqual({ kind: "forbidden" });
  expect(decideSubmission({ ...director, role: "ESPECIALISTA_UGEL" }, draft, null, now)).toEqual({ kind: "forbidden" });
});
