type MonthlyDraft = Readonly<{ institution: string; period: string; version: string }>;
type Actor = Readonly<{ id: string; role: string; institution: string | null }>;
type Submission = MonthlyDraft & Readonly<{ submittedBy: string; submittedAt: string }>;
type Decision =
  | { kind: "created" | "replayed"; submission: Submission }
  | { kind: "forbidden" | "conflict" };

export function decideSubmission(
  actor: Actor,
  draft: MonthlyDraft,
  existing: Submission | null,
  submittedAt: string,
): Decision {
  if (actor.role !== "DIRECTOR_IE" || !actor.institution || actor.institution !== draft.institution) {
    return { kind: "forbidden" };
  }
  if (existing) {
    if (existing.institution !== draft.institution || existing.period !== draft.period || existing.version !== draft.version) {
      return { kind: "conflict" };
    }
    return { kind: "replayed", submission: existing };
  }
  return { kind: "created", submission: {
    institution: draft.institution, period: draft.period, version: draft.version,
    submittedBy: actor.id, submittedAt,
  } };
}
