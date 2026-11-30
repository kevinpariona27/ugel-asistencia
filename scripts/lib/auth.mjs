// Shared helpers for the synthetic-client .mjs scripts (SR-8); the shell equivalent is lib/auth.sh.
// The password comes from SEED_USER_PASSWORD or SYNTHETIC_DEMO_PASSWORD; there is no default.

export const SEED_ADMIN_EMAIL = "admin@ugel.gob.pe";
export const SEED_SPECIALIST_EMAIL = "especialista@ugel.gob.pe";

/** One login attempt only: the account locks after 5 failed logins in 15 minutes. */
export async function loginToken(email, directoryUrl = process.env.DIRECTORY_URL ?? "http://localhost:3003") {
  const password = process.env.SEED_USER_PASSWORD || process.env.SYNTHETIC_DEMO_PASSWORD;
  if (!password) throw new Error("Set SEED_USER_PASSWORD (or SYNTHETIC_DEMO_PASSWORD), the password of the synthetic accounts");
  const res = await fetch(`${directoryUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
    redirect: "error",
  });
  if (!res.ok) throw new Error(`Login failed for ${email} with HTTP ${res.status}; not retrying`);
  const { token } = await res.json();
  if (typeof token !== "string" || !token) throw new Error(`Login for ${email} returned no token`);
  return token;
}

export function bearer(token) {
  return { authorization: `Bearer ${token}` };
}

/** SIM-nnnn is the registered device of IE-nnn. */
export function deviceSerialForIe(ieId) {
  return `SIM-${String(Number(ieId.replace(/^IE-/, ""))).padStart(4, "0")}`;
}

/** Same instant plus a random millisecond part, so a registered serial can be reused across runs. */
export function freshTimestamp(day, time) {
  return `${day}T${time}.${String(Math.floor(Math.random() * 1000)).padStart(3, "0")}Z`;
}
