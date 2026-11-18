import { Pool } from "pg";

/** BD propia de directory (ADR-003). */
let pool: Pool | undefined;

export interface Queryable {
  query(statement: string): Promise<unknown>;
}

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

export async function ensureSchema(database: Queryable = getPool()): Promise<void> {
  const p = database;
  await p.query(`CREATE TABLE IF NOT EXISTS ii_ee (codigo text PRIMARY KEY, nombre text, nivel text)`);
  await p.query(`CREATE TABLE IF NOT EXISTS docentes (codigo text PRIMARY KEY, nombre text, ie_codigo text)`);
  await p.query(`
    INSERT INTO ii_ee (codigo, nombre, nivel) VALUES
      ('IE-001', 'IE Sintetica 001', 'PRIMARIA'),
      ('IE-002', 'IE Sintetica 002', 'SECUNDARIA'),
      ('IE-003', 'IE Sintetica 003', 'PRIMARIA'),
      ('IE-004', 'IE Sintetica 004', 'SECUNDARIA'),
      ('IE-005', 'IE Sintetica 005', 'PRIMARIA')
    ON CONFLICT (codigo) DO NOTHING
  `);
  await p.query(`
    INSERT INTO docentes (codigo, nombre, ie_codigo) VALUES
      ('D-001', 'Docente Prueba 01', 'IE-001'),
      ('D-002', 'Docente Prueba 02', 'IE-001'),
      ('D-003', 'Docente Prueba 03', 'IE-001'),
      ('D-004', 'Docente Prueba 04', 'IE-001'),
      ('D-005', 'Docente Prueba 05', 'IE-002'),
      ('D-006', 'Docente Prueba 06', 'IE-002'),
      ('D-007', 'Docente Prueba 07', 'IE-002'),
      ('D-008', 'Docente Prueba 08', 'IE-002'),
      ('D-009', 'Docente Prueba 09', 'IE-003'),
      ('D-010', 'Docente Prueba 10', 'IE-003'),
      ('D-011', 'Docente Prueba 11', 'IE-003'),
      ('D-012', 'Docente Prueba 12', 'IE-003'),
      ('D-013', 'Docente Prueba 13', 'IE-004'),
      ('D-014', 'Docente Prueba 14', 'IE-004'),
      ('D-015', 'Docente Prueba 15', 'IE-004'),
      ('D-016', 'Docente Prueba 16', 'IE-004'),
      ('D-017', 'Docente Prueba 17', 'IE-005'),
      ('D-018', 'Docente Prueba 18', 'IE-005'),
      ('D-019', 'Docente Prueba 19', 'IE-005'),
      ('D-020', 'Docente Prueba 20', 'IE-005')
    ON CONFLICT (codigo) DO NOTHING
  `);
}
