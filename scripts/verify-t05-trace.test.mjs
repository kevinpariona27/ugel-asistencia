import assert from "node:assert/strict";
import test from "node:test";
import { verifyTrace } from "./verify-t05-trace.mjs";

const traceId = "1234567890abcdef1234567890abcdef";
const [gateway, engine, reporting] = ["biometric-gateway", "attendance-engine", "reporting-and-analytics"];
function batch(service, spanId, parentSpanId, id = traceId) {
  return {
    resource: { attributes: [{ key: "service.name", value: { stringValue: service } }] },
    scopeSpans: [{ spans: [{ traceId: id, spanId, parentSpanId }] }],
  };
}
const g = "1111111111111111", e = "2222222222222222", r = "3333333333333333";
test("requires one causal trace through all three services", () => {
  const batches = [batch(gateway, g), batch(engine, e, g), batch(reporting, r, e)];
  assert.deepEqual(verifyTrace(traceId, { batches }), [g, e, r]);
  assert.throws(() => verifyTrace(traceId, { batches: [batches[0], batches[1], batch(reporting, r, g)] }), /causal/);
  assert.throws(() => verifyTrace(traceId, { batches: [batches[0], batches[1], batch(reporting, r, e, "a".repeat(32))] }), /causal/);
});
