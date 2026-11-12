import { Pool } from "pg";

/** BD propia de reporting (ADR-003). Skeleton I-1; réplicas de lectura y cache: I-5. */
let pool: Pool | undefined;

export function getPool(): Pool {
  if (!pool) {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
  }
  return pool;
}

export async function ensureSchema(): Promise<void> {
  const p = getPool();
  await p.query(`
    CREATE TABLE IF NOT EXISTS proy_consolidado (
      ie_id text NOT NULL,
      fecha date NOT NULL,
      presentes int NOT NULL,
      faltas int NOT NULL,
      total int NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (ie_id, fecha)
    );
  `);
}
