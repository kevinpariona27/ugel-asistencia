import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ensureSchema, getPool } from "../src/db";
import { MonthlySubmissionService } from "../src/monthly-submission.service";

// specs/004 acceptance against a disposable local PostgreSQL database.
const connection = process.env.R2_PG_URL;
const acceptance = connection === undefined ? describe.skip : describe;
const director = { id: "11", role: "DIRECTOR_IE", institution: "IE-001" };
const specialist = { id: "21", role: "ESPECIALISTA_UGEL", institution: null };
const period = "2026-11";
const v1 = "1".repeat(64);
const v2 = "2".repeat(64);
const legacyReceipt = "REC-IE-009-2026-10-LEGACY000001";

acceptance("specs/004 remission R2 using local PostgreSQL", () => {
  let pool: Pool;
  let service: MonthlySubmissionService;

  beforeAll(async () => {
    const url = new URL(connection!);
    if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || !url.port ||
        !/^\/r2_acceptance_[a-z0-9_]+$/.test(url.pathname) || url.search || url.hash) {
      throw new Error("R2_PG_URL must target a disposable local database named r2_acceptance_* on an explicit port");
    }
    vi.stubEnv("DATABASE_URL", connection);
    pool = getPool();
    const initial = await pool.query<{ has_tables: boolean }>(`
      SELECT EXISTS (SELECT 1 FROM information_schema.tables
        WHERE table_schema NOT IN ('information_schema', 'pg_catalog')) AS has_tables`);
    if (initial.rows[0].has_tables) throw new Error("R2 acceptance requires a freshly created empty database");

    // A close stored by R1, before the specs/004 columns existed.
    await pool.query(`
      CREATE TABLE remisiones_mensuales (
        id serial PRIMARY KEY, institution text NOT NULL, period text NOT NULL, version text NOT NULL,
        submitted_by text NOT NULL, submitted_at timestamptz NOT NULL, receipt text NOT NULL,
        UNIQUE (institution, period));
      INSERT INTO remisiones_mensuales (institution, period, version, submitted_by, submitted_at, receipt)
        VALUES ('IE-009', '2026-10', '${"9".repeat(64)}', '99', '2026-10-31T20:00:00Z', '${legacyReceipt}');`);
    await ensureSchema();
    await ensureSchema(); // idempotent: a second start must not duplicate the backfill
    await pool.query(
      `INSERT INTO reportes_generados (ie_id, periodo, tipo, formato, checksum_sha256, contenido)
       VALUES ('IE-001', $1, 'FORMATO_01', 'CSV', $2, 'v1'), ('IE-001', $1, 'FORMATO_01', 'CSV', $3, 'v2')`,
      [period, v1, v2],
    );
    await pool.query(`INSERT INTO proy_consolidado (ie_id, fecha, presentes, faltas, total) VALUES ('IE-002', '2026-11-03', 1, 0, 1)`);
    service = new MonthlySubmissionService(pool);
  }, 20_000);

  afterAll(async () => {
    await pool?.end();
    vi.unstubAllEnvs();
  });

  it("keeps an R1 close as version 1 with its original receipt", async () => {
    const { submission, versions } = await service.getSubmission(specialist, "IE-009", "2026-10");
    expect(submission.estado).toBe("REMITIDO");
    expect(submission.numero_version).toBe(1);
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({ numero_version: 1, receipt: legacyReceipt });
  });

  it("runs submit → observe → new version and keeps both receipts readable", async () => {
    const first = await service.submitMonthlyClose(director, { institution: "IE-001", period, version: v1, declaracionJurada: true });
    expect(first.status).toBe("created");

    const observed = await service.observeSubmission(specialist, "IE-001", period, "Falta justificar D-002", 1);
    expect(observed.submission).toMatchObject({ estado: "OBSERVADO", observacion: "Falta justificar D-002" });

    await expect(service.observeSubmission(specialist, "IE-001", period, "Otra vez", 1)).rejects.toMatchObject({ status: 409 });
    await expect(service.submitMonthlyClose(director, { institution: "IE-001", period, version: v1, declaracionJurada: true }))
      .rejects.toMatchObject({ status: 409 });

    const second = await service.submitMonthlyClose(director, { institution: "IE-001", period, version: v2, declaracionJurada: true });
    expect(second.status).toBe("resubmitted");
    expect(second.receipt).not.toBe(first.receipt);
    expect(second.submission).toMatchObject({ estado: "REMITIDO", numero_version: 2, version: v2, observacion: null });

    const replay = await service.submitMonthlyClose(director, { institution: "IE-001", period, version: v2, declaracionJurada: true });
    expect(replay).toMatchObject({ status: "replayed", receipt: second.receipt });
    // A stale observation of version 1 must not land on the unreviewed version 2.
    await expect(service.observeSubmission(specialist, "IE-001", period, "Obsoleta", 1)).rejects.toMatchObject({ status: 409 });

    const detail = await service.getSubmission(director, "IE-001", period);
    expect(detail.versions.map((v) => [v.numero_version, v.version, v.receipt]))
      .toEqual([[1, v1, first.receipt], [2, v2, second.receipt]]);
    expect(detail.history.map((h) => [h.action, h.numero_version, h.motivo])).toEqual([
      ["SUBMITTED", 1, null], ["OBSERVED", 1, "Falta justificar D-002"], ["RESUBMITTED", 2, null], ["REPLAYED", 2, null],
    ]);
  });

  it("lets only one of two concurrent observations win", async () => {
    const results = await Promise.allSettled([
      service.observeSubmission(specialist, "IE-001", period, "Primera", 2),
      service.observeSubmission({ ...specialist, id: "22" }, "IE-001", period, "Segunda", 2),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ status: 409 });
    const { history } = await service.getSubmission(specialist, "IE-001", period);
    expect(history.filter((h) => h.action === "OBSERVED")).toHaveLength(2); // the earlier one plus one winner
  });

  it("tracks NO_REMITIDO, OBSERVADO and REMITIDO per IE for the period", async () => {
    const { institutions } = await service.trackSubmissions(specialist, period);
    expect(institutions.map((i: any) => [i.institution, i.estado])).toEqual([
      ["IE-001", "OBSERVADO"], ["IE-002", "NO_REMITIDO"],
    ]);
  });
});
