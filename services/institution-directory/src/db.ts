import { Pool } from "pg";

/** BD propia de directory (ADR-003). Skeleton I-1: lectura del seed (docker/postgres/init/02-seed.sql). */
let pool: Pool | undefined;

export function getPool(): Pool {
  if (!pool) {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
  }
  return pool;
}

export interface Ie {
  codigo: string;
  nombre: string;
  nivel: string;
}

export interface Docente {
  codigo: string;
  nombre: string;
  ie_codigo: string;
}

export async function ensureSchema(): Promise<void> {
  const p = getPool();
  // El seed completa estas tablas (docker/postgres/init/02-seed.sql). Skeleton: solo lectura.
  await p.query(`CREATE TABLE IF NOT EXISTS ii_ee (codigo text PRIMARY KEY, nombre text, nivel text)`);
  await p.query(`CREATE TABLE IF NOT EXISTS docentes (codigo text PRIMARY KEY, nombre text, ie_codigo text)`);
}
