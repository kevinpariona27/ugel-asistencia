import assert from "node:assert/strict";
import test from "node:test";
import { verifyProjection } from "./verify-t05-ingest.mjs";

test("requires one new present worker and rejects a changed replay projection", () => {
  const before = { ieId: "IE-001", fecha: "2026-11-19", presentes: 0, faltas: 1, total: 1 };
  const first = { ...before, presentes: 1, faltas: 0, sin_datos: false };
  const valid = { before, first, replay: { ...first } };
  assert.doesNotThrow(() => verifyProjection("IE-001", "2026-11-19", valid));
  assert.throws(() => verifyProjection("IE-001", "2026-11-19", { ...valid, replay: { ...first, presentes: 2 } }), /Replay/);
  assert.throws(() => verifyProjection("IE-001", "2026-11-19", { ...valid, first: { ...first, ieId: "IE-002" } }), /institution/);
  assert.throws(() => verifyProjection("IE-001", "2026-11-19", { ...valid, first: { ...first, sin_datos: true } }), /confirmed/);
});

test("combined evidence rejects a replay reported as accepted", async () => {
  const { verifyIngest } = await import("./verify-t05-ingest.mjs");
  const traceId = "1234567890abcdef1234567890abcdef";
  const g = "1111111111111111", e = "2222222222222222", r = "3333333333333333";
  const makeBatch = (service, spanId, parentSpanId) => ({
    resource: { attributes: [{ key: "service.name", value: { stringValue: service } }] },
    scopeSpans: [{ spans: [{ traceId, spanId, parentSpanId }] }],
  });
  const before = { ieId: "IE-001", fecha: "2026-11-19", presentes: 0, faltas: 1, total: 1 };
  const first = { ...before, presentes: 1, faltas: 0, sin_datos: false };
  const evidence = {
    institution: before.ieId, date: before.fecha, before, first, replay: first, traceId,
    accepted: { accepted: 1, duplicatesInWindow: 0, total: 1 },
    duplicate: { accepted: 0, duplicatesInWindow: 1, total: 1 },
    tempo: { batches: [makeBatch("biometric-gateway", g), makeBatch("attendance-engine", e, g), makeBatch("reporting-and-analytics", r, e)] },
  };
  assert.deepEqual(verifyIngest(evidence), [g, e, r]);
  assert.throws(() => verifyIngest({ ...evidence, duplicate: evidence.accepted }), /one duplicate/);
});
