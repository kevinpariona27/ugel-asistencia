import { describe, expect, it } from "vitest";
import { NotificationService } from "../src/notification.service";
import { NotifConsumer } from "../src/consumer.service";

describe("I-7 Notification Hub y Alertas Operativas (ADR-008, Esc-07)", () => {
  it("NOTIF-01: Registra notificaciones, calcula no leídos y permite acuse de recibo", () => {
    const service = new NotificationService();

    const n1 = service.addNotification({
      tipo: "INCIDENCIA",
      severidad: "WARNING",
      origen: "attendance-engine:IE-001",
      mensaje: "Falta injustificada docente D-001",
    });

    const n2 = service.addNotification({
      tipo: "ALERTA_OPERATIVA",
      severidad: "CRITICAL",
      origen: "attendance-engine",
      mensaje: "ReplicaStale: réplica desactualizada >24h",
    });

    expect(service.getUnreadCount()).toBe(2);

    const acked = service.ack(n1.id);
    expect(acked?.leido).toBe(true);
    expect(acked?.ackAt).toBeDefined();
    expect(service.getUnreadCount()).toBe(1);

    const criticalList = service.listNotifications({ severidad: "CRITICAL" });
    expect(criticalList).toHaveLength(1);
    expect(criticalList[0].id).toBe(n2.id);

    const unreadList = service.listNotifications({ soloNoLeidos: true });
    expect(unreadList).toHaveLength(1);
    expect(unreadList[0].id).toBe(n2.id);
  });

  it("NOTIF-02: Consumer clasifica eventos de RabbitMQ hacia notificaciones tipadas", () => {
    const service = new NotificationService();
    const consumer = new NotifConsumer(service);

    const mockMsgAlert = {
      fields: { routingKey: "alerts.operational" },
      content: Buffer.from(
        JSON.stringify({
          eventId: "al-1",
          schemaVersion: 1,
          tipo: "ServiceDown",
          severidad: "CRITICAL",
          origen: "platform-healthcheck",
          mensaje: "Contenedor de base de datos no responde",
          timestamp: new Date().toISOString(),
        }),
      ),
    };

    let acked = false;
    (mockMsgAlert as any).channel = {
      ack: () => {
        acked = true;
      },
    };
    (consumer as any).channel = {
      ack: () => {
        acked = true;
      },
      nack: () => {},
    };

    consumer.processMessage(mockMsgAlert as any);

    expect(acked).toBe(true);
    const alerts = service.listNotifications({ tipo: "ALERTA_OPERATIVA" });
    expect(alerts).toHaveLength(1);
    expect(alerts[0].severidad).toBe("CRITICAL");
    expect(alerts[0].mensaje).toContain("Contenedor de base de datos no responde");
  });
});
