import { Pool } from "pg";
import { readRequiredUrl } from "@ugel/contracts";

/**
 * BD propia del attendance-engine (ADR-003).
 * I-3: modelo completo de reglas, jornadas, incidencias, permisos, descuentos y outbox.
 * "Interpretación propia conforme a R.S.G. 326-2017-MINEDU, pendiente de validación por especialista" (ajuste 3).
 */
let pool: Pool | undefined;

export function getPool(): Pool {
  if (!pool) {
    pool = new Pool({ connectionString: readRequiredUrl("DATABASE_URL") });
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
      id           bigserial PRIMARY KEY,
      tipo         text NOT NULL,
      payload      jsonb NOT NULL,
      estado       text NOT NULL DEFAULT 'PENDIENTE',
      trace_id     text,
      retry_count  int NOT NULL DEFAULT 0,
      published_at timestamptz,
      created_at   timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE outbox ADD COLUMN IF NOT EXISTS trace_id text;
    ALTER TABLE outbox ADD COLUMN IF NOT EXISTS retry_count int NOT NULL DEFAULT 0;
    ALTER TABLE outbox ADD COLUMN IF NOT EXISTS published_at timestamptz;

    CREATE TABLE IF NOT EXISTS docentes_skeleton (
      ie_id       text NOT NULL,
      docente_pin text NOT NULL,
      remuneracion numeric(10,2) NOT NULL DEFAULT 3100.00,
      PRIMARY KEY (ie_id, docente_pin)
    );
    ALTER TABLE docentes_skeleton ADD COLUMN IF NOT EXISTS remuneracion numeric(10,2) NOT NULL DEFAULT 3100.00;

    CREATE TABLE IF NOT EXISTS jornadas_laborales (
      ie_id                  text NOT NULL,
      nivel                  text NOT NULL,
      turno                  text NOT NULL,
      hora_ingreso           time NOT NULL,
      hora_salida            time NOT NULL,
      tolerancia_minutos     int NOT NULL DEFAULT 15,
      tolerancia_max_minutos int NOT NULL DEFAULT 60,
      horas_jornada_diaria   int NOT NULL DEFAULT 6,
      PRIMARY KEY (ie_id, nivel, turno)
    );

    CREATE TABLE IF NOT EXISTS feriados_calendario (
      fecha        date PRIMARY KEY,
      descripcion  text NOT NULL,
      tipo         text NOT NULL DEFAULT 'NACIONAL'
    );

    CREATE TABLE IF NOT EXISTS incidencias (
      id               bigserial PRIMARY KEY,
      ie_id            text NOT NULL,
      docente_pin      text NOT NULL,
      fecha            date NOT NULL,
      tipo             text NOT NULL,
      minutos_tardanza int NOT NULL DEFAULT 0,
      regla_aplicada   text NOT NULL,
      estado           text NOT NULL DEFAULT 'PENDIENTE',
      observacion      text,
      trace_id         text,
      created_at       timestamptz NOT NULL DEFAULT now(),
      UNIQUE (ie_id, docente_pin, fecha, tipo)
    );

    CREATE TABLE IF NOT EXISTS permisos_justificaciones (
      id                bigserial PRIMARY KEY,
      ie_id             text NOT NULL,
      docente_pin       text NOT NULL,
      tipo              text NOT NULL,
      fecha_inicio      date NOT NULL,
      fecha_fin         date NOT NULL,
      motivo            text NOT NULL,
      documento_adjunto text,
      horas_descuento   int NOT NULL DEFAULT 0,
      estado            text NOT NULL DEFAULT 'PENDIENTE',
      solicitado_at     timestamptz NOT NULL DEFAULT now(),
      aprobado_at       timestamptz,
      aprobado_por      text,
      trace_id          text
    );
    -- specs/006: who filed the request (teacher or director), for the decision trail.
    ALTER TABLE permisos_justificaciones
      ADD COLUMN IF NOT EXISTS solicitado_por text,
      ADD COLUMN IF NOT EXISTS solicitado_rol text;

    -- Decision history of each request (specs/003 SR-2): one row per accepted decision.
    CREATE TABLE IF NOT EXISTS decisiones_solicitud (
      id           bigserial PRIMARY KEY,
      solicitud_id bigint NOT NULL REFERENCES permisos_justificaciones(id),
      decision     text NOT NULL CHECK (decision IN ('APROBADO', 'RECHAZADO')),
      motivo       text NOT NULL,
      actor_id     text NOT NULL,
      actor_rol    text NOT NULL,
      decidido_at  timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX IF NOT EXISTS decisiones_solicitud_solicitud_idx ON decisiones_solicitud (solicitud_id);

    CREATE TABLE IF NOT EXISTS reglas_descuento (
      codigo           text PRIMARY KEY,
      descripcion      text NOT NULL,
      norma_referencia text NOT NULL,
      factor_tipo      text NOT NULL
    );

    CREATE TABLE IF NOT EXISTS descuentos_liquidados (
      id                     bigserial PRIMARY KEY,
      periodo                text NOT NULL,
      ie_id                  text NOT NULL,
      docente_pin            text NOT NULL,
      minutos_tardanza       int NOT NULL DEFAULT 0,
      dias_falta             int NOT NULL DEFAULT 0,
      horas_permiso_sin_goce int NOT NULL DEFAULT 0,
      dias_huelga            int NOT NULL DEFAULT 0,
      total_descuento_soles  numeric(10,2) NOT NULL DEFAULT 0.00,
      detalles               jsonb NOT NULL,
      calculado_at           timestamptz NOT NULL DEFAULT now(),
      UNIQUE (periodo, ie_id, docente_pin)
    );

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

  // Semillas normativas R.S.G. 326-2017
  await p.query(`
    INSERT INTO reglas_descuento (codigo, descripcion, norma_referencia, factor_tipo) VALUES
      ('RSG-326-ART-TARDANZA', 'Descuento proporcional por tardanzas acumuladas en el mes', 'R.S.G. N° 326-2017-MINEDU', 'MINUTOS_ACUMULADOS'),
      ('RSG-326-ART-INASISTENCIA', 'Descuento de dia completo por falta injustificada', 'R.S.G. N° 326-2017-MINEDU', 'DIA_COMPLETO'),
      ('RSG-326-ART-PERMISO-SIN-GOCE', 'Descuento por permiso particular sin goce de remuneracion', 'R.S.G. N° 326-2017-MINEDU', 'HORAS_O_DIAS'),
      ('RSG-326-ANEXO-04-HUELGA', 'Descuento diferenciado por dias de huelga o paralizacion', 'R.S.G. N° 326-2017-MINEDU Anexo 04', 'DIA_HUELGA_DIFERENCIADO')
    ON CONFLICT (codigo) DO NOTHING;

    INSERT INTO feriados_calendario (fecha, descripcion, tipo) VALUES
      ('2026-05-01', 'Dia del Trabajo', 'NACIONAL'),
      ('2026-06-29', 'San Pedro y San Pablo', 'NACIONAL'),
      ('2026-07-28', 'Fiestas Patrias', 'NACIONAL'),
      ('2026-07-29', 'Fiestas Patrias', 'NACIONAL'),
      ('2026-12-09', 'Batalla de Ayacucho', 'REGIONAL_NACIONAL')
    ON CONFLICT (fecha) DO NOTHING;
  `);

  // Asegura docentes_skeleton y jornadas_laborales para las 5 II.EE. de prueba
  const ies = ["IE-001", "IE-002", "IE-003", "IE-004", "IE-005"];
  for (const ie of ies) {
    const base = ies.indexOf(ie) * 4 + 1;
    for (let i = 0; i < 4; i++) {
      const pin = `D-${String(base + i).padStart(3, "0")}`;
      await p.query(
        `INSERT INTO docentes_skeleton (ie_id, docente_pin, remuneracion)
         VALUES ($1, $2, 3100.00)
         ON CONFLICT (ie_id, docente_pin) DO NOTHING`,
        [ie, pin],
      );
    }

    const nivel = ie === "IE-002" || ie === "IE-004" ? "SECUNDARIA" : "PRIMARIA";
    const horaIngreso = nivel === "SECUNDARIA" ? "07:30:00" : "08:00:00";
    const horaSalida = nivel === "SECUNDARIA" ? "13:30:00" : "13:00:00";
    await p.query(
      `INSERT INTO jornadas_laborales (ie_id, nivel, turno, hora_ingreso, hora_salida, tolerancia_minutos, tolerancia_max_minutos, horas_jornada_diaria)
       VALUES ($1, $2, 'MANANA', $3, $4, 15, 60, 6)
       ON CONFLICT (ie_id, nivel, turno) DO NOTHING`,
      [ie, nivel, horaIngreso, horaSalida],
    );
  }
}
