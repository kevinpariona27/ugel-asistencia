import { afterEach, expect, it, vi } from "vitest";
import { ACCESS_AUDIT_INSERT, buildAccessAudit, recordAccessAudit } from "../src/index";

afterEach(() => vi.restoreAllMocks());

it("builds denial and grant rows without leaking the query string", () => {
  const request = { method: "GET", originalUrl: "/ws/attendance?token=secret" };
  const denied = buildAccessAudit({ status: 401 }, request, "DASHBOARD_IE", "IE-001");
  expect(denied).toMatchObject({ userId: null, rol: null, action: "GET", resource: "/ws/attendance", targetIe: "IE-001", granted: false });
  const forbidden = buildAccessAudit({ status: 403, actor: { id: "7", role: "DIRECTOR_IE", institution: "IE-002" } }, request, "DASHBOARD_UGEL");
  expect(forbidden).toMatchObject({ userId: 7, rol: "DIRECTOR_IE", granted: false });
  expect(buildAccessAudit({ status: 200, actor: { id: "7", role: "ADMINISTRADOR", institution: null } }, request, "OPERACION").granted).toBe(true);
});

it("inserts the row, and logs instead of throwing when the insert fails", async () => {
  const query = vi.fn().mockResolvedValue({});
  const row = buildAccessAudit({ status: 401 }, { method: "POST", url: "/x" }, "OPERACION");
  await recordAccessAudit(() => ({ query }), row);
  expect(query).toHaveBeenCalledWith(ACCESS_AUDIT_INSERT, [null, null, null, "POST", "/x", null, false, "invalid or missing token"]);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  await expect(recordAccessAudit(() => ({ query: vi.fn().mockRejectedValue(new Error("db down")) }), row)).resolves.toBeUndefined();
  await expect(recordAccessAudit(() => { throw new Error("no pool"); }, row)).resolves.toBeUndefined();
  expect(JSON.parse(log.mock.calls[0][0] as string)).toMatchObject({ event: "access_audit_failed", error: "db down" });
});
