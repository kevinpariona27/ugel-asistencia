import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { ensureSchema, type Queryable } from "./db.js";

describe("institution directory database bootstrap", () => {
  it("keeps PostgreSQL initialization limited to database creation", () => {
    const initScript = readFileSync(
      resolve(process.cwd(), "../../docker/postgres/init/01-init.sh"),
      "utf8",
    );

    expect(initScript).not.toContain("/seed.sql");
    expect(initScript).not.toContain("02-seed.sql");
  });

  it("creates and seeds the directory tables idempotently", async () => {
    const statements: string[] = [];
    const database: Queryable = {
      async query(statement: string): Promise<void> {
        statements.push(statement);
      },
    };

    await ensureSchema(database);

    const sql = statements.join("\n");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS ii_ee");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS docentes");
    expect(sql).toContain("INSERT INTO ii_ee");
    expect(sql).toContain("INSERT INTO docentes");
    expect(sql.match(/ON CONFLICT \(codigo\) DO NOTHING/g)).toHaveLength(2);
    expect(new Set(sql.match(/'IE-\d{3}'/g))).toHaveLength(5);
    expect(sql.match(/'D-\d{3}'/g)).toHaveLength(20);
  });

  it.each([
    { environment: "development", seed: undefined, demo: true, expected: false },
    { environment: "development", seed: "true", demo: false, expected: false },
    { environment: "production", seed: "true", demo: true, expected: false },
    { environment: "development", seed: "true", demo: true, expected: true },
  ])("requires explicit synthetic configuration for consent fixtures: $environment/$seed/$demo", async ({ environment, seed, demo, expected }) => {
    vi.stubEnv("NODE_ENV", environment);
    vi.stubEnv("ENABLE_SYNTHETIC_CONSENT_SEED", seed);
    const salt = Buffer.alloc(16).toString("base64url");
    const key = Buffer.alloc(64).toString("base64url");
    vi.stubEnv("SEED_USER_PASSWORD", undefined);
    vi.stubEnv("DEMO_ACCOUNT_SCRYPT_HASH", demo ? ["scrypt", salt, key].join("$") : undefined);
    const query = vi.fn<Queryable["query"]>().mockResolvedValue(undefined);
    try {
      await ensureSchema({ query });
      const statements = query.mock.calls.map(([statement]) => statement);
      const consentSeed = statements.find((statement) => statement.includes("INSERT INTO consentimientos"));
      expect(Boolean(consentSeed)).toBe(expected);
      if (expected) {
        expect(consentSeed).toContain("dni = '40000' || right(codigo, 3)");
        expect(consentSeed).toContain("ON CONFLICT (docente_codigo) DO NOTHING");
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
