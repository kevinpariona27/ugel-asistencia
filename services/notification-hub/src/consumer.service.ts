import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import amqp, { AmqpConnectionManager, ChannelWrapper } from "amqp-connection-manager";
import * as amqplib from "amqplib";
import {
  EXCHANGE_EVENTS,
  QUEUE_NOTIF_EVENTS,
  ROUTING_ALERTS,
  ROUTING_ALERT_OPERATIONAL,
  ROUTING_ATTENDANCE,
  ROUTING_CONSOLIDATED,
  ROUTING_INCIDENCE,
  ROUTING_MASTER,
  type OperationalAlertV1,
} from "@ugel/contracts";
import { readRequiredUrl } from "@ugel/contracts";
import { NotificationService } from "./notification.service";

/** Consumidor de eventos multi-tópico y despachador de alertas operativas (ADR-008, Esc-07). */
@Injectable()
export class NotifConsumer implements OnModuleInit, OnModuleDestroy {
  private connection?: AmqpConnectionManager;
  private channel?: ChannelWrapper;

  constructor(
    @Inject(NotificationService) private readonly notifService: NotificationService,
  ) {}

  async onModuleInit() {
    const url = readRequiredUrl("RABBITMQ_URL");
    this.connection = amqp.connect([url]);
    this.channel = this.connection.createChannel({
      json: false,
      setup: async (ch: amqplib.Channel) => {
        await ch.assertExchange(EXCHANGE_EVENTS, "topic", { durable: true });
        await ch.assertQueue(QUEUE_NOTIF_EVENTS, { durable: true });
        await ch.bindQueue(QUEUE_NOTIF_EVENTS, EXCHANGE_EVENTS, ROUTING_ATTENDANCE);
        await ch.bindQueue(QUEUE_NOTIF_EVENTS, EXCHANGE_EVENTS, ROUTING_CONSOLIDATED);
        await ch.bindQueue(QUEUE_NOTIF_EVENTS, EXCHANGE_EVENTS, ROUTING_INCIDENCE);
        await ch.bindQueue(QUEUE_NOTIF_EVENTS, EXCHANGE_EVENTS, ROUTING_MASTER);
        await ch.bindQueue(QUEUE_NOTIF_EVENTS, EXCHANGE_EVENTS, ROUTING_ALERTS);
        await ch.bindQueue(QUEUE_NOTIF_EVENTS, EXCHANGE_EVENTS, ROUTING_ALERT_OPERATIONAL);
      },
    });

    await this.channel.consume(
      QUEUE_NOTIF_EVENTS,
      (msg: amqplib.ConsumeMessage | null) => {
        if (!msg) return;
        this.processMessage(msg);
      },
      { noAck: false },
    );
    console.log("[notification-hub] consumiendo", QUEUE_NOTIF_EVENTS);
  }

  processMessage(msg: amqplib.ConsumeMessage): void {
    try {
      const routingKey = msg.fields.routingKey;
      const raw = JSON.parse(msg.content.toString());

      if (routingKey.startsWith("alerts.") || raw.tipo === "ReplicaStale" || raw.tipo === "ServiceDown") {
        const alert = raw as OperationalAlertV1;
        this.notifService.addNotification({
          tipo: "ALERTA_OPERATIVA",
          severidad: alert.severidad ?? "CRITICAL",
          origen: alert.origen ?? "observability",
          mensaje: alert.mensaje ?? `Alerta operativa: ${alert.tipo}`,
          metadata: alert.metadata,
        });
      } else if (routingKey === ROUTING_INCIDENCE || "incidenceId" in raw) {
        const inc = raw as {
          type: string;
          ieId: string;
          docentePin: string;
          minutosTardanza?: number;
          rule?: string;
        };
        const esFalta = inc.type === "FALTA_INJUSTIFICADA";
        this.notifService.addNotification({
          tipo: "INCIDENCIA",
          severidad: esFalta ? "WARNING" : "INFO",
          origen: `attendance-engine:${inc.ieId}`,
          mensaje: `Incidencia registrada para ${inc.docentePin}: ${inc.type}${
            inc.minutosTardanza ? ` (${inc.minutosTardanza} min)` : ""
          }`,
          metadata: { ieId: inc.ieId, docentePin: inc.docentePin, rule: inc.rule },
        });
      } else if (routingKey === ROUTING_MASTER) {
        this.notifService.addNotification({
          tipo: "CATALOGO",
          severidad: "INFO",
          origen: "institution-directory",
          mensaje: `Catálogo institucional actualizado: ${raw.entity} (${raw.operation})`,
          metadata: { entity: raw.entity, ieId: raw.ieId, operation: raw.operation },
        });
      } else if (routingKey === ROUTING_CONSOLIDATED) {
        this.notifService.addNotification({
          tipo: "CONSOLIDADO",
          severidad: "INFO",
          origen: `attendance-engine:${raw.ieId}`,
          mensaje: `Consolidación de asistencia completada para ${raw.ieId} en fecha ${raw.date}: ${raw.docentesPresentes}/${raw.totalDocentes} presentes`,
          metadata: raw,
        });
      }

      this.channel!.ack(msg);
    } catch (err) {
      console.error("[notification-hub] error procesando mensaje:", err);
      this.channel!.nack(msg, false, false);
    }
  }

  async publishAlert(alert: OperationalAlertV1): Promise<void> {
    if (!this.channel) return;
    const buffer = Buffer.from(JSON.stringify(alert));
    await this.channel.publish(EXCHANGE_EVENTS, ROUTING_ALERT_OPERATIONAL, buffer, {
      persistent: true,
      contentType: "application/json",
    });
  }

  onModuleDestroy() {
    this.connection?.close();
  }
}
