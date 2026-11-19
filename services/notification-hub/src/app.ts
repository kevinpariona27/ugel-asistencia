import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Module,
  NotFoundException,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import { NotifConsumer } from "./consumer.service";
import { NotificationService } from "./notification.service";
import type { OperationalAlertV1 } from "@ugel/contracts";

@Controller("api/v1/notifications")
class NotificationController {
  constructor(
    @Inject(NotificationService) private readonly notifService: NotificationService,
    @Inject(NotifConsumer) private readonly consumer: NotifConsumer,
  ) {}

  @Get()
  list(
    @Query("tipo") tipo?: string,
    @Query("severidad") severidad?: string,
    @Query("soloNoLeidos") soloNoLeidos?: string,
    @Query("limit") limit?: string,
  ) {
    const notifications = this.notifService.listNotifications({
      tipo,
      severidad,
      soloNoLeidos: soloNoLeidos === "true",
      limit: limit ? Number(limit) : undefined,
    });
    return {
      count: notifications.length,
      unreadCount: this.notifService.getUnreadCount(),
      notifications,
    };
  }

  @Get("unread-count")
  unreadCount() {
    return { unreadCount: this.notifService.getUnreadCount() };
  }

  @Post("ack/:id")
  ack(@Param("id") id: string) {
    const updated = this.notifService.ack(Number(id));
    if (!updated) {
      throw new NotFoundException(`Notification #${id} not found`);
    }
    return { ok: true, notification: updated };
  }

  @Post("alerts")
  async createAlert(
    @Body()
    body: {
      tipo: string;
      severidad?: "INFO" | "WARNING" | "CRITICAL";
      origen?: string;
      mensaje: string;
      metadata?: Record<string, unknown>;
    },
  ) {
    const alert: OperationalAlertV1 = {
      eventId: `alert-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      schemaVersion: 1,
      tipo: body.tipo,
      severidad: body.severidad ?? "CRITICAL",
      origen: body.origen ?? "api-trigger",
      mensaje: body.mensaje,
      metadata: body.metadata,
      timestamp: new Date().toISOString(),
    };

    const record = this.notifService.addNotification({
      tipo: "ALERTA_OPERATIVA",
      severidad: alert.severidad,
      origen: alert.origen,
      mensaje: alert.mensaje,
      metadata: alert.metadata,
    });

    await this.consumer.publishAlert(alert);

    return { ok: true, alertId: record.id, alert };
  }

  @Delete("clear")
  clear() {
    this.notifService.clear();
    return { ok: true, message: "Notifications cleared" };
  }
}

@Controller()
class HealthController {
  @Get("health")
  health() {
    return { service: "notification-hub", status: "ok" };
  }
}

@Module({
  controllers: [NotificationController, HealthController],
  providers: [NotificationService, NotifConsumer],
})
export class AppModule {}

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableCors();
  const port = Number(process.env.PORT ?? 3005);
  await app.listen(port, "0.0.0.0");
  console.log(`[notification-hub] escuchando en :${port}`);
}
bootstrap();
