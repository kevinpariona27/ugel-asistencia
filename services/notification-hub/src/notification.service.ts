import { Injectable } from "@nestjs/common";

export interface NotificationRecord {
  id: number;
  tipo: "INCIDENCIA" | "ALERTA_OPERATIVA" | "CONSOLIDADO" | "CATALOGO" | string;
  severidad: "INFO" | "WARNING" | "CRITICAL";
  origen: string;
  mensaje: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
  leido: boolean;
  ackAt?: string;
}

@Injectable()
export class NotificationService {
  private notifications: NotificationRecord[] = [];
  private nextId = 1;

  addNotification(data: {
    tipo: string;
    severidad?: "INFO" | "WARNING" | "CRITICAL";
    origen: string;
    mensaje: string;
    metadata?: Record<string, unknown>;
  }): NotificationRecord {
    const record: NotificationRecord = {
      id: this.nextId++,
      tipo: data.tipo,
      severidad: data.severidad ?? "INFO",
      origen: data.origen,
      mensaje: data.mensaje,
      metadata: data.metadata,
      createdAt: new Date().toISOString(),
      leido: false,
    };

    this.notifications.unshift(record);
    if (this.notifications.length > 500) {
      this.notifications.pop();
    }

    // Despacho a canal consola con severidad (ADR-008)
    const prefix = `[notification-hub][${record.severidad}]`;
    if (record.severidad === "CRITICAL") {
      console.error(`${prefix} ${record.mensaje} (origen: ${record.origen})`);
    } else if (record.severidad === "WARNING") {
      console.warn(`${prefix} ${record.mensaje} (origen: ${record.origen})`);
    } else {
      console.log(`${prefix} ${record.mensaje} (origen: ${record.origen})`);
    }

    return record;
  }

  listNotifications(filter?: {
    tipo?: string;
    severidad?: string;
    soloNoLeidos?: boolean;
    limit?: number;
  }): NotificationRecord[] {
    let result = this.notifications;

    if (filter?.tipo) {
      result = result.filter((n) => n.tipo === filter.tipo);
    }
    if (filter?.severidad) {
      result = result.filter((n) => n.severidad === filter.severidad);
    }
    if (filter?.soloNoLeidos) {
      result = result.filter((n) => !n.leido);
    }

    return result.slice(0, filter?.limit ?? 50);
  }

  getUnreadCount(): number {
    return this.notifications.filter((n) => !n.leido).length;
  }

  ack(id: number): NotificationRecord | null {
    const notif = this.notifications.find((n) => n.id === id);
    if (!notif) return null;
    notif.leido = true;
    notif.ackAt = new Date().toISOString();
    return notif;
  }

  clear(): void {
    this.notifications = [];
  }
}
