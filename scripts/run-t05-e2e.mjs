import { writeFile } from "node:fs/promises";
import { verifyIngest } from "./verify-t05-ingest.mjs";
import { SEED_SPECIALIST_EMAIL, bearer, deviceSerialForIe, freshTimestamp, loginToken } from "./lib/auth.mjs";

const GATEWAY_URL = process.env.GATEWAY_URL ?? "http://localhost:3001";
const REPORTING_URL = process.env.REPORTING_URL ?? "http://localhost:3004";
const TEMPO_URL = process.env.TEMPO_URL ?? "http://localhost:3200";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let staffToken;

async function getIeDashboard(ieId, date) {
  const res = await fetch(`${REPORTING_URL}/api/v1/dashboards/ie/${ieId}?date=${date}`, { headers: bearer(staffToken) });
  if (!res.ok) throw new Error(`Dashboard request failed with status ${res.status}`);
  return await res.json();
}

async function main() {
  console.log("--- Starting T05 E2E Verification ---");
  staffToken = await loginToken(SEED_SPECIALIST_EMAIL);

  // Choose target institution and date
  // Looking for an IE and date with remaining slots
  const targetIe = "IE-005";
  // Default to today (UTC) so marks stay inside the 72 h ingestion window.
  const targetDate = process.env.T05_DATE ?? new Date().toISOString().slice(0, 10);
  const userPin = "D-017"; // docente 17 of IE-005 (has consent OTORGADO)
  const timestamp = freshTimestamp(targetDate, "12:00:00"); // unique per run; replayed unchanged below

  console.log(`Target: ${targetIe} on ${targetDate} for worker ${userPin}`);

  // 1. Snapshot BEFORE
  const before = await getIeDashboard(targetIe, targetDate);
  console.log(`Before snapshot: presentes=${before.presentes}, faltas=${before.faltas}, total=${before.total}`);

  // 2. Generate Trace Context (W3C traceparent)
  const traceId = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  const spanId = Array.from({ length: 16 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  const traceparent = `00-${traceId}-${spanId}-01`;
  const deviceSerial = deviceSerialForIe(targetIe); // registered device of the IE (SIM-0005 for IE-005)

  const payload = {
    deviceSerial,
    ieId: targetIe,
    marks: [{ userPin, type: "IN", deviceTimestamp: timestamp }],
  };

  console.log(`Sending mark with traceparent: ${traceparent}`);

  // 3. First Submission (Expect accepted: 1)
  const res1 = await fetch(`${GATEWAY_URL}/api/v1/ingest/simulate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      traceparent,
    },
    body: JSON.stringify(payload),
  });
  const accepted = await res1.json();
  console.log("First ingest response:", accepted);

  // Poll for projection to update (waiting up to 10 seconds)
  let first = null;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    await sleep(500);
    first = await getIeDashboard(targetIe, targetDate);
    if (first.presentes === before.presentes + 1) {
      break;
    }
  }
  console.log(`First projection snapshot: presentes=${first?.presentes}, faltas=${first?.faltas}`);

  // 4. Repeated Submission (Expect duplicatesInWindow: 1)
  console.log("Replaying identical mark...");
  const res2 = await fetch(`${GATEWAY_URL}/api/v1/ingest/simulate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      traceparent,
    },
    body: JSON.stringify(payload),
  });
  const duplicate = await res2.json();
  console.log("Replay ingest response:", duplicate);

  // Wait to ensure replay does not alter projection
  await sleep(1000);
  const replay = await getIeDashboard(targetIe, targetDate);
  console.log(`Replay projection snapshot: presentes=${replay?.presentes}`);

  // 5. Fetch Trace from Tempo
  console.log(`Fetching trace from Tempo for traceId: ${traceId}...`);
  let tempo = null;
  for (let attempt = 1; attempt <= 10; attempt++) {
    try {
      const tempoRes = await fetch(`${TEMPO_URL}/api/traces/${traceId}`);
      if (tempoRes.ok) {
        tempo = await tempoRes.json();
        if (tempo && (tempo.batches || tempo.resourceSpans)) {
          console.log(`Trace found in Tempo on attempt ${attempt}`);
          break;
        }
      }
    } catch (e) {
      // retry
    }
    await sleep(1000);
  }

  if (!tempo) {
    throw new Error(`Trace ${traceId} not found in Tempo after 10 attempts`);
  }

  const evidence = {
    institution: targetIe,
    date: targetDate,
    accepted,
    duplicate,
    before,
    first,
    replay,
    traceId,
    tempo,
  };

  const evidencePath = "/tmp/t05-evidence.json";
  await writeFile(evidencePath, JSON.stringify(evidence, null, 2), "utf8");
  console.log(`Evidence saved to ${evidencePath}`);

  // 6. Verify with T05 ingest and causal trace validator
  const causalSpanIds = verifyIngest(evidence);
  console.log("=== T05 VERIFICATION PASSED ===");
  console.log("Trace ID:", traceId);
  console.log("Causal Spans:", causalSpanIds);
}

main().catch((err) => {
  console.error("T05 E2E failed:", err);
  process.exit(1);
});
