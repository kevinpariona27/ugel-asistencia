import { afterEach, describe, expect, it, vi } from "vitest";

const pg = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("pg", () => ({ Pool: class { query = pg.query; } }));
process.env.DATABASE_URL = "postgres://test@localhost/test";

const { recordAccessAudit, ensureSchema } = await import("../src/db");

afterEach(() => vi.restoreAllMocks());

describe("gateway access audit (SR-9)", () => {
  it("creates auditoria_accesos in the schema", async () => {
    pg.query.mockResolvedValue({ rows: [] });
    await ensureSchema();
    expect(pg.query.mock.calls.some((c) => String(c[0]).includes("CREATE TABLE IF NOT EXISTS auditoria_accesos"))).toBe(true);
  });

  it("inserts the decision", async () => {
    pg.query.mockReset().mockResolvedValue({ rows: [] });
    await recordAccessAudit({ userId: "7", rol: "ADMINISTRADOR", action: "GET", resource: "ingest/quarantine", granted: true });
    expect(pg.query.mock.calls[0][0]).toContain("INSERT INTO auditoria_accesos");
    expect(pg.query.mock.calls[0][1]).toEqual(["7", null, "ADMINISTRADOR", "GET", "ingest/quarantine", null, true, null]);
  });

  it("never throws when the insert fails and logs one JSON line", async () => {
    pg.query.mockReset().mockRejectedValue(new Error("db down"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(recordAccessAudit({ action: "GET", resource: "ingest/quarantine", granted: false, reason: "x" })).resolves.toBeUndefined();
    expect(JSON.parse(String(err.mock.calls[0][0]))).toMatchObject({ event: "access_audit_failed", granted: false });
  });
});
