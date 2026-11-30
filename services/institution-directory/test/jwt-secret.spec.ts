import { afterEach, describe, expect, it } from "vitest";
import { createHmac } from "crypto";
import { UnauthorizedException } from "@nestjs/common";
import { AuthService } from "../src/auth.service";
import { hashPassword, verifyPassword } from "../src/password";

const SECRET = "test-jwt-secret-0123456789abcdef0123456789";

function sign(header: object, payload: object, secret = SECRET) {
  const h = Buffer.from(JSON.stringify(header)).toString("base64url");
  const b = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const s = createHmac("sha256", secret).update(`${h}.${b}`).digest("base64url");
  return `${h}.${b}.${s}`;
}

const user = { id: 1, email: "admin@ugel.gob.pe", nombre: "Admin", rol: "ADMINISTRADOR" as const, ie_scope: null };

describe("C2: JWT secret is mandatory", () => {
  const original = process.env.JWT_SECRET;
  afterEach(() => {
    process.env.JWT_SECRET = original;
  });

  it("refuses to sign tokens when JWT_SECRET is missing", () => {
    delete process.env.JWT_SECRET;
    expect(() => new AuthService().createToken(user)).toThrow(/JWT_SECRET/);
  });

  it("refuses a JWT_SECRET shorter than 32 characters", () => {
    process.env.JWT_SECRET = "short-secret";
    expect(() => new AuthService().createToken(user)).toThrow(/JWT_SECRET/);
  });

  it("rejects a token forged with the old hardcoded default secret", () => {
    process.env.JWT_SECRET = SECRET;
    const forged = sign(
      { alg: "HS256", typ: "JWT" },
      { ...user, sub: 1, ieScope: null, exp: Math.floor(Date.now() / 1000) + 60 },
      "ugel_dev_secret_key_2026_jwt",
    );
    expect(() => new AuthService().verifyToken(forged)).toThrow(UnauthorizedException);
  });

  it("rejects tokens whose header is not HS256", () => {
    process.env.JWT_SECRET = SECRET;
    const token = sign({ alg: "none", typ: "JWT" }, { sub: 1, exp: Math.floor(Date.now() / 1000) + 60 });
    expect(() => new AuthService().verifyToken(token)).toThrow(UnauthorizedException);
  });

  it("rejects tokens without an expiration", () => {
    process.env.JWT_SECRET = SECRET;
    const token = sign({ alg: "HS256", typ: "JWT" }, { sub: 1 });
    expect(() => new AuthService().verifyToken(token)).toThrow(UnauthorizedException);
  });

  it("answers 401 (not a crash) for a malformed payload", () => {
    process.env.JWT_SECRET = SECRET;
    const h = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
    const b = Buffer.from("not-json").toString("base64url");
    const s = createHmac("sha256", SECRET).update(`${h}.${b}`).digest("base64url");
    expect(() => new AuthService().verifyToken(`${h}.${b}.${s}`)).toThrow(UnauthorizedException);
  });

  it("issues tokens that expire within 8 hours", () => {
    process.env.JWT_SECRET = SECRET;
    const service = new AuthService();
    const payload = service.verifyToken(service.createToken(user));
    expect(payload.exp - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(8 * 3600);
  });
});

describe("password hashing", () => {
  it("verifies the right password and rejects a wrong one", () => {
    const stored = hashPassword("correct-horse-battery");
    expect(stored.startsWith("scrypt$")).toBe(true);
    expect(verifyPassword("correct-horse-battery", stored)).toBe(true);
    expect(verifyPassword("wrong", stored)).toBe(false);
  });

  it("salts each hash", () => {
    expect(hashPassword("same")).not.toBe(hashPassword("same"));
  });

  it("rejects unknown or legacy formats", () => {
    expect(verifyPassword("ugel2026", "sha256:ugel2026")).toBe(false);
    expect(verifyPassword("x", "")).toBe(false);
    expect(verifyPassword("x", "scrypt$bad")).toBe(false);
  });
});
