import { randomUUID } from "node:crypto";
import { Agent, request as httpRequest } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

const HOUR = 3_600_000;
const FIRST_IE = "IE-001";
const SECOND_IE = "IE-002";
const PIN = "D-001";
const loopbackAgent = new Agent({ keepAlive: true });
const routes = {
  login: "/api/v1/auth/login",
  roster: (ie) => `/api/v1/ie/${ie}/docentes`,
  replica: (ie) => `/api/v1/replica/docentes/${ie}`,
  incidences: (ie, date) => `/api/v1/incidences/${ie}/${date}`,
  report: (ie, period) => `/api/v1/reports/${ie}/${period}/format01`,
  dashboard: (ie, date) => `/api/v1/dashboards/ie/${ie}?date=${date}`,
};

class VerificationError extends Error {}

function requireCondition(condition, message) {
  if (!condition) throw new VerificationError(message);
}

function numberSetting(name, fallback, min, max) {
  const raw = process.env[name] ?? String(fallback);
  const value = Number(raw);
  requireCondition(/^\d+$/.test(raw) && value >= min && value <= max, `${name} has an invalid value`);
  return value;
}

function localOrigin(name, port) {
  return `http://127.0.0.1:${numberSetting(name, port, 1, 65535)}`;
}

async function request(origin, path, { label, token, method = "GET", body, status = 200, timeout = 5_000 }) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  const payload = body === undefined ? undefined : JSON.stringify(body);
  if (payload !== undefined) {
    headers["content-type"] = "application/json";
    headers["content-length"] = Buffer.byteLength(payload);
  }
  let response;
  try {
    response = await new Promise((resolve, reject) => {
      const req = httpRequest(origin + path, {
        method, headers, agent: loopbackAgent, signal: AbortSignal.timeout(timeout),
      }, (res) => {
        res.on("error", reject);
        if (res.statusCode !== status || status >= 400) {
          res.destroy();
          return resolve({ statusCode: res.statusCode });
        }
        const chunks = [];
        let size = 0;
        res.on("data", (chunk) => {
          size += chunk.length;
          if (size > 2_000_000) return res.destroy(new Error("response limit"));
          chunks.push(chunk);
        });
        res.on("end", () => resolve({ statusCode: res.statusCode, text: Buffer.concat(chunks).toString("utf8") }));
      });
      req.on("error", reject);
      req.end(payload);
    });
  } catch {
    throw new VerificationError(`${label}: HTTP unavailable or response limit exceeded`);
  }
  requireCondition(response.statusCode === status, `${label}: HTTP ${response.statusCode}; expected ${status}`);
  if (status >= 400) return undefined;
  try {
    return JSON.parse(response.text);
  } catch {
    throw new VerificationError(`${label}: expected JSON`);
  }
}

function emptyReport(report, ie) {
  return report?.ieId === ie && report.esReporteSinDatos === true && Array.isArray(report.filas) &&
    report.filas.every((row) => row?.diasLaborados === 0 && row.tardanzasMinutos === 0);
}

async function waitFor(label, timeout, read, matches) {
  const deadline = performance.now() + timeout;
  let remaining = timeout;
  while (remaining > 0) {
    if (matches(await read(Math.min(remaining, 5_000)))) return;
    remaining = Math.floor(deadline - performance.now());
    if (remaining > 0) await sleep(Math.min(200, remaining));
    remaining = Math.floor(deadline - performance.now());
  }
  throw new VerificationError(`${label}: expected data did not appear before timeout`);
}

async function verify() {
  requireCondition(process.env.B01_SYNTHETIC === "true", "set B01_SYNTHETIC=true only for a fresh local synthetic stack");
  const password = process.env.SYNTHETIC_DEMO_PASSWORD;
  requireCondition(password && Buffer.byteLength(password) <= 1024, "configure SYNTHETIC_DEMO_PASSWORD for the synthetic accounts");
  const gateway = localOrigin("PORT_GATEWAY", 3001);
  const engine = localOrigin("PORT_ENGINE", 3002);
  const directory = localOrigin("PORT_DIRECTORY", 3003);
  const reporting = localOrigin("PORT_REPORTING", 3004);
  const timeout = numberSetting("B01_TIMEOUT_MS", 30_000, 1000, 120_000);
  const now = Date.now();
  const date = process.env.B01_MARK_DATE ?? new Date(now - 24 * HOUR).toISOString().slice(0, 10);
  const timestamp = `${date}T08:35:00.000Z`;
  const markTime = Date.parse(timestamp);
  requireCondition(/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(markTime) &&
    new Date(markTime).toISOString().slice(0, 10) === date && markTime <= now && markTime > now - 72 * HOUR,
  "B01_MARK_DATE must be a real date with the fixture mark inside the last 72 hours");
  const period = date.slice(0, 7);

  await Promise.all(Object.entries({ gateway, engine, directory, reporting }).map(([label, origin]) =>
    request(origin, "/health", { label: `${label} health` })));

  async function login(email, rol, scope) {
    const result = await request(directory, routes.login, { label: `login ${scope ?? "staff"}`, method: "POST", status: 201,
      body: { email, password } });
    requireCondition(result?.user?.rol === rol && result.user.ie_scope === scope && typeof result.token === "string" && result.token,
      `login ${scope ?? "staff"}: unexpected role or scope`);
    return result.token;
  }

  const [first, second, staff] = await Promise.all([
    login("director.ie001@ugel.gob.pe", "DIRECTOR_IE", FIRST_IE),
    login("director.ie002@ugel.gob.pe", "DIRECTOR_IE", SECOND_IE),
    login("especialista@ugel.gob.pe", "ESPECIALISTA_UGEL", null),
  ]);
  await Promise.all([
    request(directory, routes.roster(FIRST_IE), { label: "director owning roster", token: first }),
    request(directory, routes.roster(SECOND_IE), { label: "second director owning roster", token: second }),
    request(directory, routes.roster(FIRST_IE), { label: "director cross-institution roster denied", token: second, status: 403 }),
    request(engine, routes.incidences(SECOND_IE, date), { label: "director cross-institution incidences denied", token: first, status: 403 }),
    request(reporting, routes.report(FIRST_IE, period), { label: "anonymous report denied", status: 401 }),
    request(reporting, routes.report(FIRST_IE, period), { label: "director cross-institution report denied", token: second, status: 403 }),
  ]);
  const [original, otherOriginal] = await Promise.all([
    request(reporting, routes.report(FIRST_IE, period), { label: "initial report", token: first }),
    request(reporting, routes.report(SECOND_IE, period), { label: "staff reading second report", token: staff }),
  ]);
  requireCondition(emptyReport(original, FIRST_IE) && emptyReport(otherOriginal, SECOND_IE),
    "initial reports are not empty; use a fresh synthetic stack and do not reuse existing data");
  await request(engine, "/api/v1/replica/sync", { label: "staff replica refresh", token: staff, method: "POST", status: 201, timeout: 15_000 });
  for (const [ie, token, pin] of [[FIRST_IE, first, PIN], [SECOND_IE, second, "D-005"]]) {
    const roster = await request(engine, routes.replica(ie), { label: `read operational replica ${ie}`, token });
    requireCondition(Array.isArray(roster) && roster.some((row) => row.codigo === pin) &&
      roster.every((row) => !Object.hasOwn(row, "dni") && !Object.hasOwn(row, "consentimiento")),
    `operational replica ${ie}: expected fixture without private fields`);
  }
  console.log("B01: login, institution boundaries and operational replica verified");

  for (const [ie, accepted, forReview] of [[FIRST_IE, 1, 0], [SECOND_IE, 0, 1]]) {
    const result = await request(gateway, "/api/v1/ingest/simulate", {
      label: `submit synthetic mark ${ie}`, method: "POST", status: 201,
      body: { deviceSerial: `B01-${randomUUID()}`, ieId: ie, marks: [{ userPin: PIN, type: "IN", deviceTimestamp: timestamp }] },
    });
    requireCondition(result?.total === 1 && result.accepted === accepted && result.forReview === forReview,
      `mark classification ${ie}: expected accepted=${accepted} and forReview=${forReview}`);
  }
  await Promise.all([
    waitFor("engine late-arrival incidence", timeout,
      (remaining) => request(engine, routes.incidences(FIRST_IE, date), { label: "engine incidences", token: first, timeout: remaining }),
      (rows) => Array.isArray(rows) && rows.some((row) => row.docente_pin === PIN && row.tipo === "TARDANZA" && row.minutos_tardanza === 35)),
    waitFor("staff view of projected Format 01", timeout,
      (remaining) => request(reporting, routes.report(FIRST_IE, period), { label: "projected Format 01", token: staff, timeout: remaining }),
      (report) => report?.ieId === FIRST_IE && report.esReporteSinDatos === false && Array.isArray(report.filas) &&
        report.filas.some((row) => row.docentePin === PIN && row.tardanzasMinutos === 35 && row.diasLaborados === 1)),
    waitFor("second institution projection without accepted presence", timeout,
      (remaining) => request(reporting, routes.dashboard(SECOND_IE, date), { label: "second institution projection", timeout: remaining }),
      (dashboard) => dashboard?.ieId === SECOND_IE && dashboard.total === 4 && dashboard.presentes === 0),
  ]);
  const wrongIncidences = await request(engine, routes.incidences(SECOND_IE, date), { label: "second institution incidences", token: second });
  requireCondition(Array.isArray(wrongIncidences) && wrongIncidences.length === 0, "review mark created an unexpected incidence");
  console.log("B01: PASS — accepted mark reached Format 01; cross-institution mark was not counted");
}

try {
  await verify();
} catch (error) {
  const message = error instanceof VerificationError ? error.message : "unexpected verification error";
  console.error(`B01: FAIL — ${message}`);
  process.exitCode = 1;
} finally {
  loopbackAgent.destroy();
}
