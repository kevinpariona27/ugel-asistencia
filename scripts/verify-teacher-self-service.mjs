#!/usr/bin/env node
// specs/006 acceptance: a linked teacher reads only its own history, justifies its own incidence within 24 h,
// Personal decides it and the teacher sees the result. Runs only against a fresh local synthetic stack.
const HOUR = 3600 * 1000;
const IE = "IE-001";
const PIN = "D-001";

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
  check(process.env.R6_SYNTHETIC === "true", "set R6_SYNTHETIC=true only for a fresh local synthetic stack");
  const password = process.env.SYNTHETIC_DEMO_PASSWORD ?? process.env.SEED_USER_PASSWORD;
  check(Boolean(password), "set SEED_USER_PASSWORD (synthetic accounts)");
  const gateway = origin("PORT_GATEWAY", 3001);
  const engine = origin("PORT_ENGINE", 3002);
  const directory = origin("PORT_DIRECTORY", 3003);
  const reporting = origin("PORT_REPORTING", 3004);
  const timeout = Number(process.env.R6_TIMEOUT_MS ?? 30_000);
  const date = process.env.R6_MARK_DATE ?? new Date(Date.now() - 24 * HOUR).toISOString().slice(0, 10);
  check(/^\d{4}-\d{2}-\d{2}$/.test(date), "R6_MARK_DATE must be YYYY-MM-DD");
  const period = date.slice(0, 7);

  // 1. The linked teacher signs in and its token carries its code.
  const teacherLogin = await call(directory, "/api/v1/auth/login", {
    method: "POST", status: 201, label: "teacher login", body: { email: "docente.d001@ugel.gob.pe", password },
  });
  check(teacherLogin.user?.rol === "DOCENTE" && teacherLogin.user.docente_codigo === PIN, "teacher login must expose its code");
  const claims = JSON.parse(Buffer.from(teacherLogin.token.split(".")[1], "base64url").toString("utf8"));
  check(claims.docente === PIN && claims.ieScope === IE, "token must carry the teacher code and IE");
  const teacher = teacherLogin.token;
  const login = async (email) => (await call(directory, "/api/v1/auth/login", { method: "POST", status: 201, body: { email, password }, label: `login ${email}` })).token;
  const [staff, admin] = await Promise.all([login("especialista@ugel.gob.pe"), login("admin@ugel.gob.pe")]);
  console.log("R6: linked teacher signed in with its code in the token");

  // 2. Only the administrator manages the link; a teacher already linked cannot get a second account.
  await call(directory, "/api/v1/users/1/teacher", { token: staff, method: "PUT", status: 403, label: "staff link", body: { docenteCodigo: PIN } });
  await call(directory, "/api/v1/users/1/teacher", { token: admin, method: "PUT", status: 409, label: "link a non-teacher account", body: { docenteCodigo: "D-002" } });

  // 3. A late mark produces the teacher's own incidence; the teacher sees only its data.
  const ingest = await call(gateway, "/api/v1/ingest/simulate", {
    method: "POST", status: 201, label: "synthetic late mark",
    body: { deviceSerial: "SIM-0001", ieId: IE, marks: [{ userPin: PIN, type: "IN", deviceTimestamp: `${date}T12:00:00.000Z` }] },
  });
  check(ingest?.accepted === 1, `late mark not accepted: ${JSON.stringify(ingest)}`);
  const mine = () => call(engine, `/api/v1/me/attendance?periodo=${period}&docentePin=D-002`, { token: teacher, label: "own history" });
  const history = await waitFor("own incidence in history", timeout, mine,
    (h) => h?.incidencias?.some((i) => i.fecha === date && i.estado === "PENDIENTE"));
  check(history.docentePin === PIN && history.incidencias.every((i) => i.docentePin === PIN), "history must hold only the teacher's own data");
  check(history.marcaciones.some((m) => m.fecha === date && m.tipo === "IN"), "history must list the teacher's mark");
  console.log(`R6: own history shows ${history.marcaciones.length} mark(s) and ${history.incidencias.length} incidence(s), all for ${PIN}`);

  // 4. Everything IE-wide stays denied to the teacher.
  await call(engine, `/api/v1/incidences/${IE}/month/${period}`, { token: teacher, status: 403, label: "IE closing" });
  await call(engine, `/api/v1/justifications/pending?periodo=${period}`, { token: teacher, status: 403, label: "Personal inbox" });
  await call(engine, "/api/v1/justifications", { token: teacher, method: "POST", status: 403, label: "director justification route",
    body: { ieId: IE, docentePin: "D-002", fechaOmision: date, motivo: "Ajena" } });
  await call(reporting, `/api/v1/submissions/monthly/${IE}/${period}`, { token: teacher, status: 403, label: "remission detail" });
  await call(engine, `/api/v1/me/attendance?periodo=${period}`, { status: 401, label: "anonymous history" });
  await call(engine, `/api/v1/me/attendance?periodo=${period}`, { token: staff, status: 403, label: "staff on teacher route" });

  // 5. Own justification within 24 h; another teacher's code is refused.
  await call(engine, "/api/v1/me/justifications", { token: teacher, method: "POST", status: 403, label: "justify another teacher",
    body: { docentePin: "D-002", fechaOmision: date, motivo: "Ajena" } });
  const filed = await call(engine, "/api/v1/me/justifications", { token: teacher, method: "POST", status: 201, label: "own justification",
    body: { fechaOmision: date, motivo: "Constancia médica sintética" } });
  check(filed?.admisible === true && filed.id > 0, `own justification not admitted: ${JSON.stringify(filed)}`);
  const pending = await call(engine, `/api/v1/justifications/pending?periodo=${period}`, { token: staff, label: "Personal inbox" });
  check(pending.some((p) => p.id === filed.id && p.docentePin === PIN), "Personal must see the teacher's justification");

  // 6. Personal decides; the teacher sees the result.
  await call(engine, `/api/v1/justifications/${filed.id}/decision`, { token: staff, method: "POST", status: 201, label: "decision",
    body: { decision: "APROBADO", motivo: "Constancia válida" } });
  const after = await mine();
  const decided = after.incidencias.find((i) => i.fecha === date);
  check(decided?.estado === "JUSTIFICADA" && decided.justificacion?.estado === "APROBADO", `teacher must see the decision: ${JSON.stringify(decided)}`);
  console.log("R6: own justification filed, decided by Personal and visible to the teacher as JUSTIFICADA");
  console.log("R6: PASS — link, own history, own justification and denials verified");
}

try {
  await verify();
} catch (error) {
  console.error(`R6: FAIL — ${error instanceof VerificationError ? error.message : error?.message ?? "unexpected error"}`);
  process.exitCode = 1;
}
