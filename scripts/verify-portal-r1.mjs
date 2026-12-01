#!/usr/bin/env node
// specs/003 acceptance: director justifies an absence, Personal decides it and Formato 01 reflects
// the decision; cross-IE access, a second decision and invalid input are rejected.
// Runs only against a fresh local synthetic stack (loopback services, synthetic accounts).
const HOUR = 3600 * 1000;
const IE = "IE-001";
const OTHER_IE = "IE-002";
const PIN = process.env.R1_PIN ?? "D-002";

class VerificationError extends Error {}
const check = (condition, message) => { if (!condition) throw new VerificationError(message); };

function origin(portVar, fallback) {
  const port = Number(process.env[portVar] ?? fallback);
  check(Number.isInteger(port) && port > 0 && port < 65536, `${portVar} must be a valid port`);
  return `http://127.0.0.1:${port}`;
}

async function call(base, path, { token, method = "GET", body, status = 200, label } = {}) {
  const response = await fetch(base + path, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  check(response.status === status, `${label ?? path}: HTTP ${response.status}; expected ${status}`);
  const text = await response.text();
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
  check(process.env.R1_SYNTHETIC === "true", "set R1_SYNTHETIC=true only for a fresh local synthetic stack");
  const password = process.env.SYNTHETIC_DEMO_PASSWORD ?? process.env.SEED_USER_PASSWORD;
  check(Boolean(password), "set SEED_USER_PASSWORD (synthetic accounts)");
  const gateway = origin("PORT_GATEWAY", 3001);
  const engine = origin("PORT_ENGINE", 3002);
  const directory = origin("PORT_DIRECTORY", 3003);
  const reporting = origin("PORT_REPORTING", 3004);
  const timeout = Number(process.env.R1_TIMEOUT_MS ?? 30_000);

  const date = process.env.R1_MARK_DATE ?? new Date(Date.now() - 24 * HOUR).toISOString().slice(0, 10);
  const period = date.slice(0, 7);
  check(/^\d{4}-\d{2}-\d{2}$/.test(date), "R1_MARK_DATE must be YYYY-MM-DD");

  const login = async (email) => (await call(directory, "/api/v1/auth/login", { method: "POST", status: 201, body: { email, password }, label: `login ${email}` })).token;
  const [director, otherDirector, staff] = await Promise.all([
    login("director.ie001@ugel.gob.pe"), login("director.ie002@ugel.gob.pe"), login("especialista@ugel.gob.pe"),
  ]);

  // 1. A mark far beyond the maximum tolerance becomes a pending unjustified absence.
  const ingest = await call(gateway, "/api/v1/ingest/simulate", {
    method: "POST", status: 201, label: "synthetic late mark",
    body: { deviceSerial: "SIM-0001", ieId: IE, marks: [{ userPin: PIN, type: "IN", deviceTimestamp: `${date}T12:00:00.000Z` }] },
  });
  check(ingest?.accepted === 1, `late mark not accepted: ${JSON.stringify(ingest)}`);
  const monthPath = `/api/v1/incidences/${IE}/month/${period}`;
  const closing = await waitFor("pending absence in the monthly closing", timeout,
    () => call(engine, monthPath, { token: director, label: "director monthly closing" }),
    (c) => c?.incidencias?.some((i) => i.docentePin === PIN && i.fecha === date && i.tipo === "FALTA_INJUSTIFICADA" && i.estado === "PENDIENTE"));
  check(closing.sinDatos === false && closing.pendientes >= 1, "closing must report data and at least one pending incidence");
  console.log("R1: pending absence visible to the director");

  const format01 = () => call(reporting, `/api/v1/reports/${IE}/${period}/format01`, { token: staff, label: "Formato 01" });
  const before = await waitFor("absence projected into Formato 01", timeout, format01,
    (r) => r?.filas?.some((f) => f.docentePin === PIN && f.inasistenciasInjustificadas >= 1));
  const rowBefore = before.filas.find((f) => f.docentePin === PIN);

  // 2. Isolation: the other IE's director cannot read or justify this IE.
  await call(engine, monthPath, { token: otherDirector, status: 403, label: "cross-IE closing read" });
  await call(engine, "/api/v1/justifications", {
    token: otherDirector, method: "POST", status: 403, label: "cross-IE justification",
    body: { ieId: IE, docentePin: PIN, fechaOmision: date, motivo: "Intento ajeno" },
  });
  await call(engine, monthPath, { status: 401, label: "anonymous closing read" });

  // 3. The director justifies; Personal sees it pending; directors cannot decide.
  const filed = await call(engine, "/api/v1/justifications", {
    token: director, method: "POST", status: 201, label: "justification",
    body: { ieId: IE, docentePin: PIN, fechaOmision: date, motivo: "Constancia médica sintética" },
  });
  check(filed?.admisible === true && filed.id > 0, `justification not admitted: ${JSON.stringify(filed)}`);
  const pending = await call(engine, `/api/v1/justifications/pending?periodo=${period}`, { token: staff, label: "Personal inbox" });
  check(pending.some((p) => p.id === filed.id && p.estado === "PENDIENTE"), "justification missing from Personal inbox");
  await call(engine, `/api/v1/justifications/pending?periodo=${period}`, { token: director, status: 403, label: "director reading Personal inbox" });
  const decisionPath = `/api/v1/justifications/${filed.id}/decision`;
  await call(engine, decisionPath, { token: director, method: "POST", status: 403, label: "director decision", body: { decision: "APROBADO", motivo: "No corresponde" } });
  await call(engine, decisionPath, { token: staff, method: "POST", status: 400, label: "decision without reason", body: { decision: "APROBADO", motivo: " " } });

  // 4. Personal approves once; a second decision is rejected without changing history.
  const decided = await call(engine, decisionPath, {
    token: staff, method: "POST", status: 201, label: "Personal decision", body: { decision: "APROBADO", motivo: "Constancia válida" },
  });
  check(decided?.estado === "APROBADO" && decided.incidenciasJustificadas === 1, `unexpected decision result: ${JSON.stringify(decided)}`);
  await call(engine, decisionPath, { token: staff, method: "POST", status: 409, label: "second decision", body: { decision: "RECHAZADO", motivo: "Cambio de opinión" } });
  const listed = await call(engine, `/api/v1/justifications/${IE}/${period}`, { token: director, label: "justifications with history" });
  const record = listed.find((j) => j.id === filed.id);
  check(record?.estado === "APROBADO" && record.historial.length === 1 && record.historial[0].motivo === "Constancia válida",
    "history must hold exactly the accepted decision");
  const after = await call(engine, monthPath, { token: director, label: "closing after decision" });
  check(after.incidencias.some((i) => i.docentePin === PIN && i.fecha === date && i.estado === "JUSTIFICADA"), "incidence not JUSTIFICADA");
  console.log("R1: decision stored once with history; second decision rejected (409)");

  // 5. Formato 01 of the same IE and period reflects the decision.
  const reconciled = await waitFor("decision reflected in Formato 01", timeout, format01, (r) => {
    const row = r?.filas?.find((f) => f.docentePin === PIN);
    return row && row.inasistenciasInjustificadas === rowBefore.inasistenciasInjustificadas - 1
      && row.inasistenciasJustificadas === rowBefore.inasistenciasJustificadas + 1;
  });
  const rowAfter = reconciled.filas.find((f) => f.docentePin === PIN);
  console.log(`R1: Formato 01 ${PIN} unjustified ${rowBefore.inasistenciasInjustificadas} -> ${rowAfter.inasistenciasInjustificadas}, justified ${rowBefore.inasistenciasJustificadas} -> ${rowAfter.inasistenciasJustificadas}`);
  console.log("R1: PASS — justification, decision and reconciliation verified; cross-IE access denied");
}

try {
  await verify();
} catch (error) {
  console.error(`R1: FAIL — ${error instanceof VerificationError ? error.message : error?.message ?? "unexpected error"}`);
  process.exitCode = 1;
}
