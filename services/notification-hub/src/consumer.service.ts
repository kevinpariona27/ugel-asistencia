import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import amqp, { AmqpConnectionManager, ChannelWrapper } from "amqp-connection-manager";
import * as amqplib from "amqplib";
import { EXCHANGE_EVENTS, QUEUE_NOTIF_EVENTS, ROUTING_ATTENDANCE, ROUTING_CONSOLIDATED } from "@ugel/contracts";

/** Skeleton I-1: consume y registra. Plantillas, canales email/push y BD propia: I-7 (Esc-07). */
@Injectable()
export class NotifConsumer implements OnModuleInit, OnModuleDestroy {
  private connection?: AmqpConnectionManager;
  private channel?: ChannelWrapper;

  async onModuleInit() {
    const url = process.env.RABBITMQ_URL ?? "amqp://ugel:ugel_dev_only@rabbitmq:5672";
    this.connection = amqp.connect([url]);
    this.channel = this.connection.createChannel({
      json: false,
      setup: async (ch: amqplib.Channel) => {
        await ch.assertExchange(EXCHANGE_EVENTS, "topic", { durable: true });
        await ch.assertQueue(QUEUE_NOTIF_EVENTS, { durable: true });
        await ch.bindQueue(QUEUE_NOTIF_EVENTS, EXCHANGE_EVENTS, ROUTING_ATTENDANCE);
        await ch.bindQueue(QUEUE_NOTIF_EVENTS, EXCHANGE_EVENTS, ROUTING_CONSOLIDATED);
      },
    });
    await this.channel.consume(QUEUE_NOTIF_EVENTS, (msg: amqplib.ConsumeMessage | null) => {
      if (!msg) return;
      try {
        const ev = JSON.parse(msg.content.toString());
        console.log("[notification-hub] evento recibido:", ev.eventId ?? ev.ieId, ev.type ?? "consolidated");
        this.channel!.ack(msg);
      } catch {
        this.channel!.nack(msg, false, false);
      }
    });
    console.log("[notification-hub] consumiendo", QUEUE_NOTIF_EVENTS);
  }

  onModuleDestroy() {
    this.connection?.close();
  }
}
