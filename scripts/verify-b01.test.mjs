import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

const runFile = promisify(execFile);
const verifier = fileURLToPath(new URL("verify-b01.mjs", import.meta.url));
const password = "test-fixture-password-private";

async function fixture(t, { dirty = false, wrongIeAccepted = false, redirectLogin = false } = {}) {
  const records = [];
  const paths = [];
  let reportPending = true;
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, "http://127.0.0.1").pathname;
    paths.push(path);
    const token = req.headers.authorization?.slice("Bearer ".length);
    const scope = token === "staff-private" ? "UGEL" : token;
    const reply = (status, data) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
    const send = (data) => reply(200, data);
    if (path === "/health") return send({ status: "ok" });
    if (path === "/api/v1/auth/login") {
      if (redirectLogin) return res.writeHead(307, { location: "/redirect-target" }).end();
      const body = JSON.parse(Buffer.concat(await Array.fromAsync(req)).toString());
      if (body.password !== password) return reply(401, {});
      const user = {
        "director.ie001@ugel.gob.pe": ["IE-001", "DIRECTOR_IE", "IE-001"],
        "director.ie002@ugel.gob.pe": ["IE-002", "DIRECTOR_IE", "IE-002"],
        "especialista@ugel.gob.pe": ["staff-private", "ESPECIALISTA_UGEL", null],
      }[body.email];
      if (!user) return reply(401, {});
      return reply(201, { token: user[0], user: { rol: user[1], ie_scope: user[2] } });
    }
    if (path === "/api/v1/replica/sync") return scope === "UGEL" ? reply(201, {}) : reply(403, {});
    if (path === "/api/v1/ingest/simulate") {
      const batch = JSON.parse(Buffer.concat(await Array.fromAsync(req)).toString());
      records.push(batch);
      // Like the real gateway: the serial must be registered (SIM-nnnn -> IE-nnn) and match the batch IE.
      if (batch.deviceSerial !== `SIM-0${batch.ieId.slice(3)}`) return reply(201, { accepted: 0, forReview: 0, quarantined: 1, total: 1 });
      const accepted = batch.ieId === "IE-001" || wrongIeAccepted;
      return reply(201, { accepted: Number(accepted), forReview: Number(!accepted), total: 1 });
    }
    const ie = path.match(/IE-00[12]/)?.[0];
    const wasMarked = records.some((batch) => batch.ieId === ie);
    const isOwn = ie === "IE-001";
    if (path.includes("/dashboards/")) return send({ ieId: ie, presentes: isOwn && wasMarked ? 1 : 0, sin_datos: !wasMarked, total: wasMarked ? 4 : 0 });
    if (!token) return reply(401, {});
    if (scope !== "UGEL" && scope !== ie) return reply(403, {});
    if (path.includes("/replica/docentes/") || path.includes("/ie/")) return send([{ codigo: isOwn ? "D-001" : "D-005" }]);
    if (path.includes("/incidences/")) return send(isOwn && wasMarked ? [{ docente_pin: "D-001", tipo: "TARDANZA", minutos_tardanza: 35 }] : []);
    if (path.endsWith("/format01")) {
      if (isOwn && wasMarked && reportPending) {
        reportPending = false;
        return send({ ieId: ie, esReporteSinDatos: true, filas: [] });
      }
      const hasData = isOwn && (wasMarked || dirty);
      return send({ ieId: ie, esReporteSinDatos: !hasData, filas: hasData ? [{ docentePin: "D-001", diasLaborados: 1, tardanzasMinutos: 35 }] : [] });
    }
    return reply(404, {});
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = String(server.address().port);
  const env = { ...process.env, B01_SYNTHETIC: "true", SYNTHETIC_DEMO_PASSWORD: password, B01_TIMEOUT_MS: "4000",
    PORT_GATEWAY: port, PORT_ENGINE: port, PORT_DIRECTORY: port, PORT_REPORTING: port };
  return { records, paths, run: (overrides = {}) => runFile(process.execPath, [verifier], { env: { ...env, ...overrides }, timeout: 10_000 }) };
}

test("observes a scoped mark from login to report without printing secrets", async (t) => {
  const { run, records } = await fixture(t);
  const { stdout, stderr } = await run();
  assert.match(stdout, /B01: PASS/);
  assert.doesNotMatch(stdout + stderr, /private|D-001/);
  assert.deepEqual(records.map(({ ieId, marks }) => [ieId, marks[0].userPin]), [["IE-001", "D-001"], ["IE-002", "D-001"]]);
  assert.deepEqual(records.map(({ deviceSerial }) => deviceSerial), ["SIM-0001", "SIM-0002"]);
});

test("refuses to submit a mark without explicit synthetic opt-in", async (t) => {
  const { run, paths } = await fixture(t);
  await assert.rejects(run({ B01_SYNTHETIC: "false" }), { code: 1, stderr: /B01_SYNTHETIC=true/ });
  assert.deepEqual(paths, []);
});

test("refuses to submit a mark when the report already has data", async (t) => {
  const { run, records } = await fixture(t, { dirty: true });
  await assert.rejects(run(), { code: 1, stderr: /initial reports are not empty/ });
  assert.equal(records.length, 0);
});

test("fails when a mark is accepted using another institution's consent", async (t) => {
  const { run, records } = await fixture(t, { wrongIeAccepted: true });
  await assert.rejects(run(), { code: 1, stderr: /classification IE-002: expected accepted=0 and forReview=1/ });
  assert.equal(records.length, 2);
});

test("does not follow a redirect carrying synthetic login credentials", async (t) => {
  const { run, paths, records } = await fixture(t, { redirectLogin: true });
  await assert.rejects(run(), { code: 1, stderr: /HTTP 307; expected 201/ });
  assert(!paths.includes("/redirect-target"));
  assert.equal(records.length, 0);
});
