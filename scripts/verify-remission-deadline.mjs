#!/usr/bin/env node
// specs/005 acceptance: remission deadline from the non-working calendar, mandatory sworn statement and
// visado of a single-teacher school's current version. Runs only against a fresh local synthetic stack.
import { createHash } from "node:crypto";

const HOUR = 3600 * 1000;
const IE = "IE-002";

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

/** Independent re-implementation of the rule: third Monday-to-Friday working day of the following month. */
function expectedDeadline(period, nonWorking) {
  const [year, month] = period.split("-").map(Number);
  const day = new Date(Date.UTC(year, month, 1));
  for (let counted = 0; ; day.setUTCDate(day.getUTCDate() + 1)) {
    const iso = day.toISOString().slice(0, 10);
    if (day.getUTCDay() % 6 !== 0 && !nonWorking.has(iso) && ++counted === 3) return iso;
  }
}

async function verify() {
  check(process.env.R5_SYNTHETIC === "true", "set R5_SYNTHETIC=true only for a fresh local synthetic stack");
  const password = process.env.SYNTHETIC_DEMO_PASSWORD ?? process.env.SEED_USER_PASSWORD;
  check(Boolean(password), "set SEED_USER_PASSWORD (synthetic accounts)");
  const directory = origin("PORT_DIRECTORY", 3003);
  const reporting = origin("PORT_REPORTING", 3004);
  const period = process.env.R5_PERIOD ?? new Date(Date.now() - 24 * HOUR).toISOString().slice(0, 7);
  check(/^\d{4}-(0[1-9]|1[0-2])$/.test(period), "R5_PERIOD must be YYYY-MM");

  const login = async (email) => (await call(directory, "/api/v1/auth/login", { method: "POST", status: 201, body: { email, password }, label: `login ${email}` })).token;
  const [director, otherDirector, staff, admin] = await Promise.all([
    login("director.ie002@ugel.gob.pe"), login("director.ie001@ugel.gob.pe"), login("especialista@ugel.gob.pe"), login("admin@ugel.gob.pe"),
  ]);
  const submissions = "/api/v1/submissions/monthly";
  const closePath = `${submissions}/${IE}/${period}`;
  const config = "/api/v1/remission-config";

  // 1. The deadline follows the stored calendar; only the administrator edits it.
  const nextYear = String(Number(period.slice(0, 4)) + (period.endsWith("-12") ? 1 : 0));
  const calendar = await call(reporting, `${config}/non-working?year=${nextYear}`, { token: staff, label: "calendar" });
  const nonWorking = new Set(calendar.map((d) => d.fecha));
  const rules = await call(reporting, `${closePath}/rules`, { token: director, label: "director rules" });
  check(rules.deadline === expectedDeadline(period, nonWorking), `deadline ${rules.deadline} does not match the calendar`);
  check(typeof rules.declaracionJurada === "string" && rules.declaracionJurada.length > 20, "sworn statement text missing");
  await call(reporting, `${closePath}/rules`, { token: otherDirector, status: 403, label: "cross-IE rules" });
  const extra = rules.deadline;
  await call(reporting, `${config}/non-working/${extra}`, { token: staff, method: "PUT", status: 403, label: "staff calendar edit", body: { descripcion: "x" } });
  await call(reporting, `${config}/non-working/${extra}`, { token: admin, method: "PUT", label: "admin calendar edit", body: { descripcion: "Verificación E2E" } });
  const shifted = await call(reporting, `${closePath}/rules`, { token: director, label: "rules after calendar edit" });
  check(shifted.deadline > rules.deadline, "a non-working deadline day must move the deadline");
  await call(reporting, `${config}/non-working/${extra}`, { token: admin, method: "DELETE", label: "admin calendar delete" });
  console.log(`R5: deadline ${rules.deadline} for ${period}; calendar edits by the administrator move it`);

  // 2. Only the administrator marks a single-teacher school.
  await call(reporting, `${config}/institutions/${IE}`, { method: "PUT", status: 401, label: "anonymous config", body: { unidocente: true } });
  await call(reporting, `${config}/institutions/${IE}`, { token: staff, method: "PUT", status: 403, label: "staff config", body: { unidocente: true } });
  await call(reporting, `${config}/institutions/${IE}`, { token: director, method: "PUT", status: 403, label: "director config", body: { unidocente: true } });
  await call(reporting, `${config}/institutions/${IE}`, { token: admin, method: "PUT", label: "admin config", body: { unidocente: true } });

  // 3. Remitting requires the sworn statement, which is stored in the history.
  const exported = await request(reporting, `/api/v1/reports/${IE}/${period}/format01/export`, { token: director, label: "export" });
  const version = exported.headers.get("x-checksum-sha256");
  check(createHash("sha256").update(Buffer.from(await exported.arrayBuffer())).digest("hex") === version, "checksum mismatch");
  await call(reporting, submissions, { token: director, method: "POST", status: 400, label: "remit without statement", body: { institution: IE, period, version } });
  const remitted = await call(reporting, submissions, {
    token: director, method: "POST", status: 201, label: "remit", body: { institution: IE, period, version, declaracionJurada: true },
  });
  check(remitted.status === "created", `unexpected remission: ${JSON.stringify(remitted)}`);
  const detail = await call(reporting, closePath, { token: director, label: "detail" });
  check(detail.history[0].action === "SUBMITTED" && detail.history[0].declaracion === rules.declaracionJurada, "statement missing from history");
  check(detail.unidocente === true && detail.deadline === rules.deadline, "detail must carry deadline and single-teacher flag");
  const onTime = Date.now() < Date.parse(`${rules.deadline}T00:00:00-05:00`) + 24 * HOUR;
  check(detail.plazo === (onTime ? "A_TIEMPO" : "FUERA_DE_PLAZO"), `unexpected timeliness ${detail.plazo}`);
  console.log(`R5: statement required and stored; remission classified ${detail.plazo}`);

  // 4. Visado: UGEL staff only, current version only, once per version.
  const tracking = () => call(reporting, `${submissions}/tracking?period=${period}`, { token: staff, label: "tracking" });
  const before = (await tracking()).institutions.find((i) => i.institution === IE);
  check(before?.unidocente === true && before.pendienteVisado === true, "tracking must show pending visado");
  const visadoPath = `${closePath}/visado`;
  await call(reporting, visadoPath, { token: director, method: "POST", status: 403, label: "director visado", body: { numero_version: 1 } });
  await call(reporting, visadoPath, { token: staff, method: "POST", status: 409, label: "stale visado", body: { numero_version: 2 } });
  await call(reporting, visadoPath, { token: staff, method: "POST", status: 201, label: "visado", body: { numero_version: 1 } });
  await call(reporting, visadoPath, { token: staff, method: "POST", status: 409, label: "second visado", body: { numero_version: 1 } });
  const after = (await tracking()).institutions.find((i) => i.institution === IE);
  check(after.pendienteVisado === false && after.visado_por, "tracking must show the visado");
  console.log("R5: visado recorded once for the current version; director, stale and repeated visado rejected");
  console.log("R5: PASS — deadline, sworn statement and visado verified; access rules enforced");
}

try {
  await verify();
} catch (error) {
  console.error(`R5: FAIL — ${error instanceof VerificationError ? error.message : error?.message ?? "unexpected error"}`);
  process.exitCode = 1;
}
