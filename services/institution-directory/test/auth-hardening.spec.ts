import "reflect-metadata";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { INestApplication } from "@nestjs/common";

const JWT_SECRET = "test-jwt-secret-0123456789abcdef0123456789";
const REPLICA_SERVICE_TOKEN = "test-replica-token-0123456789abcdef01234567";
const CONSENT_SERVICE_TOKEN = "test-consent-token-0123456789abcdef01234567";
process.env.JWT_SECRET = JWT_SECRET;
process.env.REPLICA_SERVICE_TOKEN = REPLICA_SERVICE_TOKEN;
process.env.CONSENT_SERVICE_TOKEN = CONSENT_SERVICE_TOKEN;

const state = vi.hoisted(() => ({
  users: [] as Array<Record<string, unknown>>,
  docentes: [] as Array<{ codigo: string; ie_codigo: string }>,
  consentWrites: [] as string[],
}));

vi.mock("../src/db", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/db")>();
  const query = async (sql: string, params: unknown[] = []) => {
    if (sql.includes("FROM usuarios")) {
      return { rows: state.users.filter((u) => u.email === params[0]) };
    }
    if (sql.includes("FROM docentes") && sql.includes("WHERE codigo")) {
      return { rows: state.docentes.filter((d) => d.codigo === params[0]) };
    }
    if (sql.includes("INSERT INTO consentimientos")) {
      state.consentWrites.push(String(params[0]));
      return { rows: [] };
    }
    if (sql.includes("FROM consentimientos")) {
      return { rows: [{ docente_codigo: params[0], estado: "OTORGADO", otorgado_at: null, revocado_at: null }] };
    }
    return { rows: [] };
  };
  return { ...original, getPool: () => ({ query, connect: async () => ({ query, release() {} }) }), ensureSchema: async () => {} };
});

vi.mock("../src/publisher.service", () => ({
  MasterPublisherService: class {
    async publishMasterDataChanged() {}
  },
}));

const { NestFactory } = await import("@nestjs/core");
const { AppModule } = await import("../src/app.module");
const { AuthService } = await import("../src/auth.service");
const { hashPassword } = await import("../src/password");

let app: INestApplication;
let baseUrl: string;
const auth = new AuthService();

function tokenFor(rol: "ADMINISTRADOR" | "ESPECIALISTA_UGEL" | "DIRECTOR_IE" | "DOCENTE", ieScope: string | null) {
  return auth.createToken({ id: 9, email: `${rol}@test`, nombre: rol, rol, ie_scope: ieScope });
}

async function call(path: string, init: RequestInit & { json?: unknown } = {}) {
  const headers = new Headers(init.headers);
  if (init.json !== undefined) headers.set("content-type", "application/json");
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers,
    body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

beforeAll(async () => {
  state.users = [
    {
      id: 3,
      email: "director.ie001@ugel.gob.pe",
      password_hash: hashPassword("correct-horse-battery"),
      nombre: "Director IE 001",
      rol: "DIRECTOR_IE",
      ie_scope: "IE-001",
    },
    {
      id: 7,
      email: "legacy@ugel.gob.pe",
      password_hash: "sha256:ugel2026",
      nombre: "Legacy",
      rol: "ADMINISTRADOR",
      ie_scope: null,
    },
  ];
  state.docentes = [
    { codigo: "D-001", ie_codigo: "IE-001" },
    { codigo: "D-005", ie_codigo: "IE-002" },
  ];
  app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0, "127.0.0.1");
  baseUrl = await app.getUrl();
});

afterAll(async () => {
  await app?.close();
});

beforeEach(() => {
  state.consentWrites = [];
});

describe("C1: login verifies the password", () => {
  it("issues a token for the correct password without exposing the hash", async () => {
    const res = await call("/api/v1/auth/login", {
      method: "POST",
      json: { email: "director.ie001@ugel.gob.pe", password: "correct-horse-battery" },
    });
    expect(res.status).toBe(201);
    expect(auth.verifyToken(res.body.token).rol).toBe("DIRECTOR_IE");
    expect(JSON.stringify(res.body)).not.toContain("scrypt$");
  });

  it("rejects a wrong password with 401", async () => {
    const res = await call("/api/v1/auth/login", {
      method: "POST",
      json: { email: "director.ie001@ugel.gob.pe", password: "ugel2026" },
    });
    expect(res.status).toBe(401);
    expect(res.body.token).toBeUndefined();
  });

  it("rejects a missing password with 401 instead of using a default", async () => {
    const res = await call("/api/v1/auth/login", {
      method: "POST",
      json: { email: "director.ie001@ugel.gob.pe" },
    });
    expect(res.status).toBe(401);
  });

  it("rejects legacy placeholder hashes", async () => {
    const res = await call("/api/v1/auth/login", {
      method: "POST",
      json: { email: "legacy@ugel.gob.pe", password: "ugel2026" },
    });
    expect(res.status).toBe(401);
  });

  it("answers an unknown email exactly like a wrong password", async () => {
    const res = await call("/api/v1/auth/login", {
      method: "POST",
      json: { email: "nobody@ugel.gob.pe", password: "x" },
    });
    expect(res.status).toBe(401);
    expect(res.body.message).toBe("Credenciales no válidas");
  });
});

describe("C4: internal endpoints require the service token", () => {
  it("rejects replica export without a service token", async () => {
    expect((await call("/api/v1/internal/replica/export")).status).toBe(401);
  });

  it("rejects replica export with a wrong service token", async () => {
    const res = await call("/api/v1/internal/replica/export", {
      headers: { "x-service-token": "wrong-token" },
    });
    expect(res.status).toBe(401);
  });

  it("rejects replica export with a user JWT instead of the service token", async () => {
    const res = await call("/api/v1/internal/replica/export", {
      headers: { authorization: `Bearer ${tokenFor("ADMINISTRADOR", null)}` },
    });
    expect(res.status).toBe(401);
  });

  it("rejects replica export with the consent token (tokens are not interchangeable)", async () => {
    const res = await call("/api/v1/internal/replica/export", {
      headers: { "x-service-token": CONSENT_SERVICE_TOKEN },
    });
    expect(res.status).toBe(401);
  });

  it("serves replica export with the service token", async () => {
    const res = await call("/api/v1/internal/replica/export", {
      headers: { "x-service-token": REPLICA_SERVICE_TOKEN },
    });
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty("docentes");
  });
});

describe("C3: consent endpoints are protected", () => {
  it("rejects consent lookup without the service token", async () => {
    expect((await call("/api/v1/consent/D-001")).status).toBe(401);
  });

  it("rejects consent lookup with the replica token (tokens are not interchangeable)", async () => {
    const res = await call("/api/v1/consent/D-001", { headers: { "x-service-token": REPLICA_SERVICE_TOKEN } });
    expect(res.status).toBe(401);
  });

  it("serves consent lookup with the service token", async () => {
    const res = await call("/api/v1/consent/D-001", { headers: { "x-service-token": CONSENT_SERVICE_TOKEN } });
    expect(res.status).toBe(200);
    expect(res.body.otorgado).toBe(true);
  });

  it("rejects grant and revoke without a bearer token", async () => {
    expect((await call("/api/v1/consent/D-001/grant", { method: "POST" })).status).toBe(401);
    expect((await call("/api/v1/consent/D-001/revoke", { method: "POST" })).status).toBe(401);
    expect(state.consentWrites).toEqual([]);
  });

  it("rejects grant from a DOCENTE role", async () => {
    const res = await call("/api/v1/consent/D-001/grant", {
      method: "POST",
      headers: { authorization: `Bearer ${tokenFor("DOCENTE", "IE-001")}` },
    });
    expect(res.status).toBe(403);
    expect(state.consentWrites).toEqual([]);
  });

  it("rejects a director changing consent of a teacher from another IE", async () => {
    const res = await call("/api/v1/consent/D-005/revoke", {
      method: "POST",
      headers: { authorization: `Bearer ${tokenFor("DIRECTOR_IE", "IE-001")}` },
    });
    expect(res.status).toBe(403);
    expect(state.consentWrites).toEqual([]);
  });

  it("returns 404 for an unknown teacher", async () => {
    const res = await call("/api/v1/consent/D-999/grant", {
      method: "POST",
      headers: { authorization: `Bearer ${tokenFor("ESPECIALISTA_UGEL", null)}` },
    });
    expect(res.status).toBe(404);
    expect(state.consentWrites).toEqual([]);
  });

  it("lets a director grant consent for a teacher of their own IE", async () => {
    const res = await call("/api/v1/consent/D-001/grant", {
      method: "POST",
      headers: { authorization: `Bearer ${tokenFor("DIRECTOR_IE", "IE-001")}` },
    });
    expect(res.status).toBe(201);
    expect(state.consentWrites).toEqual(["D-001"]);
  });

  it("lets the UGEL specialist revoke consent for any IE", async () => {
    const res = await call("/api/v1/consent/D-005/revoke", {
      method: "POST",
      headers: { authorization: `Bearer ${tokenFor("ESPECIALISTA_UGEL", null)}` },
    });
    expect(res.status).toBe(201);
    expect(state.consentWrites).toEqual(["D-005"]);
  });
});

describe("existing behavior kept", () => {
  it("health stays public", async () => {
    expect((await call("/health")).status).toBe(200);
  });

  it("catalog still requires a bearer token", async () => {
    expect((await call("/api/v1/ie")).status).toBe(401);
  });
});
