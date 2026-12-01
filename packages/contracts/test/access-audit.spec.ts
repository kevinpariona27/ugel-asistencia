import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACCESS_AUDIT_BATCH_MAX, ACCESS_AUDIT_BATCH_MS, ACCESS_AUDIT_INSERT, ACCESS_AUDIT_QUEUE_MAX,
  buildAccessAudit, enqueueAccessAudit, flushAccessAudits, recordAccessAudit,
} from "../src/index";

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

describe("batched audit of granted reads", () => {
  const grant = (id: string, url: string) =>
    buildAccessAudit({ status: 200, actor: { id, role: "ESPECIALISTA_UGEL", institution: null } }, { method: "GET", url }, "DASHBOARD_UGEL");
  const columns = (row: ReturnType<typeof grant>) =>
    [row.userId, row.userEmail, row.rol, row.action, row.resource, row.targetIe, row.granted, row.reason];

  afterEach(async () => {
    await flushAccessAudits();
    vi.useRealTimers();
  });

  it("does not touch the database on enqueue and writes queued rows in one multi-row insert", async () => {
    const query = vi.fn().mockResolvedValue({});
    // Services always pass the same pool getter, so rows of one service share a batch.
    const db = () => ({ query });
    const a = grant("1", "/a");
    const b = grant("2", "/b?token=x");
    enqueueAccessAudit(db, a);
    enqueueAccessAudit(db, b);
    expect(query).not.toHaveBeenCalled();
    await flushAccessAudits();
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toMatch(/INSERT INTO auditoria_accesos/);
    expect(sql).toContain("($1, $2, $3, $4, $5, $6, $7, $8), ($9, $10, $11, $12, $13, $14, $15, $16)");
    expect(params).toEqual([...columns(a), ...columns(b)]);
  });

  it("flushes on its own after the batch interval", async () => {
    vi.useFakeTimers();
    const query = vi.fn().mockResolvedValue({});
    enqueueAccessAudit(() => ({ query }), grant("1", "/a"));
    expect(query).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(ACCESS_AUDIT_BATCH_MS);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("splits large batches so no insert exceeds the batch size", async () => {
    const query = vi.fn().mockResolvedValue({});
    for (let i = 0; i < ACCESS_AUDIT_BATCH_MAX + 1; i++) enqueueAccessAudit(() => ({ query }), grant(String(i + 1), "/a"));
    await flushAccessAudits();
    const sizes = query.mock.calls.map(([, params]) => (params as unknown[]).length / 8);
    expect(sizes.reduce((sum, n) => sum + n, 0)).toBe(ACCESS_AUDIT_BATCH_MAX + 1);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(ACCESS_AUDIT_BATCH_MAX);
  });

  it("logs the rows instead of throwing when the batch insert fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    enqueueAccessAudit(() => ({ query: vi.fn().mockRejectedValue(new Error("db down")) }), grant("1", "/a"));
    await expect(flushAccessAudits()).resolves.toBeUndefined();
    const line = JSON.parse(log.mock.calls[0][0] as string);
    expect(line).toMatchObject({ event: "access_audit_failed", error: "db down" });
    expect(line.rows).toHaveLength(1);
  });

  it("drops and logs rows once queued plus in-flight rows reach the limit, while the database stalls", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const release: Array<(value: unknown) => void> = [];
    const query = vi.fn(() => new Promise((resolve) => release.push(resolve)));
    const db = () => ({ query });
    for (let i = 0; i < ACCESS_AUDIT_QUEUE_MAX + 1; i++) enqueueAccessAudit(db, grant("1", "/a"));
    const dropped = log.mock.calls.filter(([l]) => String(l).includes("access_audit_dropped"));
    expect(dropped).toHaveLength(1);
    await Promise.resolve(); // inserts start in a microtask
    const sent = query.mock.calls.reduce((sum, call) => sum + ((call as unknown[])[1] as unknown[]).length / 8, 0);
    expect(sent).toBe(ACCESS_AUDIT_QUEUE_MAX);
    release.forEach((resolve) => resolve({}));
    await new Promise((done) => setImmediate(done));
    await new Promise((done) => setImmediate(done));
    // Once the stalled inserts settle, new rows are accepted and written again.
    query.mockResolvedValue({});
    enqueueAccessAudit(db, grant("2", "/b"));
    await flushAccessAudits();
    expect(log.mock.calls.filter(([l]) => String(l).includes("access_audit_dropped"))).toHaveLength(1);
    expect((query.mock.calls.at(-1) as unknown[] | undefined)?.[1]).toEqual(expect.arrayContaining([2, "/b", true]));
  });

  it("keeps counting a timed-out insert until the query itself settles", async () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const release: Array<(value: unknown) => void> = [];
    const db = () => ({ query: vi.fn(() => new Promise((resolve) => release.push(resolve))) });
    for (let i = 0; i < ACCESS_AUDIT_QUEUE_MAX; i++) enqueueAccessAudit(db, grant("1", "/a"));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(log.mock.calls.some(([l]) => String(l).includes("audit insert timed out"))).toBe(true);
    enqueueAccessAudit(db, grant("2", "/b"));
    expect(log.mock.calls.filter(([l]) => String(l).includes("access_audit_dropped"))).toHaveLength(1);
    release.forEach((resolve) => resolve({}));
    await vi.advanceTimersByTimeAsync(0);
  });
});
