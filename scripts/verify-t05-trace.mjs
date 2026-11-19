import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

function otlpId(value, bytes) {
  if (typeof value !== "string") return null;
  if (value.length === bytes * 2 && /^[a-f0-9]+$/i.test(value)) {
    return /^0+$/.test(value) ? null : value.toLowerCase();
  }
  const buffer = Buffer.from(value, "base64");
  return buffer.length === bytes && buffer.toString("base64") === value && buffer.some(Boolean)
    ? buffer.toString("hex")
    : null;
}

export function verifyTrace(traceId, payload) {
  if (!/^[0-9a-f]{32}$/i.test(traceId) || /^0+$/.test(traceId)) throw new Error("Expected a nonzero hexadecimal trace ID");
  const spans = new Map();
  for (const batch of payload.batches ?? payload.resourceSpans ?? []) {
    const service = batch.resource?.attributes?.find(({ key }) => key === "service.name")?.value?.stringValue;
    for (const scope of batch.scopeSpans ?? batch.instrumentationLibrarySpans ?? []) {
      for (const span of scope.spans ?? []) {
        const id = otlpId(span.spanId, 8);
        if (!id || otlpId(span.traceId, 16) !== traceId.toLowerCase()) continue;
        spans.set(id, { service, parentId: otlpId(span.parentSpanId, 8) });
      }
    }
  }
  for (const [reporting, span] of spans) {
    if (span.service !== "reporting-and-analytics") continue;
    let cursor = span.parentId;
    const seen = new Set([reporting]);
    let engine;
    while (cursor && spans.has(cursor) && !seen.has(cursor)) {
      seen.add(cursor);
      const ancestor = spans.get(cursor);
      if (!engine && ancestor.service === "attendance-engine") engine = cursor;
      if (engine && ancestor.service === "biometric-gateway") return [cursor, engine, reporting];
      cursor = ancestor.parentId;
    }
  }
  throw new Error("No causal gateway → attendance engine → reporting path for this trace ID");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [, , traceId, file] = process.argv;
    if (!traceId || !file) throw new Error("Usage: node scripts/verify-t05-trace.mjs <trace-id> <tempo-response.json>");
    const causalSpanIds = verifyTrace(traceId, JSON.parse(await readFile(file, "utf8")));
    console.log(JSON.stringify({ traceId, causalSpanIds }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
