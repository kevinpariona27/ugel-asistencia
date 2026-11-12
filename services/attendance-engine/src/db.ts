import { Pool } from "pg";

/** BD propia del engine (ADR-003). Skeleton I-1; migraciones formales: I-2+. */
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
    CREATE TABLE IF NOT EXISTS marcaciones (
      device_serial    text NOT NULL,
      user_pin         text NOT NULL,
      device_timestamp timestamptz NOT NULL,
      type             text NOT NULL,
      status           text NOT NULL,
      ie_id            text NOT NULL,
      PRIMARY KEY (device_serial, user_pin, device_timestamp)
    );
    CREATE TABLE IF NOT EXISTS consolidaciones_diarias (
      ie_id     text NOT NULL,
      fecha     date NOT NULL,
      presentes int NOT NULL,
      faltas    int NOT NULL,
      total     int NOT NULL,
      version   int NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (ie_id, fecha)
    );
    CREATE TABLE IF NOT EXISTS outbox (
      id bigserial PRIMARY KEY,
      tipo text NOT NULL,
      payload jsonb NOT NULL,
      estado text NOT NULL DEFAULT 'PENDIENTE',
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `);
  // Tabla de referencia minima del skeleton (I-4 la reemplaza por la replica real de directory)
  await p.query(`
    CREATE TABLE IF NOT EXISTS docentes_skeleton (
      ie_id       text NOT NULL,
      docente_pin text NOT NULL,
      PRIMARY KEY (ie_id, docente_pin)
    );
  `);
  const { rows } = await p.query(`SELECT COUNT(*) AS n FROM docentes_skeleton`);
  if (Number(rows[0].n) === 0) {
    // 20 docentes sinteticos (4 por II.EE.) — ajuste 4 de la Fase 4: solo datos sinteticos
    const ies = ["IE-001", "IE-002", "IE-003", "IE-004", "IE-005"];
    for (const ie of ies) {
      const base = ies.indexOf(ie) * 4 + 1;
      for (let i = 0; i < 4; i++) {
        const pin = `D-${String(base + i).padStart(3, "0")}`;
        await p.query(`INSERT INTO docentes_skeleton (ie_id, docente_pin) VALUES ($1, $2)`, [ie, pin]);
      }
    }
  }
}
