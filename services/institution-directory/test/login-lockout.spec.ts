import "reflect-metadata";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.JWT_SECRET = "test-jwt-secret-0123456789abcdef0123456789";

const state = vi.hoisted(() => ({
  users: [] as Array<Record<string, unknown>>,
  attempts: [] as Array<{ email: string; at: number }>,
  locks: new Map<string, number>(),
  audits: [] as Array<{ email: unknown; reason: unknown; granted: unknown }>,
  sql: [] as string[],
  verifications: 0,
  held: new Map<string, Promise<void>>(),
}));

const WINDOW_MS = 15 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

vi.mock("../src/password", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/password")>();
  return {
    ...original,
    verifyPassword: (plain: string, stored: string) => {
      state.verifications++;
      return original.verifyPassword(plain, stored);
    },
  };
});

/** Fake client mirroring the SQL contract; pg_advisory_xact_lock queues per key until COMMIT/ROLLBACK. */
function makeClient() {
  let release: (() => void) | undefined;
  const query = async (sql: string, params: unknown[] = []) => {
    state.sql.push(sql);
    await Promise.resolve();
    if (sql.includes("pg_advisory_xact_lock")) {
      const key = String(params[0]);
      while (state.held.has(key)) await state.held.get(key);
      let done!: () => void;
      state.held.set(key, new Promise<void>((r) => (done = r)));
      release = () => { state.held.delete(key); done(); };
      return { rows: [] };
    }
    if (sql === "COMMIT" || sql === "ROLLBACK") {
      release?.();
      release = undefined;
      return { rows: [] };
    }
    if (sql.includes("FROM login_bloqueos")) {
      const until = state.locks.get(String(params[0]));
      return { rows: until !== undefined && until > Date.now() ? [{ "?column?": 1 }] : [] };
    }
    if (sql.includes("INSERT INTO login_bloqueos")) {
      state.locks.set(String(params[0]), Date.now() + Number(params[1]) * 60_000);
      return { rows: [] };
    }
    if (sql.includes("DELETE FROM login_bloqueos")) {
      for (const [k, v] of state.locks) if (v < Date.now() - DAY_MS) state.locks.delete(k);
      return { rows: [] };
    }
    if (sql.includes("FROM usuarios")) {
      return { rows: state.users.filter((u) => String(u.email).toLowerCase() === params[0]) };
    }
    if (sql.includes("SELECT count(*)") && sql.includes("login_intentos")) {
      const n = state.attempts.filter((a) => a.email === params[0] && a.at > Date.now() - WINDOW_MS).length;
      return { rows: [{ n }] };
    }
    if (sql.includes("INSERT INTO login_intentos")) {
      state.attempts.push({ email: String(params[0]), at: Date.now() });
      return { rows: [] };
    }
    if (sql.includes("DELETE FROM login_intentos") && sql.includes("email = $1")) {
      state.attempts = state.attempts.filter((a) => a.email !== params[0]);
      return { rows: [] };
    }
    if (sql.includes("DELETE FROM login_intentos")) {
      state.attempts = state.attempts.filter((a) => a.at >= Date.now() - DAY_MS);
      return { rows: [] };
    }
    if (sql.includes("INSERT INTO auditoria_accesos")) {
      state.audits.push({ email: params[1], granted: params[6], reason: params[7] });
      return { rows: [] };
    }
    return { rows: [] };
  };
  return { query, release() {} };
}

vi.mock("../src/db", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/db")>();
  const direct = makeClient();
  return {
    ...original,
    getPool: () => ({ query: direct.query, connect: async () => makeClient() }),
    ensureSchema: async () => {},
  };
});

const { AuthService } = await import("../src/auth.service");
const { hashPassword } = await import("../src/password");

const PASSWORD = "correct-horse-battery";
const auth = new AuthService();

async function attempt(email: string, password: string) {
  return auth.login(email, password).then(
    () => "ok",
    (err: Error) => err.message,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T10:00:00Z"));
  state.attempts = [];
  state.locks = new Map();
  state.audits = [];
  state.sql = [];
  state.verifications = 0;
  state.held = new Map();
  state.users = ["a@test", "b@test"].map((email, i) => ({
    id: i + 1, email, nombre: email, rol: "DIRECTOR_IE", ie_scope: "IE-001", password_hash: hashPassword(PASSWORD),
  }));
});

afterEach(() => vi.useRealTimers());

describe("login lockout (SR-2)", () => {
  it("rejects the correct password after 5 failures and audits account_locked", async () => {
    for (let i = 0; i < 5; i++) expect(await attempt("a@test", "wrong")).toBe("Credenciales no válidas");
    expect(await attempt("a@test", PASSWORD)).toBe("Credenciales no válidas");
    expect(state.audits.filter((a) => a.reason === "account_locked")).toHaveLength(1);
    expect(state.audits.filter((a) => a.reason === "invalid_credentials")).toHaveLength(5);
  });

  it("still accepts the correct password after only 4 failures", async () => {
    for (let i = 0; i < 4; i++) await attempt("a@test", "wrong");
    expect(await attempt("a@test", PASSWORD)).toBe("ok");
  });

  it("does not count attempts older than 15 minutes", async () => {
    for (let i = 0; i < 5; i++) await attempt("a@test", "wrong");
    vi.advanceTimersByTime(WINDOW_MS + 1000);
    expect(await attempt("a@test", PASSWORD)).toBe("ok");
  });

  it("does not lock a different email", async () => {
    for (let i = 0; i < 5; i++) await attempt("a@test", "wrong");
    expect(await attempt("b@test", PASSWORD)).toBe("ok");
  });

  it("keeps the lock a fixed 15 minutes from the 5th failure, not from the first", async () => {
    for (let i = 0; i < 5; i++) {
      expect(await attempt("a@test", "wrong")).toBe("Credenciales no válidas");
      vi.advanceTimersByTime(3 * 60 * 1000); // failures at t=0,3,6,9,12 min; the 5th lands at t=12
    }
    // t=15: the first failure left the window, but the lock set at t=12 lasts until t=27
    expect(await attempt("a@test", PASSWORD)).toBe("Credenciales no válidas");
    vi.advanceTimersByTime(11 * 60 * 1000); // t=26
    expect(await attempt("a@test", PASSWORD)).toBe("Credenciales no válidas");
    vi.advanceTimersByTime(2 * 60 * 1000); // t=28
    expect(await attempt("a@test", PASSWORD)).toBe("ok");
    expect(state.audits.filter((a) => a.reason === "account_locked")).toHaveLength(2);
  });

  it("serializes parallel attempts per email: at most 5 password verifications before the lock", async () => {
    const results = await Promise.all(Array.from({ length: 30 }, () => attempt("a@test", "wrong")));
    expect(results.every((r) => r === "Credenciales no válidas")).toBe(true);
    expect(state.verifications).toBe(5);
    expect(state.audits.filter((a) => a.reason === "invalid_credentials")).toHaveLength(5);
    expect(state.audits.filter((a) => a.reason === "account_locked")).toHaveLength(25);
    expect(state.sql.some((q) => q.includes("pg_advisory_xact_lock(hashtext($1))"))).toBe(true);
    expect(state.sql.filter((q) => q === "BEGIN")).toHaveLength(30);
  });

  it("locks per normalized email and looks the user up case-insensitively", async () => {
    state.users[0].email = "A@Test";
    expect(await attempt("  a@TEST ", PASSWORD)).toBe("ok");
    for (let i = 0; i < 5; i++) await attempt("a@test", "wrong");
    expect(await attempt(" A@TEST", PASSWORD)).toBe("Credenciales no válidas");
    expect(state.sql.some((q) => q.includes("lower(u.email) = $1"))).toBe(true);
  });

  it("purges attempts older than one day on a failed attempt", async () => {
    await attempt("ghost@test", "x");
    vi.advanceTimersByTime(2 * DAY_MS);
    await attempt("other@test", "x");
    expect(state.attempts.map((a) => a.email)).toEqual(["other@test"]);
  });
});
