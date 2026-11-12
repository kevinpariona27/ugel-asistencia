import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import amqp, { AmqpConnectionManager, ChannelWrapper } from "amqp-connection-manager";
import * as amqplib from "amqplib";
import {
  EXCHANGE_EVENTS,
  QUEUE_ENGINE_ATTENDANCE,
  ROUTING_ATTENDANCE,
  ROUTING_CONSOLIDATED,
  type AttendanceConsolidatedV1,
  type AttendanceEventV1,
} from "@ugel/contracts";
import { getPool, ensureSchema } from "./db";
import { consolidateDay } from "./consolidation";

/**
 * Consumidor del walking skeleton (I-1):
 *   AttendanceEvent -> consolidacion minima del dia -> outbox -> AttendanceConsolidated.
 * I-2: idempotencia completa; I-3: reglas RSG 326-2017, incidencias y descuentos.
 */
@Injectable()
export class EngineConsumer implements OnModuleInit, OnModuleDestroy {
  private connection?: AmqpConnectionManager;
  private channel?: ChannelWrapper;

  async onModuleInit() {
    await ensureSchema();
    const url = process.env.RABBITMQ_URL ?? "amqp://ugel:ugel_dev_only@rabbitmq:5672";
    this.connection = amqp.connect([url]);
    this.channel = this.connection.createChannel({
      json: false,
      setup: async (ch: amqplib.Channel) => {
        await ch.assertExchange(EXCHANGE_EVENTS, "topic", { durable: true });
        await ch.assertQueue(QUEUE_ENGINE_ATTENDANCE, {
          durable: true,
          arguments: {
            // DLQ por cola (ADR-004): ningun mensaje se descarta silenciosamente
            "x-dead-letter-exchange": "ugel.dlx",
            "x-dead-letter-routing-key": ROUTING_ATTENDANCE,
          },
        });
        await ch.bindQueue(QUEUE_ENGINE_ATTENDANCE, EXCHANGE_EVENTS, ROUTING_ATTENDANCE);
      },
    });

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
      const ev = JSON.parse(msg.content.toString()) as AttendanceEventV1;
      await this.processEvent(ev);
      this.channel!.ack(msg);
    } catch (err) {
      console.error("[attendance-engine] fallo procesando mensaje:", err);
      // I-2: reintentos con backoff antes de DLQ. Skeleton: DLQ directa.
      this.channel!.nack(msg, false, false);
    }
  }

  private async processEvent(ev: AttendanceEventV1): Promise<void> {
    const pool = getPool();
    const day = ev.deviceTimestamp.slice(0, 10);
    // Copia inmutable de la marcacion (RF-22; fuente del recalculo determinista)
    await pool.query(
      `INSERT INTO marcaciones (device_serial, user_pin, device_timestamp, type, status, ie_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (device_serial, user_pin, device_timestamp) DO NOTHING`,
      [ev.deviceSerial, ev.userPin, ev.deviceTimestamp, ev.type, ev.status, ev.ieId],
    );
    // Consolidacion minima del dia (I-3 la sustituye por reglas completas)
    const summary = await consolidateDay(pool, ev.ieId, day);
    const consolidated: AttendanceConsolidatedV1 = {
      eventId: `${ev.ieId}-${day}-v${summary.version}`,
      schemaVersion: 1,
      ieId: ev.ieId,
      date: day,
      docentesPresentes: summary.presentes,
      docentesTardanza: 0,
      docentesFalta: summary.faltas,
      totalDocentes: summary.total,
    };
    // Outbox atómico con la transaccion (ADR-004; I-3 formaliza)
    await pool.query(
      `INSERT INTO outbox (tipo, payload, estado) VALUES ('AttendanceConsolidated', $1, 'PENDIENTE')`,
      [JSON.stringify(consolidated)],
    );
    await this.channel!.publish(
      EXCHANGE_EVENTS,
      ROUTING_CONSOLIDATED,
      Buffer.from(JSON.stringify(consolidated)),
      { contentType: "application/json", persistent: true },
    );
    await pool.query(
      `UPDATE outbox SET estado = 'PUBLICADO' WHERE tipo = 'AttendanceConsolidated' AND payload = $1`,
      [JSON.stringify(consolidated)],
    );
  }

  onModuleDestroy() {
    this.connection?.close();
  }
}
