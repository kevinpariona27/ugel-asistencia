#!/usr/bin/env node
// specs/004 acceptance: a director remits version 1, Personal observes it with a reason, the director
// corrects the closing and remits version 2; both receipts stay readable and the tracking reflects each state.
// Runs only against a fresh local synthetic stack (loopback services, synthetic accounts).
import { createHash } from "node:crypto";

const HOUR = 3600 * 1000;
const IE = "IE-001";
const PIN = process.env.R2_PIN ?? "D-003";

class VerificationError extends Error {}
const check = (condition, message) => { if (!condition) throw new VerificationError(message); };

function origin(portVar, fallback) {
  const port = Number(process.env[portVar] ?? fallback);
  check(Number.isInteger(port) && port > 0 && port < 65536, `${portVar} must be a valid port`);
  return `http://127.0.0.1:${port}`;
}

async function request(base, path, { token, method = "GET", body, status = 200, label } = {}) {
  const response = await fetch(base + path, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  check(response.status === status, `${label ?? path}: HTTP ${response.status}; expected ${status}`);
  return response;
}

async function call(base, path, options) {
  const text = await (await request(base, path, options)).text();
  return text ? JSON.parse(text) : null;
}

async function waitFor(label, timeoutMs, read, accept) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await read();
    if (accept(last)) return last;
    await new Promise((done) => setTimeout(done, 500));
  }
  throw new VerificationError(`${label}: not observed within ${timeoutMs} ms`);
}

async function verify() {
  check(process.env.R2_SYNTHETIC === "true", "set R2_SYNTHETIC=true only for a fresh local synthetic stack");
  const password = process.env.SYNTHETIC_DEMO_PASSWORD ?? process.env.SEED_USER_PASSWORD;
  check(Boolean(password), "set SEED_USER_PASSWORD (synthetic accounts)");
  const gateway = origin("PORT_GATEWAY", 3001);
  const engine = origin("PORT_ENGINE", 3002);
  const directory = origin("PORT_DIRECTORY", 3003);
  const reporting = origin("PORT_REPORTING", 3004);
  const timeout = Number(process.env.R2_TIMEOUT_MS ?? 30_000);

  const date = process.env.R2_MARK_DATE ?? new Date(Date.now() - 24 * HOUR).toISOString().slice(0, 10);
  check(/^\d{4}-\d{2}-\d{2}$/.test(date), "R2_MARK_DATE must be YYYY-MM-DD");
  const period = date.slice(0, 7);

  const login = async (email) => (await call(directory, "/api/v1/auth/login", { method: "POST", status: 201, body: { email, password }, label: `login ${email}` })).token;
  const [director, otherDirector, staff] = await Promise.all([
    login("director.ie001@ugel.gob.pe"), login("director.ie002@ugel.gob.pe"), login("especialista@ugel.gob.pe"),
  ]);
  const submissions = "/api/v1/submissions/monthly";
  const detailPath = `${submissions}/${IE}/${period}`;

  // 1. A pending unjustified absence gives the closing a known correction to make.
  const ingest = await call(gateway, "/api/v1/ingest/simulate", {
    method: "POST", status: 201, label: "synthetic late mark",
    body: { deviceSerial: "SIM-0001", ieId: IE, marks: [{ userPin: PIN, type: "IN", deviceTimestamp: `${date}T12:00:00.000Z` }] },
  });
  check(ingest?.accepted === 1, `late mark not accepted: ${JSON.stringify(ingest)}`);
  const format01 = () => call(reporting, `/api/v1/reports/${IE}/${period}/format01`, { token: staff, label: "Formato 01" });
  const before = await waitFor("absence projected into Formato 01", timeout, format01,
    (r) => r?.filas?.some((f) => f.docentePin === PIN && f.inasistenciasInjustificadas >= 1));
  const rowBefore = before.filas.find((f) => f.docentePin === PIN);

  async function exportVersion(label) {
    const response = await request(reporting, `/api/v1/reports/${IE}/${period}/format01/export`, { token: director, label });
    const checksum = response.headers.get("x-checksum-sha256");
    check(/^[0-9a-f]{64}$/.test(checksum ?? ""), `${label}: missing checksum`);
    check(createHash("sha256").update(Buffer.from(await response.arrayBuffer())).digest("hex") === checksum, `${label}: checksum mismatch`);
    return checksum;
  }

  // 2. Version 1 is remitted and appears as REMITIDO in Personal's tracking.
  const v1 = await exportVersion("export version 1");
  const first = await call(reporting, submissions, {
    token: director, method: "POST", status: 201, label: "remit version 1", body: { institution: IE, period, version: v1, declaracionJurada: true },
  });
  check(first?.status === "created" && first.submission?.numero_version === 1, `unexpected first remission: ${JSON.stringify(first)}`);
  const trackingPath = `${submissions}/tracking?period=${period}`;
  const tracked = await call(reporting, trackingPath, { token: staff, label: "Personal tracking" });
  check(tracked.institutions.some((i) => i.institution === IE && i.estado === "REMITIDO"), "IE-001 not REMITIDO in tracking");
  await call(reporting, trackingPath, { token: director, status: 403, label: "director reading tracking" });
  await call(reporting, trackingPath, { status: 401, label: "anonymous tracking" });
  console.log(`R2: version 1 remitted (${first.receipt}) and tracked as REMITIDO`);

  // 3. Only Personal observes, with a reason; a repeated observation is rejected.
  const observePath = `${detailPath}/observation`;
  await call(reporting, observePath, { token: director, method: "POST", status: 403, label: "director observation", body: { motivo: "No corresponde" } });
  await call(reporting, observePath, { token: otherDirector, method: "POST", status: 403, label: "cross-IE observation", body: { motivo: "No corresponde" } });
  await call(reporting, observePath, { token: staff, method: "POST", status: 400, label: "observation without reason", body: { motivo: "  " } });
  const reason = `Justificar la inasistencia de ${PIN} del ${date}`;
  const observed = await call(reporting, observePath, { token: staff, method: "POST", status: 201, label: "observation", body: { motivo: reason, numero_version: 1 } });
  check(observed?.submission?.estado === "OBSERVADO", `close not OBSERVADO: ${JSON.stringify(observed)}`);
  await call(reporting, observePath, { token: staff, method: "POST", status: 409, label: "second observation", body: { motivo: "Otra observación", numero_version: 1 } });
  const seen = await call(reporting, detailPath, { token: director, label: "director reads the observation" });
  check(seen.submission.estado === "OBSERVADO" && seen.submission.observacion === reason, "director must see the observation reason");
  await call(reporting, detailPath, { token: otherDirector, status: 403, label: "cross-IE detail" });
  console.log("R2: Personal observed version 1; repeated, empty and director observations rejected");

  // 4. The director corrects (justification approved by Personal) and cannot remit the observed version again.
  await call(reporting, submissions, {
    token: director, method: "POST", status: 409, label: "remit the observed version", body: { institution: IE, period, version: v1, declaracionJurada: true },
  });
  const filed = await call(engine, "/api/v1/justifications", {
    token: director, method: "POST", status: 201, label: "justification",
    body: { ieId: IE, docentePin: PIN, fechaOmision: date, motivo: "Constancia médica sintética" },
  });
  check(filed?.admisible === true, `justification not admitted: ${JSON.stringify(filed)}`);
  await call(engine, `/api/v1/justifications/${filed.id}/decision`, {
    token: staff, method: "POST", status: 201, label: "Personal approval", body: { decision: "APROBADO", motivo: "Constancia válida" },
  });
  await waitFor("correction reflected in Formato 01", timeout, format01, (r) => {
    const row = r?.filas?.find((f) => f.docentePin === PIN);
    return row && row.inasistenciasJustificadas === rowBefore.inasistenciasJustificadas + 1;
  });

  // 5. Version 2 gets a new receipt; version 1 and its receipt remain readable.
  const v2 = await exportVersion("export version 2");
  check(v2 !== v1, "the corrected Formato 01 must produce a different version");
  const second = await call(reporting, submissions, {
    token: director, method: "POST", status: 201, label: "remit version 2", body: { institution: IE, period, version: v2, declaracionJurada: true },
  });
  check(second?.status === "resubmitted" && second.submission?.numero_version === 2 && second.receipt !== first.receipt,
    `unexpected second remission: ${JSON.stringify(second)}`);
  const detail = await call(reporting, detailPath, { token: staff, label: "detail with versions" });
  check(JSON.stringify(detail.versions.map((v) => [v.numero_version, v.receipt])) === JSON.stringify([[1, first.receipt], [2, second.receipt]]),
    `versions must keep both receipts: ${JSON.stringify(detail.versions)}`);
  const actions = detail.history.map((h) => h.action);
  check(JSON.stringify(actions) === JSON.stringify(["SUBMITTED", "OBSERVED", "RESUBMITTED"]), `unexpected history: ${actions}`);
  check(detail.history[1].motivo === reason, "observation reason missing from history");
  const finalTracking = await call(reporting, trackingPath, { token: staff, label: "final tracking" });
  check(finalTracking.institutions.some((i) => i.institution === IE && i.estado === "REMITIDO" && i.numero_version === 2),
    "tracking must show IE-001 REMITIDO at version 2");
  await call(reporting, observePath, {
    token: staff, method: "POST", status: 409, label: "stale observation of version 1", body: { motivo: "Pantalla desactualizada", numero_version: 1 },
  });
  console.log(`R2: version 2 remitted (${second.receipt}); versions 1 and 2 readable with ordered history`);
  console.log("R2: PASS — observation, correction and new version verified; access rules enforced");
}

try {
  await verify();
} catch (error) {
  console.error(`R2: FAIL — ${error instanceof VerificationError ? error.message : error?.message ?? "unexpected error"}`);
  process.exitCode = 1;
}
