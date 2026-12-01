import { Pool } from "pg";
import { readRequiredUrl } from "@ugel/contracts";

/** BD propia de reporting (ADR-003). CQRS-lite de lectura y reportes normativos (I-5). */
let pool: Pool | undefined;

export function getPool(): Pool {
  if (!pool) {
    pool = new Pool({ connectionString: readRequiredUrl("DATABASE_URL") });
  }
  return pool;
}

export interface ProyConsolidadoRow {
  ie_id: string;
  fecha: string;
  presentes: number;
  faltas: number;
  total: number;
  sin_datos: boolean;
  updated_at: Date;
}

export interface ProyDocenteRow {
  ie_id: string;
  fecha: string;
  docente_pin: string;
  estado: string;
  minutos_tardanza: number;
  regla?: string;
  updated_at: Date;
}

export interface ReporteGenerado {
  id: number;
  tipo: "FORMATO_01" | "FORMATO_02";
  ie_id: string;
  periodo: string;
  formato: "JSON" | "CSV" | "XLSX" | "PDF";
  archivo_url?: string;
  checksum_sha256: string;
  contenido?: string;
  generado_por: string;
  generado_at: Date;
}

export async function ensureSchema(): Promise<void> {
  const p = getPool();
  // One multi-statement query runs as a single implicit transaction; the advisory lock serializes
  // concurrent service starts so the specs/004 ALTERs and backfill never race each other.
  await p.query(`
    SELECT pg_advisory_xact_lock(55004);

    CREATE TABLE IF NOT EXISTS proy_consolidado (
      ie_id text NOT NULL,
      fecha date NOT NULL,
      presentes int NOT NULL,
      faltas int NOT NULL,
      total int NOT NULL,
      sin_datos boolean NOT NULL DEFAULT false,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (ie_id, fecha)
    );
    ALTER TABLE proy_consolidado ADD COLUMN IF NOT EXISTS sin_datos boolean NOT NULL DEFAULT false;

    CREATE TABLE IF NOT EXISTS proy_asistencia_docente (
      ie_id text NOT NULL,
      fecha date NOT NULL,
      docente_pin text NOT NULL,
      estado text NOT NULL,
      minutos_tardanza int NOT NULL DEFAULT 0,
      regla text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (ie_id, fecha, docente_pin)
    );

    CREATE TABLE IF NOT EXISTS reportes_generados (
      id serial PRIMARY KEY,
      tipo text NOT NULL,
      ie_id text NOT NULL,
      periodo text NOT NULL,
      formato text NOT NULL,
      archivo_url text,
      checksum_sha256 text NOT NULL,
      contenido text,
      generado_por text NOT NULL DEFAULT 'SISTEMA',
      generado_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS remisiones_mensuales (
      id serial PRIMARY KEY,
      institution text NOT NULL,
      period text NOT NULL,
      version text NOT NULL,
      submitted_by text NOT NULL,
      submitted_at timestamptz NOT NULL,
      receipt text NOT NULL,
      UNIQUE (institution, period)
    );

    CREATE TABLE IF NOT EXISTS remisiones_historial (
      id serial PRIMARY KEY,
      submission_id int NOT NULL REFERENCES remisiones_mensuales(id) ON DELETE CASCADE,
      action text NOT NULL,
      actor_id text NOT NULL,
      actor_role text NOT NULL,
      recorded_at timestamptz NOT NULL DEFAULT now()
    );

    -- specs/004 (R2): additive columns; existing closes stay REMITIDO as version 1.
    ALTER TABLE remisiones_mensuales
      ADD COLUMN IF NOT EXISTS estado text NOT NULL DEFAULT 'REMITIDO' CHECK (estado IN ('REMITIDO', 'OBSERVADO')),
      ADD COLUMN IF NOT EXISTS numero_version int NOT NULL DEFAULT 1,
      ADD COLUMN IF NOT EXISTS observacion text;
    ALTER TABLE remisiones_historial
      ADD COLUMN IF NOT EXISTS motivo text,
      ADD COLUMN IF NOT EXISTS numero_version int;

    CREATE TABLE IF NOT EXISTS remisiones_versiones (
      id serial PRIMARY KEY,
      submission_id int NOT NULL REFERENCES remisiones_mensuales(id) ON DELETE CASCADE,
      numero_version int NOT NULL,
      version text NOT NULL,
      receipt text NOT NULL UNIQUE,
      submitted_by text NOT NULL,
      submitted_at timestamptz NOT NULL,
      UNIQUE (submission_id, numero_version)
    );
    INSERT INTO remisiones_versiones (submission_id, numero_version, version, receipt, submitted_by, submitted_at)
      SELECT m.id, 1, m.version, m.receipt, m.submitted_by, m.submitted_at
      FROM remisiones_mensuales m
      WHERE NOT EXISTS (SELECT 1 FROM remisiones_versiones v WHERE v.submission_id = m.id)
      ON CONFLICT DO NOTHING;

    -- specs/005: visado per version, sworn statement, single-teacher flag and non-working calendar.
    ALTER TABLE remisiones_versiones
      ADD COLUMN IF NOT EXISTS visado_por text,
      ADD COLUMN IF NOT EXISTS visado_at timestamptz;
    ALTER TABLE remisiones_historial ADD COLUMN IF NOT EXISTS declaracion text;
    CREATE TABLE IF NOT EXISTS remision_config_ie (
      institution text PRIMARY KEY,
      unidocente boolean NOT NULL DEFAULT false,
      updated_by text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE TABLE IF NOT EXISTS calendario_no_laborable (
      fecha date PRIMARY KEY,
      descripcion text NOT NULL,
      fuente text NOT NULL DEFAULT 'SEMILLA'
    );
    -- Seeds are applied once: an administrator's later deletion is not undone by a restart.
    CREATE TABLE IF NOT EXISTS esquema_semillas (
      nombre text PRIMARY KEY,
      aplicada_at timestamptz NOT NULL DEFAULT now()
    );
    WITH marker AS (
      INSERT INTO esquema_semillas (nombre) VALUES ('calendario-no-laborable-2026-2027')
      ON CONFLICT DO NOTHING RETURNING 1
    )
    INSERT INTO calendario_no_laborable (fecha, descripcion)
    SELECT v.fecha::date, v.descripcion FROM (VALUES
      ('2026-01-01', 'Año Nuevo'), ('2026-01-02', 'Día no laborable del sector público'),
      ('2026-04-02', 'Jueves Santo'), ('2026-04-03', 'Viernes Santo'), ('2026-05-01', 'Día del Trabajo'),
      ('2026-06-07', 'Batalla de Arica y Día de la Bandera'), ('2026-06-29', 'San Pedro y San Pablo'),
      ('2026-07-23', 'Día de la Fuerza Aérea del Perú'), ('2026-07-28', 'Fiestas Patrias'), ('2026-07-29', 'Fiestas Patrias'),
      ('2026-08-06', 'Batalla de Junín'), ('2026-08-30', 'Santa Rosa de Lima'), ('2026-10-08', 'Combate de Angamos'),
      ('2026-11-01', 'Todos los Santos'), ('2026-12-08', 'Inmaculada Concepción'), ('2026-12-09', 'Batalla de Ayacucho'),
      ('2026-12-25', 'Navidad'),
      ('2027-01-01', 'Año Nuevo'), ('2027-03-25', 'Jueves Santo'), ('2027-03-26', 'Viernes Santo'),
      ('2027-05-01', 'Día del Trabajo'), ('2027-06-07', 'Batalla de Arica y Día de la Bandera'),
      ('2027-06-29', 'San Pedro y San Pablo'), ('2027-07-23', 'Día de la Fuerza Aérea del Perú'),
      ('2027-07-28', 'Fiestas Patrias'), ('2027-07-29', 'Fiestas Patrias'), ('2027-08-06', 'Batalla de Junín'),
      ('2027-08-30', 'Santa Rosa de Lima'), ('2027-10-08', 'Combate de Angamos'), ('2027-11-01', 'Todos los Santos'),
      ('2027-12-08', 'Inmaculada Concepción'), ('2027-12-09', 'Batalla de Ayacucho'), ('2027-12-25', 'Navidad')
    ) AS v(fecha, descripcion)
    WHERE EXISTS (SELECT 1 FROM marker)
    ON CONFLICT DO NOTHING;

    CREATE TABLE IF NOT EXISTS auditoria_accesos (
      id serial PRIMARY KEY,
      user_id integer,
      user_email text,
      rol text,
      action text NOT NULL,
      resource text NOT NULL,
      target_ie text,
      granted boolean NOT NULL,
      reason text,
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `);
}
