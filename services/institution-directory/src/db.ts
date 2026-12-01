import { Pool } from "pg";
import { readRequiredUrl } from "@ugel/contracts";
import { hashPassword, isCurrentPasswordHash } from "./password";

/** BD propia de directory (ADR-003). */
let pool: Pool | undefined;

export interface Queryable {
  query(statement: string, params?: unknown[]): Promise<any>;
}

export function getPool(): Pool {
  if (!pool) {
    pool = new Pool({ connectionString: readRequiredUrl("DATABASE_URL") });
  }
  return pool;
}

export interface Ie {
  codigo: string;
  nombre: string;
  nivel: string;
  modalidad?: string;
  unidad_costeo?: string;
  director_id?: string;
}

export interface Docente {
  codigo: string;
  nombre: string;
  ie_codigo: string;
  dni?: string;
  apellidos?: string;
  estado?: string;
}

export interface Dispositivo {
  serial: string;
  ie_codigo: string;
  modelo: string;
  firmware: string;
  estado: string;
}

export interface Usuario {
  id: number;
  email: string;
  nombre: string;
  rol: "ADMINISTRADOR" | "ESPECIALISTA_UGEL" | "DIRECTOR_IE" | "DOCENTE" | "RESPONSABLE_IE";
  ie_scope: string | null;
  /** specs/006: teacher linked to a DOCENTE account. */
  docente_codigo?: string | null;
}

export interface Consentimiento {
  id: number;
  docente_codigo: string;
  texto_legal: string;
  otorgado_at: Date | null;
  revocado_at: Date | null;
  estado: "OTORGADO" | "REVOCADO";
}

export interface AuditoriaAcceso {
  id: number;
  user_id: number | null;
  user_email: string | null;
  rol: string | null;
  action: string;
  resource: string;
  target_ie: string | null;
  granted: boolean;
  reason: string | null;
  created_at: Date;
}

export const LEGAL_CONSENT_TEXT_LEY_29733 =
  "Conforme a la Ley N° 29733 (Ley de Protección de Datos Personales) y su Reglamento D.S. 003-2013-JUS, autorizo de manera libre, previa, expresa, informada e inequívoca el tratamiento de mis datos personales y marcaciones de asistencia exclusivamente para el control laboral y remunerativo por parte de la UGEL Huamanga.";

export async function ensureSchema(database: Queryable = getPool()): Promise<void> {
  const p = database;

  // 1. Tablas maestras
  await p.query(`
    CREATE TABLE IF NOT EXISTS ii_ee (
      codigo text PRIMARY KEY,
      nombre text NOT NULL,
      nivel text NOT NULL,
      modalidad text NOT NULL DEFAULT 'EBR',
      unidad_costeo text NOT NULL DEFAULT 'UGEL-HUAMANGA',
      director_id text
    );
    ALTER TABLE ii_ee ADD COLUMN IF NOT EXISTS modalidad text NOT NULL DEFAULT 'EBR';
    ALTER TABLE ii_ee ADD COLUMN IF NOT EXISTS unidad_costeo text NOT NULL DEFAULT 'UGEL-HUAMANGA';
    ALTER TABLE ii_ee ADD COLUMN IF NOT EXISTS director_id text;
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS docentes (
      codigo text PRIMARY KEY,
      nombre text NOT NULL,
      ie_codigo text NOT NULL REFERENCES ii_ee(codigo),
      dni text,
      apellidos text,
      estado text NOT NULL DEFAULT 'ACTIVO'
    );
    ALTER TABLE docentes ADD COLUMN IF NOT EXISTS dni text;
    ALTER TABLE docentes ADD COLUMN IF NOT EXISTS apellidos text;
    ALTER TABLE docentes ADD COLUMN IF NOT EXISTS estado text NOT NULL DEFAULT 'ACTIVO';
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS asignaciones (
      id serial PRIMARY KEY,
      docente_codigo text NOT NULL REFERENCES docentes(codigo),
      ie_codigo text NOT NULL REFERENCES ii_ee(codigo),
      vigencia_desde date NOT NULL,
      vigencia_hasta date,
      activo boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS dispositivos (
      serial text PRIMARY KEY,
      ie_codigo text NOT NULL REFERENCES ii_ee(codigo),
      modelo text NOT NULL DEFAULT 'MB560-VL',
      firmware text NOT NULL DEFAULT 'v1.0.0-synthetic',
      estado text NOT NULL DEFAULT 'OPERATIVO',
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  `);

  // 2. Control de Acceso y RBAC (Esc-04)
  await p.query(`
    CREATE TABLE IF NOT EXISTS usuarios (
      id serial PRIMARY KEY,
      email text UNIQUE NOT NULL,
      password_hash text NOT NULL,
      nombre text NOT NULL,
      rol text NOT NULL,
      ie_scope text,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    -- specs/006: a DOCENTE account is linked to at most one teacher, and a teacher to at most one account.
    ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS docente_codigo text REFERENCES docentes(codigo);
    CREATE UNIQUE INDEX IF NOT EXISTS ux_usuarios_docente_codigo ON usuarios (docente_codigo)
      WHERE docente_codigo IS NOT NULL;
  `);

  await p.query(`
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

  // Failed-login attempts used by the account lockout (SR-2)
  await p.query(`
    CREATE TABLE IF NOT EXISTS login_intentos (
      email text NOT NULL,
      intento_at timestamptz NOT NULL DEFAULT now()
    );
  `);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_login_intentos_email_at ON login_intentos (email, intento_at);`);
  // Fixed-duration lock set when the 5th failure lands inside the window (SR-2)
  await p.query(`
    CREATE TABLE IF NOT EXISTS login_bloqueos (
      email text PRIMARY KEY,
      bloqueado_hasta timestamptz NOT NULL
    );
  `);

  // 3. Consentimientos (Ley 29733 / RF-17)
  await p.query(`
    CREATE TABLE IF NOT EXISTS consentimientos (
      id serial PRIMARY KEY,
      docente_codigo text NOT NULL REFERENCES docentes(codigo),
      texto_legal text NOT NULL,
      otorgado_at timestamptz,
      revocado_at timestamptz,
      estado text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT uq_docente_consent UNIQUE (docente_codigo)
    );
  `);

  // 4. Outbox para MasterDataChanged
  await p.query(`
    CREATE TABLE IF NOT EXISTS outbox (
      id bigserial PRIMARY KEY,
      tipo text NOT NULL,
      payload jsonb NOT NULL,
      estado text NOT NULL DEFAULT 'PENDIENTE',
      created_at timestamptz NOT NULL DEFAULT now(),
      retry_count integer NOT NULL DEFAULT 0,
      published_at timestamptz
    );
  `);

  // 5. Seed inicial de II.EE.
  await p.query(`
    INSERT INTO ii_ee (codigo, nombre, nivel, modalidad, unidad_costeo) VALUES
      ('IE-001', 'IE Sintetica 001', 'PRIMARIA', 'EBR', 'UGEL-HUAMANGA'),
      ('IE-002', 'IE Sintetica 002', 'SECUNDARIA', 'EBR', 'UGEL-HUAMANGA'),
      ('IE-003', 'IE Sintetica 003', 'PRIMARIA', 'EBR', 'UGEL-HUAMANGA'),
      ('IE-004', 'IE Sintetica 004', 'SECUNDARIA', 'EBR', 'UGEL-HUAMANGA'),
      ('IE-005', 'IE Sintetica 005', 'PRIMARIA', 'EBR', 'UGEL-HUAMANGA')
    ON CONFLICT (codigo) DO NOTHING;
  `);

  // 6. Seed inicial de Docentes
  await p.query(`
    INSERT INTO docentes (codigo, nombre, ie_codigo, dni, apellidos, estado) VALUES
      ('D-001', 'Docente 01', 'IE-001', '40000001', 'Perez', 'ACTIVO'),
      ('D-002', 'Docente 02', 'IE-001', '40000002', 'Gomez', 'ACTIVO'),
      ('D-003', 'Docente 03', 'IE-001', '40000003', 'Quispe', 'ACTIVO'),
      ('D-004', 'Docente 04', 'IE-001', '40000004', 'Flores', 'ACTIVO'),
      ('D-005', 'Docente 05', 'IE-002', '40000005', 'Rojas', 'ACTIVO'),
      ('D-006', 'Docente 06', 'IE-002', '40000006', 'Diaz', 'ACTIVO'),
      ('D-007', 'Docente 07', 'IE-002', '40000007', 'Mendoza', 'ACTIVO'),
      ('D-008', 'Docente 08', 'IE-002', '40000008', 'Sanchez', 'ACTIVO'),
      ('D-009', 'Docente 09', 'IE-003', '40000009', 'Torres', 'ACTIVO'),
      ('D-010', 'Docente 10', 'IE-003', '40000010', 'Castillo', 'ACTIVO'),
      ('D-011', 'Docente 11', 'IE-003', '40000011', 'Vasquez', 'ACTIVO'),
      ('D-012', 'Docente 12', 'IE-003', '40000012', 'Romero', 'ACTIVO'),
      ('D-013', 'Docente 13', 'IE-004', '40000013', 'Alvarez', 'ACTIVO'),
      ('D-014', 'Docente 14', 'IE-004', '40000014', 'Morales', 'ACTIVO'),
      ('D-015', 'Docente 15', 'IE-004', '40000015', 'Gutierrez', 'ACTIVO'),
      ('D-016', 'Docente 16', 'IE-004', '40000016', 'Ramos', 'ACTIVO'),
      ('D-017', 'Docente 17', 'IE-005', '40000017', 'Chavez', 'ACTIVO'),
      ('D-018', 'Docente 18', 'IE-005', '40000018', 'Espinoza', 'ACTIVO'),
      ('D-019', 'Docente 19', 'IE-005', '40000019', 'Huaman', 'ACTIVO'),
      ('D-020', 'Docente 20 (Sin Consentimiento)', 'IE-005', '40000020', 'Pariona', 'ACTIVO')
    ON CONFLICT (codigo) DO NOTHING;
  `);

  // 7. Seed de Dispositivos: catalogo sintetico SIM-0001..SIM-0093, un dispositivo por IE-001..IE-093 (SR-3).
  // IE-006..IE-093 son II.EE. sinteticas que el simulador usa; IE-001..IE-005 ya se sembraron arriba.
  await p.query(`
    INSERT INTO ii_ee (codigo, nombre, nivel, modalidad, unidad_costeo)
    SELECT 'IE-' || lpad(n::text, 3, '0'),
           'IE Sintetica ' || lpad(n::text, 3, '0'),
           CASE WHEN n % 2 = 1 THEN 'PRIMARIA' ELSE 'SECUNDARIA' END,
           'EBR',
           'UGEL-HUAMANGA'
    FROM generate_series(6, 93) AS n
    ON CONFLICT DO NOTHING;
  `);
  await p.query(`
    INSERT INTO dispositivos (serial, ie_codigo, modelo, firmware, estado)
    SELECT 'SIM-' || lpad(n::text, 4, '0'),
           'IE-' || lpad(n::text, 3, '0'),
           'MB560-VL',
           'v1.0.0-synthetic',
           'OPERATIVO'
    FROM generate_series(1, 93) AS n
    ON CONFLICT (serial) DO NOTHING;
  `);

  // 8. Seed de usuarios sintéticos para RBAC (Esc-04). Sin credencial configurada no se siembra ningún usuario.
  // Fuentes: SEED_USER_PASSWORD (se guarda como hash scrypt salado por usuario) o, para entornos aislados,
  // DEMO_ACCOUNT_SCRYPT_HASH (hash `scrypt$<sal>$<hash>` ya calculado). Un hash vigente nunca se sobrescribe;
  // los marcadores heredados ('sha256:...' u otros formatos) se reemplazan.
  const seedPassword = process.env.SEED_USER_PASSWORD;
  const demoHash = process.env.DEMO_ACCOUNT_SCRYPT_HASH;
  if (demoHash && !isCurrentPasswordHash(demoHash)) {
    throw new Error("DEMO_ACCOUNT_SCRYPT_HASH must be a valid scrypt$<salt>$<hash> hash");
  }
  const seedHash = demoHash ? () => demoHash : seedPassword ? () => hashPassword(seedPassword) : undefined;
  if (seedHash) {
    const seedUsers: Array<[string, string, string, string | null]> = [
      ["admin@ugel.gob.pe", "Admin Sistema", "ADMINISTRADOR", null],
      ["especialista@ugel.gob.pe", "Especialista UGEL", "ESPECIALISTA_UGEL", null],
      ["director.ie001@ugel.gob.pe", "Director IE 001", "DIRECTOR_IE", "IE-001"],
      ["director.ie002@ugel.gob.pe", "Director IE 002", "DIRECTOR_IE", "IE-002"],
      ["docente.d001@ugel.gob.pe", "Docente 01", "DOCENTE", "IE-001"],
    ];
    for (const [email, nombre, rol, ieScope] of seedUsers) {
      await p.query(
        `INSERT INTO usuarios (email, password_hash, nombre, rol, ie_scope) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (email) DO UPDATE
           SET rol = EXCLUDED.rol,
               ie_scope = EXCLUDED.ie_scope,
               password_hash = CASE
                 WHEN usuarios.password_hash LIKE 'scrypt$%' THEN usuarios.password_hash
                 ELSE EXCLUDED.password_hash
               END`,
        [email, seedHash(), nombre, rol, ieScope],
      );
    }
    // specs/006: the synthetic teacher account is linked to its synthetic teacher, once.
    await p.query(
      `UPDATE usuarios SET docente_codigo = 'D-001'
       WHERE email = 'docente.d001@ugel.gob.pe' AND docente_codigo IS NULL
         AND EXISTS (SELECT 1 FROM docentes WHERE codigo = 'D-001' AND ie_codigo = usuarios.ie_scope)`,
    );
  } else {
    console.warn("[institution-directory] SEED_USER_PASSWORD no definido: no se siembran usuarios");
  }

  if (process.env.NODE_ENV !== "production" && process.env.ENABLE_SYNTHETIC_CONSENT_SEED === "true" && seedHash) {
    // 9. Seed de Consentimientos (Ley 29733)
    // Docentes con terminación '20' (D-020) tienen consentimiento REVOCADO para probar el gate de consentimiento.
    await p.query(
      `INSERT INTO consentimientos (docente_codigo, texto_legal, otorgado_at, revocado_at, estado)
       SELECT codigo, $1,
              CASE WHEN codigo = 'D-020' THEN NULL ELSE now() END,
              CASE WHEN codigo = 'D-020' THEN now() ELSE NULL END,
              CASE WHEN codigo = 'D-020' THEN 'REVOCADO' ELSE 'OTORGADO' END
       FROM docentes
       WHERE codigo ~ '^D-(00[1-9]|01[0-9]|020)$'
         AND dni = '40000' || right(codigo, 3)
         AND nombre = CASE WHEN codigo = 'D-020' THEN 'Docente 20 (Sin Consentimiento)'
                           ELSE 'Docente ' || right(codigo, 2) END
       ON CONFLICT (docente_codigo) DO NOTHING`,
      [LEGAL_CONSENT_TEXT_LEY_29733],
    );
  }
}
