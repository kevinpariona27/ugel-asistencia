import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { verifyTrace } from "./verify-t05-trace.mjs";

export function verifyProjection(institution, date, { before, first, replay }) {
  for (const snapshot of [before, first, replay]) {
    if (snapshot?.ieId !== institution || snapshot.fecha?.slice(0, 10) !== date) {
      throw new Error("Projection does not match the selected institution and date");
    }
    for (const field of ["presentes", "faltas", "total"]) {
      if (!Number.isSafeInteger(snapshot[field]) || snapshot[field] < 0) {
        throw new Error("Projection has invalid counts");
      }
    }
  }
  if (first.sin_datos !== false || replay.sin_datos !== false) {
    throw new Error("Projection after acceptance and replay must contain confirmed data");
  }
  if (first.presentes !== before.presentes + 1) throw new Error("Acceptance must add exactly one present worker");
  if (["presentes", "faltas", "total"].some((field) => replay[field] !== first[field])) {
    throw new Error("Replay changed the projection counts");
  }
}

export function verifyIngest(evidence) {
  const { institution, date, accepted, duplicate, traceId, tempo } = evidence;
  if (typeof institution !== "string" || !institution.trim() ||
      typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Institution and date are required");
  if (accepted?.accepted !== 1 || accepted.duplicatesInWindow !== 0 || accepted.total !== 1) {
    throw new Error("The first submission must accept exactly one mark");
  }
  if (duplicate?.accepted !== 0 || duplicate.duplicatesInWindow !== 1 || duplicate.total !== 1) {
    throw new Error("The repeated submission must report exactly one duplicate");
  }
  verifyProjection(institution, date, evidence);
  return verifyTrace(traceId, tempo);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [, , file] = process.argv;
    if (!file) throw new Error("Usage: node scripts/verify-t05-ingest.mjs <evidence.json>");
    const data = JSON.parse(await readFile(file, "utf8"));
    console.log(JSON.stringify({ traceId: data.traceId, causalSpanIds: verifyIngest(data) }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
