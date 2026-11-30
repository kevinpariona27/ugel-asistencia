import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { query, PoolMock } = vi.hoisted(() => {
  const query = vi.fn();
  return { query, PoolMock: vi.fn(() => ({ query })) };
});
vi.mock("pg", () => ({ Pool: PoolMock }));

const { AuditService } = await import("../src/audit.service");
const { ensureSchema } = await import("../src/db");

const denial = {
  user_id: 7,
  user_email: null,
  rol: "DOCENTE",
  action: "list",
  resource: "/api/v1/notifications",
  target_ie: "IE-001",
  granted: false,
  reason: "role_or_ie_not_allowed",
};

beforeEach(() => {
  query.mockReset();
  query.mockResolvedValue({ rows: [] });
  process.env.DATABASE_URL = "postgres://u:p@localhost:5432/notif";
});
afterEach(() => vi.restoreAllMocks());

describe("durable access audit (SR-9)", () => {
  it("inserts a denial into auditoria_accesos with the directory columns", async () => {
    await new AuditService().record(denial);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain("INSERT INTO auditoria_accesos");
    for (const col of ["user_id", "user_email", "rol", "action", "resource", "target_ie", "granted", "reason"]) {
      expect(sql).toContain(col);
    }
    expect(params).toEqual([7, null, "DOCENTE", "list", "/api/v1/notifications", "IE-001", false, "role_or_ie_not_allowed"]);
    expect(PoolMock).toHaveBeenCalledWith({ connectionString: "postgres://u:p@localhost:5432/notif" });
  });

  it("logs and does not throw when the insert fails", async () => {
    query.mockRejectedValue(new Error("db down"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(new AuditService().record(denial)).resolves.toBeUndefined();
    expect(err).toHaveBeenCalled();
  });

  it("creates the table idempotently", async () => {
    await ensureSchema({ query });
    const sql = query.mock.calls.map((c) => c[0]).join("\n");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS auditoria_accesos");
  });
});
