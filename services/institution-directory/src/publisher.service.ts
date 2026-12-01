import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import amqp, { AmqpConnectionManager, ChannelWrapper } from "amqp-connection-manager";
import * as amqplib from "amqplib";
import {
  EXCHANGE_EVENTS,
  EXCHANGE_DLX,
  ROUTING_MASTER,
  type MasterDataChangedV1,
} from "@ugel/contracts";
import { readRequiredUrl } from "@ugel/contracts";
import { getPool } from "./db";

@Injectable()
export class MasterPublisherService implements OnModuleInit, OnModuleDestroy {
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

  async publishMasterDataChanged(event: MasterDataChangedV1): Promise<void> {
    const pool = getPool();

    // 1. Persistencia transaccional en outbox
    await pool.query(
      `INSERT INTO outbox (tipo, payload, estado, created_at)
       VALUES ($1, $2, 'PENDIENTE', now())`,
      ["MasterDataChanged", JSON.stringify(event)],
    );

    // 2. Publicación a RabbitMQ
    if (this.channel) {
      await this.channel.publish(
        EXCHANGE_EVENTS,
        ROUTING_MASTER,
        Buffer.from(JSON.stringify(event)),
        {
          contentType: "application/json",
          persistent: true,
          headers: { schemaVersion: String(event.schemaVersion) },
        },
      );

      await pool.query(
        `UPDATE outbox SET estado = 'PUBLICADO', published_at = now()
         WHERE payload->>'eventId' = $1`,
        [event.eventId],
      );
    }
  }

  onModuleDestroy() {
    this.connection?.close();
  }
}
