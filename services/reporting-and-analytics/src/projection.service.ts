import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import amqp, { AmqpConnectionManager, ChannelWrapper } from "amqp-connection-manager";
import * as amqplib from "amqplib";
import type { WebSocketServer } from "ws";
import type { WebSocket } from "ws";
import {
  EXCHANGE_EVENTS,
  QUEUE_REPORTING_CONSOLIDATED,
  ROUTING_CONSOLIDATED,
  ROUTING_INCIDENCE,
} from "@ugel/contracts";
import { readRequiredUrl } from "@ugel/contracts";
import { getPool } from "./db";
import { CacheService } from "./cache.service";

/** Consumidor de eventos -> proyeccion CQRS-lite, cache granular (ADR-012) + fan-out WebSocket. */
@Injectable()
export class ProjectionService implements OnModuleInit, OnModuleDestroy {
  private static wss?: WebSocketServer;
  private connection?: AmqpConnectionManager;
  private channel?: ChannelWrapper;

  constructor(@Inject(CacheService) private readonly cacheService: CacheService) {}

  /** IE each socket may receive; null means every IE (UGEL roles). Unknown sockets receive nothing. */
  private static readonly clientScope = new WeakMap<object, string | null>();

  static setClientScope(client: WebSocket, institution: string | null): void {
    ProjectionService.clientScope.set(client, institution);
  }

  static attachWss(wss: WebSocketServer): void {
    ProjectionService.wss = wss;
  }

  async onModuleInit() {
    const url = readRequiredUrl("RABBITMQ_URL");
    this.connection = amqp.connect([url]);
    this.channel = this.connection.createChannel({
      json: false,
      setup: async (ch: amqplib.Channel) => {
        await ch.assertExchange(EXCHANGE_EVENTS, "topic", { durable: true });
        await ch.assertQueue(QUEUE_REPORTING_CONSOLIDATED, { durable: true });
        await ch.bindQueue(QUEUE_REPORTING_CONSOLIDATED, EXCHANGE_EVENTS, ROUTING_CONSOLIDATED);
        await ch.bindQueue(QUEUE_REPORTING_CONSOLIDATED, EXCHANGE_EVENTS, ROUTING_INCIDENCE);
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
      const routingKey = msg.fields.routingKey;
      const raw = JSON.parse(msg.content.toString());

      if (routingKey === ROUTING_INCIDENCE || "incidenceId" in raw || "docentePin" in raw) {
        const ev = raw as {
          ieId: string;
          date: string;
          docentePin: string;
          type: string;
          minutosTardanza?: number;
          rule?: string;
        };
        await getPool().query(
          `INSERT INTO proy_asistencia_docente (ie_id, fecha, docente_pin, estado, minutos_tardanza, regla, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, now())
           ON CONFLICT (ie_id, fecha, docente_pin) DO UPDATE
             SET estado = EXCLUDED.estado, minutos_tardanza = EXCLUDED.minutos_tardanza,
                 regla = EXCLUDED.regla, updated_at = now()`,
          [ev.ieId, ev.date, ev.docentePin, ev.type, ev.minutosTardanza ?? 0, ev.rule ?? null],
        );
        this.cacheService.invalidateGranular(ev.ieId, ev.date);
        ProjectionService.broadcast({ type: "incidence", payload: ev });
        this.channel!.ack(msg);
        return;
      }

      const ev = raw as {
        ieId: string;
        date: string;
        docentesPresentes: number;
        docentesFalta: number;
        totalDocentes: number;
      };
      const isSinDatos = ev.docentesPresentes === 0 && ev.docentesFalta === 0 && ev.totalDocentes > 0;
      await getPool().query(
        `INSERT INTO proy_consolidado (ie_id, fecha, presentes, faltas, total, sin_datos, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, now())
         ON CONFLICT (ie_id, fecha) DO UPDATE
           SET presentes = EXCLUDED.presentes, faltas = EXCLUDED.faltas,
               total = EXCLUDED.total, sin_datos = EXCLUDED.sin_datos, updated_at = now()`,
        [ev.ieId, ev.date, ev.docentesPresentes, ev.docentesFalta, ev.totalDocentes, isSinDatos],
      );
      this.cacheService.invalidateGranular(ev.ieId, ev.date);
      ProjectionService.broadcast({ type: "consolidated", payload: ev });
      this.channel!.ack(msg);
    } catch (err) {
      console.error("[reporting] fallo proyeccion:", err);
      this.channel!.nack(msg, false, false);
    }
  }

  static broadcast(payload: unknown): void {
    const data = JSON.stringify({ type: "consolidated", payload });
    const ieId = (payload as { payload?: { ieId?: unknown } } | undefined)?.payload?.ieId;
    for (const client of ProjectionService.wss?.clients ?? []) {
      const scope = ProjectionService.clientScope.get(client);
      if (scope === undefined || (scope !== null && scope !== ieId)) continue;
      if ((client as WebSocket).readyState === 1) {
        (client as WebSocket).send(data);
      }
    }
  }

  onModuleDestroy() {
    this.connection?.close();
  }
}
