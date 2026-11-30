import "reflect-metadata";
import { timingSafeEqual } from "node:crypto";
import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  Inject,
  Module,
  NotFoundException,
  Param,
  Post,
  Query,
  UnauthorizedException,
} from "@nestjs/common";
import { authorize, readRequiredSecret, SERVICE_TOKEN_HEADER, type OperationalAlertV1, type Resource } from "@ugel/contracts";
import { AuditService } from "./audit.service";
import { NotifConsumer } from "./consumer.service";
import { NotificationService } from "./notification.service";

function matchesServiceToken(provided: unknown): boolean {
  if (typeof provided !== "string" || !provided) return false;
  let expected: string;
  try {
    expected = readRequiredSecret("ALERTS_SERVICE_TOKEN");
  } catch {
    return false; // not configured: only the ADMINISTRADOR JWT path remains
  }
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Inbox rule: the inbox is not partitioned by IE, so reading and acknowledging it is limited to
 * UGEL-wide roles (DASHBOARD_UGEL: ESPECIALISTA_UGEL, ADMINISTRADOR); DOCENTE and IE-scoped
 * roles would otherwise see other institutions' alerts. Clearing it and raising alerts are
 * OPERACION (ADMINISTRADOR only; alerts also accept the service token).
 */
@Controller("api/v1/notifications")
class NotificationController {
  constructor(
    @Inject(NotificationService) private readonly notifService: NotificationService,
    @Inject(NotifConsumer) private readonly consumer: NotifConsumer,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** 401/403 per SR-1; every denial is audited (SR-9) and an audit failure never changes the outcome. */
  private enforce(authorization: string | undefined, resource: Resource, action: string, path: string): void {
    const decision = authorize(authorization, resource);
    if (decision.status === 200) return;
    const actor = decision.status === 403 ? decision.actor : null;
    this.audit.record({
      user_id: actor ? Number(actor.id) : null,
      user_email: null,
      rol: actor?.role ?? null,
      action,
      resource: path,
      target_ie: actor?.institution ?? null,
      granted: false,
      reason: decision.status === 401 ? "invalid_or_missing_token" : "role_or_ie_not_allowed",
    });
    if (decision.status === 401) throw new UnauthorizedException();
    throw new ForbiddenException();
  }

  @Get()
  list(
    @Headers("authorization") authorization: string | undefined,
    @Query("tipo") tipo?: string,
    @Query("severidad") severidad?: string,
    @Query("soloNoLeidos") soloNoLeidos?: string,
    @Query("limit") limit?: string,
  ) {
    this.enforce(authorization, "DASHBOARD_UGEL", "GET", "notifications");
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
  unreadCount(@Headers("authorization") authorization?: string) {
    this.enforce(authorization, "DASHBOARD_UGEL", "GET", "notifications/unread-count");
    return { unreadCount: this.notifService.getUnreadCount() };
  }

  @Post("ack/:id")
  ack(@Param("id") id: string, @Headers("authorization") authorization?: string) {
    this.enforce(authorization, "DASHBOARD_UGEL", "POST", "notifications/ack");
    const updated = this.notifService.ack(Number(id));
    if (!updated) {
      throw new NotFoundException(`Notification #${id} not found`);
    }
    return { ok: true, notification: updated };
  }

  @Post("alerts")
  async createAlert(
    @Headers("authorization") authorization: string | undefined,
    @Headers(SERVICE_TOKEN_HEADER) serviceToken: string | undefined,
    @Body()
    body: {
      tipo: string;
      severidad?: "INFO" | "WARNING" | "CRITICAL";
      origen?: string;
      mensaje: string;
      metadata?: Record<string, unknown>;
    },
  ) {
    if (!matchesServiceToken(serviceToken)) this.enforce(authorization, "OPERACION", "POST", "notifications/alerts");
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
  clear(@Headers("authorization") authorization?: string) {
    this.enforce(authorization, "OPERACION", "DELETE", "notifications/clear");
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
  providers: [NotificationService, NotifConsumer, AuditService],
})
export class AppModule {}

