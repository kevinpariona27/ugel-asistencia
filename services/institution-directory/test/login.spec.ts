import { afterEach, beforeEach, vi as testEnv } from "vitest";
beforeEach(() => testEnv.stubEnv("JWT_SECRET", "test-only-signing-key-not-for-deployment"));
afterEach(() => testEnv.unstubAllEnvs());
import { UnauthorizedException } from "@nestjs/common";
import { scryptSync } from "node:crypto";
import { expect, it, vi } from "vitest";
import { AuthService } from "../src/auth.service";

const { state } = vi.hoisted(() => ({ state: { rows: [] as unknown[] } }));
const query = async (sql: string) => ({ rows: sql.includes("FROM usuarios") ? state.rows : [] });
vi.mock("../src/db", () => ({
  getPool: () => ({ query, connect: async () => ({ query, release() {} }) }),
}));

it("issues tokens only for the matching password and rejects legacy placeholders", async () => {
  const auth = new AuthService();
  const password = "synthetic-password-for-test";
  const salt = Buffer.alloc(16, 42);
  const hash = scryptSync(password, salt, 64).toString("base64url");
  const row = { id: 1, email: "demo@example.test", nombre: "Demo", rol: "DIRECTOR_IE", ie_scope: "IE-001" };
  state.rows = [{ ...row, password_hash: ["scrypt", salt.toString("base64url"), hash].join("$") }];
  await expect(auth.login(row.email, "wrong-password")).rejects.toBeInstanceOf(UnauthorizedException);
  await expect(auth.login(row.email, password)).resolves.toMatchObject({ token: expect.any(String), user: row });
  state.rows = [{ ...row, password_hash: "sha256:placeholder" }];
  await expect(auth.login(row.email, password)).rejects.toBeInstanceOf(UnauthorizedException);
});

it("does not issue a token when the signing secret is missing or too short", () => {
  const user = { id: 1, email: "demo@example.test", nombre: "Demo", rol: "DIRECTOR_IE" as const, ie_scope: "IE-001" };
  try {
    for (const secret of [undefined, "short"]) {
      vi.stubEnv("JWT_SECRET", secret);
      expect(() => new AuthService().createToken(user)).toThrow(/JWT_SECRET/);
    }
  } finally {
    vi.unstubAllEnvs();
  }
});
