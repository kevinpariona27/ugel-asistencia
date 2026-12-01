import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ensureSchema, getPool } from "../src/db";
import { MonthlySubmissionService } from "../src/monthly-submission.service";

// specs/005 acceptance against a disposable local PostgreSQL database.
const connection = process.env.R5_PG_URL;
const acceptance = connection === undefined ? describe.skip : describe;
const director = { id: "11", role: "DIRECTOR_IE", institution: "IE-001" };
const specialist = { id: "21", role: "ESPECIALISTA_UGEL", institution: null };
const admin = { id: "31", role: "ADMINISTRADOR", institution: null };
const period = "2026-11";
const v1 = "1".repeat(64);
const v2 = "2".repeat(64);

acceptance("specs/005 deadline, sworn statement and visado using local PostgreSQL", () => {
  let pool: Pool;
  let service: MonthlySubmissionService;

  beforeAll(async () => {
    const url = new URL(connection!);
    if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || !url.port ||
        !/^\/r5_acceptance_[a-z0-9_]+$/.test(url.pathname) || url.search || url.hash) {
      throw new Error("R5_PG_URL must target a disposable local database named r5_acceptance_* on an explicit port");
    }
    vi.stubEnv("DATABASE_URL", connection);
    pool = getPool();
    const initial = await pool.query<{ has_tables: boolean }>(`
      SELECT EXISTS (SELECT 1 FROM information_schema.tables
        WHERE table_schema NOT IN ('information_schema', 'pg_catalog')) AS has_tables`);
    if (initial.rows[0].has_tables) throw new Error("R5 acceptance requires a freshly created empty database");
    await Promise.all([ensureSchema(), ensureSchema()]); // concurrent starts serialize on the advisory lock
    await pool.query(
      `INSERT INTO reportes_generados (ie_id, periodo, tipo, formato, checksum_sha256, contenido)
       VALUES ('IE-001', $1, 'FORMATO_01', 'CSV', $2, 'v1'), ('IE-001', $1, 'FORMATO_01', 'CSV', $3, 'v2')`,
      [period, v1, v2],
    );
    service = new MonthlySubmissionService(pool);
  }, 20_000);

  afterAll(async () => {
    await pool?.end();
    vi.unstubAllEnvs();
  });

  it("seeds the calendar once and keeps an administrator's deletion across restarts", async () => {
    const seeded = await service.listNonWorkingDays("2026");
    expect(seeded).toHaveLength(17);
    await service.deleteNonWorkingDay(admin, "2026-12-09");
    await ensureSchema();
    const after = await service.listNonWorkingDays("2026");
    expect(after.map((d: any) => d.fecha)).not.toContain("2026-12-09");
    await service.setNonWorkingDay(admin, "2026-12-09", "Batalla de Ayacucho");
  });

  it("computes the November 2026 deadline from the stored calendar", async () => {
    const rules = await service.getClosingRules(director, "IE-001", period);
    expect(rules.deadline).toBe("2026-12-03");
    await service.setNonWorkingDay(admin, "2026-12-02", "Prueba de calendario");
    expect((await service.getClosingRules(director, "IE-001", period)).deadline).toBe("2026-12-04");
    await service.deleteNonWorkingDay(admin, "2026-12-02");
  });

  it("stores the sworn statement and requires visado per version for a single-teacher school", async () => {
    await expect(service.submitMonthlyClose(director, { institution: "IE-001", period, version: v1 }))
      .rejects.toMatchObject({ status: 400 });
    await service.setInstitutionConfig(admin, "IE-001", true);
    await service.submitMonthlyClose(director, { institution: "IE-001", period, version: v1, declaracionJurada: true });

    let tracked = (await service.trackSubmissions(specialist, period)).institutions.find((i: any) => i.institution === "IE-001");
    expect(tracked).toMatchObject({ unidocente: true, pendienteVisado: true });

    await service.visarSubmission(specialist, "IE-001", period, 1);
    await expect(service.visarSubmission(specialist, "IE-001", period, 1)).rejects.toMatchObject({ status: 409 });
    tracked = (await service.trackSubmissions(specialist, period)).institutions.find((i: any) => i.institution === "IE-001");
    expect(tracked).toMatchObject({ pendienteVisado: false, visado_por: "21" });

    // A new version needs a new visado.
    await service.observeSubmission(specialist, "IE-001", period, "Corregir", 1);
    await service.submitMonthlyClose(director, { institution: "IE-001", period, version: v2, declaracionJurada: true });
    tracked = (await service.trackSubmissions(specialist, period)).institutions.find((i: any) => i.institution === "IE-001");
    expect(tracked).toMatchObject({ numero_version: 2, pendienteVisado: true });

    const detail = await service.getSubmission(director, "IE-001", period);
    expect(detail.versions.map((v) => [v.numero_version, v.visado_por ?? null])).toEqual([[1, "21"], [2, null]]);
    const declared = detail.history.filter((h: any) => h.declaracion);
    expect(declared.map((h) => h.action)).toEqual(["SUBMITTED", "RESUBMITTED"]);
    expect(detail.history.map((h) => h.action)).toContain("VISADO");
  });
});
