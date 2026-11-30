import { randomBytes, scryptSync, timingSafeEqual } from "crypto";

const PREFIX = "scrypt";
const KEY_LENGTH = 64;
const SALT_BYTES = 16;

/** Hashes a password as `scrypt$<salt>$<hash>` (base64url), using Node's built-in scrypt. */
export function hashPassword(plain: string): string {
  const salt = randomBytes(SALT_BYTES);
  const hash = scryptSync(plain, salt, KEY_LENGTH);
  return `${PREFIX}$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

/** Constant-time check of a password against a stored scrypt hash. Unknown formats never match. */
export function verifyPassword(plain: string, stored: string): boolean {
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== PREFIX) return false;
  const salt = Buffer.from(parts[1], "base64url");
  const expected = Buffer.from(parts[2], "base64url");
  if (salt.length === 0 || expected.length !== KEY_LENGTH) return false;
  const actual = scryptSync(plain, salt, KEY_LENGTH);
  return timingSafeEqual(actual, expected);
}

/** Constant-time string comparison; a length mismatch returns false without early exit on content. */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) {
    timingSafeEqual(left, left);
    return false;
  }
  return timingSafeEqual(left, right);
}

/** True when the value has the current `scrypt$<salt>$<hash>` shape (does not check the password). */
export function isCurrentPasswordHash(stored: string): boolean {
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== PREFIX) return false;
  return Buffer.from(parts[1], "base64url").length > 0 && Buffer.from(parts[2], "base64url").length === KEY_LENGTH;
}
