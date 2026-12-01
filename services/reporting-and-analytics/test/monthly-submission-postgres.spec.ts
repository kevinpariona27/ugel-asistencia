import { createHash, createHmac, randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MonthlySubmissionController, ReportController } from "../src/app";
import { CacheService } from "../src/cache.service";
import { ensureSchema, getPool } from "../src/db";
import { ExportService } from "../src/export.service";
import { FormatsGenerator } from "../src/format-generator";
import { MonthlySubmissionService } from "../src/monthly-submission.service";

const connection = process.env.S11_PG_URL;
const acceptance = connection === undefined ? describe.skip : describe;
const ownIe = "IE-001";
const lockNamespace = 55011;
const firstId = 41;
const secondId = 42;
const receiptPath = "/api/v1/submissions/monthly";
const secret = randomBytes(32).toString("base64url");

@Module({
  controllers: [MonthlySubmissionController, ReportController],
  providers: [MonthlySubmissionService, CacheService, FormatsGenerator, ExportService],
})
class MonthlyAcceptanceModule {}

function auth(sub: number, ieScope: string | null) {
  const rol = ieScope ? "DIRECTOR_IE" : "ESPECIALISTA_UGEL";
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${encode({ alg: "HS256" })}.${encode({ sub, rol, ieScope, exp: Math.floor(Date.now() / 1000) + 300 })}`;
  return `Bearer ${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
}

acceptance("S11 monthly submission using local PostgreSQL and HTTP", () => {
  let app: INestApplication | undefined;
  let pool: Pool | undefined;
  let base: string;

  beforeAll(async () => {
    const url = new URL(connection!);
    if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || !url.port ||
        !/^\/s11_acceptance_[a-z0-9_]+$/.test(url.pathname) || url.search || url.hash) {
      throw new Error("S11_PG_URL must target a disposable local database named s11_acceptance_* on an explicit port");
    }
    vi.stubEnv("DATABASE_URL", connection);
    vi.stubEnv("JWT_SECRET", secret);
    pool = getPool();
    const initial = await pool.query<{ database: string; has_tables: boolean }>(`
      SELECT current_database() AS database, EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema NOT IN ('information_schema', 'pg_catalog')
      ) AS has_tables`);
    if (initial.rows[0]?.database !== url.pathname.slice(1) || initial.rows[0].has_tables) {
      throw new Error("S11 acceptance requires a freshly created empty database; no schema changes were applied");
    }
    await ensureSchema();
    // Delay the real INSERT after each request finds no previous receipt. The
    // two test actors can be unblocked separately to fix the winning order.
    await pool.query(`
      CREATE FUNCTION s11_wait_before_insert() RETURNS trigger AS $$
      BEGIN
        PERFORM pg_advisory_xact_lock_shared(${lockNamespace}, NEW.submitted_by::int);
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER s11_wait_before_insert BEFORE INSERT ON remisiones_mensuales
        FOR EACH ROW EXECUTE FUNCTION s11_wait_before_insert();`);
    app = await NestFactory.create(MonthlyAcceptanceModule, { logger: false, abortOnError: false });
    await app.listen(0, "127.0.0.1");
    base = await app.getUrl();
  }, 20_000);

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await pool?.end();
      vi.unstubAllEnvs();
    }
  });

  function request(path: string, Authorization?: string, body?: object) {
    const headers: Record<string, string> = {};
    if (Authorization) headers.Authorization = Authorization;
    if (body) headers["Content-Type"] = "application/json";
    return fetch(`${base}${path}`, {
      method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined,
      redirect: "error", signal: AbortSignal.timeout(15_000),
    });
  }

  async function exportVersion(period: string) {
    const response = await request(`/api/v1/reports/${ownIe}/${period}/format01/export`, auth(secondId, ownIe));
    expect(response.status).toBe(200);
    const checksum = response.headers.get("x-checksum-sha256");
    expect(checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(createHash("sha256").update(Buffer.from(await response.arrayBuffer())).digest("hex")).toBe(checksum);
    return checksum!;
  }

  async function waitForInserts(expected: number) {
    const deadline = performance.now() + 4_000;
    while (performance.now() < deadline) {
      const result = await pool!.query<{ blocked: number }>(`
        SELECT count(DISTINCT pid)::int AS blocked FROM pg_locks
        WHERE locktype = 'advisory' AND classid = $1 AND objsubid = 2 AND NOT granted
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`, [lockNamespace]);
      if (result.rows[0].blocked === expected) return;
      await sleep(20);
    }
    throw new Error(`Expected ${expected} submission transactions waiting at the PostgreSQL insert barrier`);
  }

  async function compete(period: string, firstVersion: string, secondVersion: string) {
    const holder = await pool!.connect();
    const settle: Promise<PromiseSettledResult<Response>[]>[] = [];
    function submit(id: number, version: string) {
      const operation = request(receiptPath, auth(id, ownIe), { institution: ownIe, period, version, declaracionJurada: true });
      settle.push(Promise.allSettled([operation]));
      return operation;
    }
    try {
      await holder.query("SELECT pg_advisory_lock($1, $2), pg_advisory_lock($1, $3)", [lockNamespace, firstId, secondId]);
      const first = submit(firstId, firstVersion);
      await waitForInserts(1);
      const second = submit(secondId, secondVersion);
      await waitForInserts(2);
      await holder.query("SELECT pg_advisory_unlock($1, $2)", [lockNamespace, secondId]);
      // The later-started transaction wins, simulating delayed first delivery.
      const winner = await second;
      await holder.query("SELECT pg_advisory_unlock($1, $2)", [lockNamespace, firstId]);
      return { winner, other: await first };
    } finally {
      try {
        await holder.query("SELECT pg_advisory_unlock_all()");
      } finally {
        holder.release();
        await Promise.all(settle);
      }
    }
  }

  it("returns one receipt and ordered history when the same version competes", async () => {
    const period = "2026-11";
    const version = await exportVersion(period);
    const preview = await request(`${receiptPath}/${ownIe}/${period}/version/${version}`, auth(firstId, ownIe));
    expect(preview.status).toBe(200);
    expect(createHash("sha256").update((await preview.json()).content).digest("hex")).toBe(version);
    const { winner, other } = await compete(period, version, version);
    expect([winner.status, other.status]).toEqual([201, 201]);
    const created = await winner.json();
    const replayed = await other.json();
    expect(created.status).toBe("created");
    expect(replayed.status).toBe("replayed");
    expect(replayed.receipt).toBe(created.receipt);
    expect(replayed.submission).toEqual(created.submission);
    expect(created.submission).toMatchObject({ institution: ownIe, period, version, submitted_by: String(secondId) });

    const detail = await request(`${receiptPath}/${ownIe}/${period}`, auth(firstId, ownIe));
    expect(detail.status).toBe(200);
    const record = await detail.json();
    expect(record.submission).toEqual(created.submission);
    expect(record.history.map(({ action, actor_id }: { action: string; actor_id: string }) => [action, actor_id])).toEqual([
      ["SUBMITTED", String(secondId)], ["REPLAYED", String(firstId)],
    ]);
    expect(Date.parse(record.history[0].recorded_at)).toBeLessThanOrEqual(Date.parse(record.history[1].recorded_at));

    const list = await request(`${receiptPath}?period=${period}`, auth(50, null));
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual([created.submission]);
    const denied = await request(`${receiptPath}/${ownIe}/${period}`, auth(43, "IE-002"));
    expect(denied.status).toBe(403);
  }, 20_000);

  it("rejects a concurrent different version without changing the winning receipt or history", async () => {
    const period = "2026-12";
    const firstVersion = await exportVersion(period);
    await pool!.query(`INSERT INTO proy_asistencia_docente (ie_id, fecha, docente_pin, estado, minutos_tardanza)
                      VALUES ($1, $2, 'SYNTH-001', 'TARDANZA', 35)`, [ownIe, `${period}-01`]);
    const secondVersion = await exportVersion(period);
    expect(firstVersion).not.toBe(secondVersion);
    const { winner, other } = await compete(period, firstVersion, secondVersion);
    expect(winner.status).toBe(201);
    expect(other.status).toBe(409);
    const created = await winner.json();
    expect(created.submission.version).toBe(secondVersion);
    const detail = await request(`${receiptPath}/${ownIe}/${period}`, auth(firstId, ownIe));
    expect(detail.status).toBe(200);
    const record = await detail.json();
    expect(record.submission).toEqual(created.submission);
    expect(record.history.map(({ action }: { action: string }) => action)).toEqual(["SUBMITTED"]);
  }, 20_000);

  it("rejects a report from another period without storing a receipt", async () => {
    const version = await exportVersion("2026-09");
    const period = "2026-10";
    const director = auth(firstId, ownIe);
    const result = await request(receiptPath, director, { institution: ownIe, period, version, declaracionJurada: true });
    expect(result.status).toBe(409);
    const detail = await request(`${receiptPath}/${ownIe}/${period}`, director);
    expect(detail.status).toBe(404);
    const list = await request(`${receiptPath}?period=${period}`, auth(50, null));
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual([]);
  });

  it("rolls back the receipt when its initial history cannot be stored", async () => {
    const period = "2027-01";
    const version = await exportVersion(period);
    const draft = { institution: ownIe, period, version, declaracionJurada: true };
    await pool!.query(`ALTER TABLE remisiones_historial
                      ADD CONSTRAINT s11_fixture_reject_history CHECK (actor_id <> '99')`);
    const rejected = await request(receiptPath, auth(99, ownIe), draft);
    expect(rejected.status).toBe(500);
    const director = auth(firstId, ownIe);
    expect((await request(`${receiptPath}/${ownIe}/${period}`, director)).status).toBe(404);
    const successful = await request(receiptPath, director, draft);
    expect(successful.status).toBe(201);
    const confirmed = await successful.json();
    expect(confirmed.status).toBe("created");
    const detail = await request(`${receiptPath}/${ownIe}/${period}`, director);
    expect(detail.status).toBe(200);
    const record = await detail.json();
    expect(record.submission).toEqual(confirmed.submission);
    expect(record.history.map(({ action }: { action: string }) => action)).toEqual(["SUBMITTED"]);
  });
});
