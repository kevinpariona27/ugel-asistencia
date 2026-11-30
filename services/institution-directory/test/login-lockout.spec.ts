import "reflect-metadata";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.JWT_SECRET = "test-jwt-secret-0123456789abcdef0123456789";

const state = vi.hoisted(() => ({
  users: [] as Array<Record<string, unknown>>,
  attempts: [] as Array<{ email: string; at: number }>,
  audits: [] as Array<{ email: unknown; reason: unknown; granted: unknown }>,
}));

const WINDOW_MS = 15 * 60 * 1000;

vi.mock("../src/db", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/db")>();
  const query = async (sql: string, params: unknown[] = []) => {
    if (sql.includes("FROM usuarios")) {
      return { rows: state.users.filter((u) => u.email === params[0]) };
    }
    if (sql.includes("FROM login_intentos")) {
      const n = state.attempts.filter((a) => a.email === params[0] && a.at > Date.now() - WINDOW_MS).length;
      return { rows: [{ n }] };
    }
    if (sql.includes("INSERT INTO login_intentos")) {
      state.attempts.push({ email: String(params[0]), at: Date.now() });
      return { rows: [] };
    }
    if (sql.includes("INSERT INTO auditoria_accesos")) {
      state.audits.push({ email: params[1], granted: params[6], reason: params[7] });
      return { rows: [] };
    }
    return { rows: [] };
  };
  return { ...original, getPool: () => ({ query }), ensureSchema: async () => {} };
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
  state.audits = [];
  state.users = ["a@test", "b@test"].map((email, i) => ({
    id: i + 1, email, nombre: email, rol: "DOCENTE", ie_scope: null, password_hash: hashPassword(PASSWORD),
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
});
