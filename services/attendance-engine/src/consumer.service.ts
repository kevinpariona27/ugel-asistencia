import { Injectable, OnModuleDestroy, OnModuleInit, Inject } from "@nestjs/common";
import amqp, { AmqpConnectionManager, ChannelWrapper } from "amqp-connection-manager";
import * as amqplib from "amqplib";
import {
  EXCHANGE_EVENTS,
  QUEUE_ENGINE_ATTENDANCE,
  ROUTING_ATTENDANCE,
  type AttendanceConsolidatedV1,
  type AttendanceEventV1,
  type IncidenceRecordedV1,
} from "@ugel/contracts";
import { readRequiredUrl } from "@ugel/contracts";
import { getPool, ensureSchema } from "./db";
import { consolidateDay } from "./consolidation";
import { RulesEngine, type JornadaLaboral, type PermisoContext } from "./rules-engine";
import { OutboxService } from "./outbox.service";

/** Period of the background outbox drain (ms). */
const OUTBOX_DRAIN_MS = Number(process.env.OUTBOX_DRAIN_MS ?? 2000);

/**
 * Consumidor transaccional de AttendanceEvent (I-3):
 * - Evalúa reglas de asistencia y tolerancias conforme a R.S.G. 326-2017-MINEDU.
 * - Registra incidencias trazables a norma en la BD.
 * - Ejecuta consolidación diaria y encola eventos en outbox de forma atómica.
 * - Drena y publica outbox a RabbitMQ.
 */
@Injectable()
export class EngineConsumer implements OnModuleInit, OnModuleDestroy {
  private connection?: AmqpConnectionManager;
  private channel?: ChannelWrapper;
  private readonly rulesEngine = new RulesEngine();
  private drainTimer?: NodeJS.Timeout;

  constructor(@Inject(OutboxService) private readonly outbox: OutboxService) {}

  async onModuleInit() {
    await ensureSchema();
    const url = readRequiredUrl("RABBITMQ_URL");
    this.connection = amqp.connect([url]);
    this.channel = this.connection.createChannel({
      json: false,
      setup: async (ch: amqplib.Channel) => {
        await ch.prefetch(1);
        await ch.assertExchange(EXCHANGE_EVENTS, "topic", { durable: true });
        await ch.assertQueue(QUEUE_ENGINE_ATTENDANCE, {
          durable: true,
          arguments: {
            "x-dead-letter-exchange": "ugel.dlx",
            "x-dead-letter-routing-key": ROUTING_ATTENDANCE,
          },
        });
        await ch.bindQueue(QUEUE_ENGINE_ATTENDANCE, EXCHANGE_EVENTS, ROUTING_ATTENDANCE);
      },
    });

    // Events queued outside marking processing (e.g. a decision on a justification, specs/003 SR-4)
    // must not wait for the next mark: drain the outbox periodically too.
    this.drainTimer = setInterval(() => {
      if (this.channel) void this.outbox.drainPending(this.channel).catch((err) => console.error("[engine] outbox drain failed:", err));
    }, OUTBOX_DRAIN_MS);
    this.drainTimer.unref?.();

    await this.channel.consume(
      QUEUE_ENGINE_ATTENDANCE,
      (msg: amqplib.ConsumeMessage | null) => {
        if (!msg) return;
        void this.handle(msg);
      },
      { noAck: false },
    );
    console.log("[attendance-engine] consumiendo", QUEUE_ENGINE_ATTENDANCE);
  }

  private async handle(msg: amqplib.ConsumeMessage): Promise<void> {
    try {
      const ev = JSON.parse(msg.content.toString()) as AttendanceEventV1 & { traceparent?: string };
      const headerTrace = msg.properties.headers?.traceparent;
      if (!ev.traceparent && headerTrace) {
        ev.traceparent = String(headerTrace);
      }
      await this.processEvent(ev);
      this.channel!.ack(msg);
    } catch (err) {
      console.error("[attendance-engine] fallo procesando mensaje:", err);
      this.channel!.nack(msg, false, false);
    }
  }

  private async processEvent(ev: AttendanceEventV1 & { traceparent?: string }): Promise<void> {
    const pool = getPool();
    const client = await pool.connect();
    const day = ev.deviceTimestamp.slice(0, 10);

    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`${ev.ieId}:${day}`]);

      // 1. Obtiene jornada laboral de la IE
      const jRes = await client.query(
        `SELECT hora_ingreso, hora_salida, tolerancia_minutos, tolerancia_max_minutos, horas_jornada_diaria, nivel, turno
         FROM jornadas_laborales
         WHERE ie_id = $1
         LIMIT 1`,
        [ev.ieId],
      );

      const jRow = jRes.rows[0];
      const jornada: JornadaLaboral = {
        ieId: ev.ieId,
        nivel: jRow?.nivel ?? "PRIMARIA",
        turno: jRow?.turno ?? "MANANA",
        horaIngreso: jRow?.hora_ingreso ?? "08:00:00",
        horaSalida: jRow?.hora_salida ?? "13:00:00",
        toleranciaMinutos: Number(jRow?.tolerancia_minutos ?? 15),
        toleranciaMaxMinutos: Number(jRow?.tolerancia_max_minutos ?? 60),
        horasJornadaDiaria: Number(jRow?.horas_jornada_diaria ?? 6),
      };

      // 2. Consulta si es feriado o tiene permiso/justificación
      const ferRes = await client.query(
        `SELECT 1 FROM feriados_calendario WHERE fecha = $1`,
        [day],
      );
      const isFeriado = ferRes.rows.length > 0;

      const permRes = await client.query(
        `SELECT tipo, estado, motivo, horas_descuento
         FROM permisos_justificaciones
         WHERE ie_id = $1 AND docente_pin = $2
           AND $3 BETWEEN fecha_inicio AND fecha_fin
           AND estado = 'APROBADO'
         LIMIT 1`,
        [ev.ieId, ev.userPin, day],
      );
      const permiso: PermisoContext | null = permRes.rows[0] ?? null;

      // 3. Copia inmutable de la marcación
      await client.query(
        `INSERT INTO marcaciones (device_serial, user_pin, device_timestamp, type, status, ie_id)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (device_serial, user_pin, device_timestamp) DO NOTHING`,
        [ev.deviceSerial, ev.userPin, ev.deviceTimestamp, ev.type, ev.status, ev.ieId],
      );

      // 4. Si la marcación fue aceptada y es de ingreso (IN), evalúa la incidencia normativa
      let incidenceId: number | null = null;
      let evaluatedType = "PUNTUAL";

      if (ev.status === "ACCEPTED" && ev.type === "IN") {
        const evaluation = this.rulesEngine.evaluateAttendance(
          ev.deviceTimestamp,
          jornada,
          permiso,
          isFeriado,
        );
        evaluatedType = evaluation.tipo;

        const incRes = await client.query(
          `INSERT INTO incidencias (
             ie_id, docente_pin, fecha, tipo, minutos_tardanza,
             regla_aplicada, estado, observacion
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (ie_id, docente_pin, fecha, tipo) DO UPDATE
             SET minutos_tardanza = EXCLUDED.minutos_tardanza,
                 regla_aplicada = EXCLUDED.regla_aplicada,
                 estado = EXCLUDED.estado,
                 observacion = EXCLUDED.observacion
           RETURNING id`,
          [
            ev.ieId,
            ev.userPin,
            day,
            evaluation.tipo,
            evaluation.minutosTardanza,
            evaluation.reglaAplicada,
            evaluation.estado,
            evaluation.observacion ?? null,
          ],
        );
        incidenceId = Number(incRes.rows[0]?.id);

        // Si se generó una incidencia relevante, se encola en outbox
        if (evaluation.tipo !== "PUNTUAL" && evaluation.tipo !== "FERIADO") {
          const incEvent: IncidenceRecordedV1 = {
            eventId: `${ev.ieId}-${day}-${ev.userPin}-${evaluation.tipo}`,
            schemaVersion: 1,
            incidenceId: incidenceId!,
            ieId: ev.ieId,
            docentePin: ev.userPin,
            date: day,
            type: evaluation.tipo,
            minutosTardanza: evaluation.minutosTardanza,
            rule: evaluation.reglaAplicada,
            status: evaluation.estado,
          };
          await this.outbox.enqueue(client, "IncidenceRecorded", incEvent, ev.traceparent);
        }
      }

      // 5. Consolidación diaria determinista
      const summary = await consolidateDay(client, ev.ieId, day);
      const consolidated: AttendanceConsolidatedV1 = {
        eventId: `${ev.ieId}-${day}-v${summary.version}`,
        schemaVersion: 1,
        ieId: ev.ieId,
        date: day,
        docentesPresentes: summary.presentes,
        docentesTardanza: summary.tardanzas,
        docentesFalta: summary.faltas,
        totalDocentes: summary.total,
      };

      // 6. Outbox atómico con la transacción
      await this.outbox.enqueue(client, "AttendanceConsolidated", consolidated, ev.traceparent);

      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }

    // 7. Drena y publica eventos pendientes a RabbitMQ
    if (this.channel) {
      await this.outbox.drainPending(this.channel);
    }
  }

  onModuleDestroy() {
    if (this.drainTimer) clearInterval(this.drainTimer);
    this.connection?.close();
  }
}
