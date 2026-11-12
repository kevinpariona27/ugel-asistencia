import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import amqp, { AmqpConnectionManager, ChannelWrapper } from "amqp-connection-manager";
import * as amqplib from "amqplib";
import type { WebSocketServer } from "ws";
import type { WebSocket } from "ws";
import { EXCHANGE_EVENTS, QUEUE_REPORTING_CONSOLIDATED, ROUTING_CONSOLIDATED } from "@ugel/contracts";
import { getPool } from "./db";

/** Consumidor de AttendanceConsolidated -> proyeccion CQRS-lite + fan-out WebSocket (ADR-012). */
@Injectable()
export class ProjectionService implements OnModuleInit, OnModuleDestroy {
  private static wss?: WebSocketServer;
  private connection?: AmqpConnectionManager;
  private channel?: ChannelWrapper;

  static attachWss(wss: WebSocketServer): void {
    ProjectionService.wss = wss;
  }

  async onModuleInit() {
    const url = process.env.RABBITMQ_URL ?? "amqp://ugel:ugel_dev_only@rabbitmq:5672";
    this.connection = amqp.connect([url]);
    this.channel = this.connection.createChannel({
      json: false,
      setup: async (ch: amqplib.Channel) => {
        await ch.assertExchange(EXCHANGE_EVENTS, "topic", { durable: true });
        await ch.assertQueue(QUEUE_REPORTING_CONSOLIDATED, { durable: true });
        await ch.bindQueue(QUEUE_REPORTING_CONSOLIDATED, EXCHANGE_EVENTS, ROUTING_CONSOLIDATED);
      },
    });
    await this.channel.consume(
      QUEUE_REPORTING_CONSOLIDATED,
      (msg: amqplib.ConsumeMessage | null) => {
        if (!msg) return;
        void this.handle(msg);
      },
      { noAck: false },
    );
    console.log("[reporting] consumiendo", QUEUE_REPORTING_CONSOLIDATED);
  }

  private async handle(msg: amqplib.ConsumeMessage): Promise<void> {
    try {
      const ev = JSON.parse(msg.content.toString()) as {
        ieId: string;
        date: string;
        docentesPresentes: number;
        docentesFalta: number;
        totalDocentes: number;
      };
      await getPool().query(
        `INSERT INTO proy_consolidado (ie_id, fecha, presentes, faltas, total, updated_at)
         VALUES ($1, $2, $3, $4, $5, now())
         ON CONFLICT (ie_id, fecha) DO UPDATE
           SET presentes = EXCLUDED.presentes, faltas = EXCLUDED.faltas,
               total = EXCLUDED.total, updated_at = now()`,
        [ev.ieId, ev.date, ev.docentesPresentes, ev.docentesFalta, ev.totalDocentes],
      );
      ProjectionService.broadcast(ev);
      this.channel!.ack(msg);
    } catch (err) {
      console.error("[reporting] fallo proyeccion:", err);
      this.channel!.nack(msg, false, false);
    }
  }

  static broadcast(payload: unknown): void {
    const data = JSON.stringify({ type: "consolidated", payload });
    for (const client of ProjectionService.wss?.clients ?? []) {
      if ((client as WebSocket).readyState === 1) {
        (client as WebSocket).send(data);
      }
    }
  }

  onModuleDestroy() {
    this.connection?.close();
  }
}
