import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import amqp, { AmqpConnectionManager, ChannelWrapper } from "amqp-connection-manager";
import * as amqplib from "amqplib";
import {
  EXCHANGE_DLX,
  EXCHANGE_EVENTS,
  ROUTING_ATTENDANCE,
  type AttendanceEventV1,
} from "@ugel/contracts";
import { readRequiredUrl } from "@ugel/contracts";

/**
 * Publicador a RabbitMQ (ADR-004): exchange topic 'ugel.events' + DLX 'ugel.dlx'.
 * En I-1 publica; en I-2 se anade confirmacion de canal (publisher confirms) y reintentos completos.
 */
@Injectable()
export class PublisherService implements OnModuleInit, OnModuleDestroy {
  private connection?: AmqpConnectionManager;
  private channel?: ChannelWrapper;

  onModuleInit() {
    const url = readRequiredUrl("RABBITMQ_URL");
    this.connection = amqp.connect([url]);
    this.channel = this.connection.createChannel({
      json: false,
      setup: async (ch: amqplib.Channel) => {
        await ch.assertExchange(EXCHANGE_EVENTS, "topic", { durable: true });
        await ch.assertExchange(EXCHANGE_DLX, "topic", { durable: true });
      },
    });
  }

  async publishAttendance(events: AttendanceEventV1[]): Promise<void> {
    if (!this.channel) throw new Error("publisher no inicializado");
    await Promise.all(
      events.map((ev) =>
        this.channel!.publish(
          EXCHANGE_EVENTS,
          ROUTING_ATTENDANCE,
          Buffer.from(JSON.stringify(ev)),
          {
            contentType: "application/json",
            persistent: true,
            headers: {
              schemaVersion: String(ev.schemaVersion),
              ...(ev.traceparent ? { traceparent: ev.traceparent } : {}),
            },
          },
        ),
      ),
    );
  }

  onModuleDestroy() {
    this.connection?.close();
  }
}
