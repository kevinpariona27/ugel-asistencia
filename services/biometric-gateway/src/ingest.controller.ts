import { Body, Controller, ForbiddenException, Get, Headers, Inject, Post, UnauthorizedException } from "@nestjs/common";
import { PublisherService } from "./publisher.service";
import { IdempotencyService } from "./idempotency.service";
import { ConsentGateService } from "./consent-gate.service";
import { DeviceRegistryService } from "./device-registry.service";
import { quarantineRaw, getQuarantined, recordAccessAudit } from "./db";
import type { SimulateBatchDto, IngestSummary } from "./events";
import { authorize, type AttendanceEventV1 } from "@ugel/contracts";

@Controller("api/v1/ingest")
export class IngestController {
  constructor(
    @Inject(PublisherService) private readonly publisher: PublisherService,
    @Inject(IdempotencyService) private readonly idempotency: IdempotencyService,
    @Inject(ConsentGateService) private readonly consentGate: ConsentGateService,
    @Inject(DeviceRegistryService) private readonly deviceRegistry: DeviceRegistryService,
  ) {}

  /**
   * Entrada de marcaciones con idempotencia por clave compuesta y ventana de 72 h (I-2).
   */
  @Post("simulate")
  async simulate(@Body() batch: SimulateBatchDto): Promise<IngestSummary> {
    if (!batch || typeof batch !== "object" || !Array.isArray(batch.marks)) {
      const rawText = JSON.stringify(batch ?? {});
      const qId = await quarantineRaw(rawText, "malformed_batch_payload", batch?.deviceSerial);
      return {
        accepted: 0,
        duplicatesInWindow: 0,
        duplicatesOutsideWindow: 0,
        forReview: 0,
        quarantined: 1,
        rejected: 0,
        total: 1,
        note: `batch malformado enviado a cuarentena con id ${qId} (pérdida cero)`,
      };
    }

    // SR-3: the catalog decides which IE a device belongs to; the batch never does.
    const catalogIe = await this.deviceRegistry.resolve(batch.deviceSerial);
    const serial = typeof batch.deviceSerial === "string" ? batch.deviceSerial : undefined;
    const quarantineReason =
      catalogIe === undefined ? "unregistered_device"
      : batch.ieId !== undefined && batch.ieId !== null && batch.ieId !== catalogIe ? "device_ie_mismatch"
      : undefined;
    if (quarantineReason) {
      const qId = await quarantineRaw(JSON.stringify(batch), quarantineReason, serial);
      return {
        accepted: 0,
        duplicatesInWindow: 0,
        duplicatesOutsideWindow: 0,
        forReview: 0,
        quarantined: batch.marks.length,
        rejected: 0,
        total: batch.marks.length,
        note: `lote en cuarentena (${quarantineReason}) con id ${qId} (pérdida cero)`,
      };
    }
    const ieId: string = catalogIe!;

    const acceptedEvents: AttendanceEventV1[] = [];
    const forReviewEvents: AttendanceEventV1[] = [];
    let duplicatesInWindow = 0;
    let duplicatesOutsideWindow = 0;
    let quarantined = 0;

    for (const mark of batch.marks) {
      if (
        typeof mark !== "object" || mark === null || Array.isArray(mark) ||
        !mark.userPin ||
        !mark.type || !mark.deviceTimestamp || isNaN(new Date(mark.deviceTimestamp).getTime())
      ) {
        await quarantineRaw(
          JSON.stringify({ batchSerial: batch.deviceSerial, ieId, mark }),
          "invalid_mark_schema",
          batch.deviceSerial,
        );
        quarantined++;
        continue;
      }

      const consent = await this.consentGate.checkConsent(ieId, mark.userPin);

      const res = await this.idempotency.processMark({
        deviceSerial: batch.deviceSerial,
        ieId,
        userPin: mark.userPin,
        type: mark.type,
        deviceTimestamp: mark.deviceTimestamp,
        rawPayload: mark,
        consentGranted: consent.granted,
        consentReason: consent.reason,
      });

      if (res.action === "ACCEPT" && res.event) {
        acceptedEvents.push(res.event);
      } else if (res.action === "REVIEW" && res.event) {
        forReviewEvents.push(res.event);
      } else if (res.action === "DISCARD_DUPLICATE_IN_WINDOW") {
        duplicatesInWindow++;
      } else if (res.action === "DUPLICATE_OUTSIDE_WINDOW") {
        duplicatesOutsideWindow++;
      }
    }

    if (acceptedEvents.length > 0) {
      await this.publisher.publishAttendance(acceptedEvents);
    }
    if (forReviewEvents.length > 0) {
      await this.publisher.publishAttendance(forReviewEvents);
    }

    return {
      accepted: acceptedEvents.length,
      duplicatesInWindow,
      duplicatesOutsideWindow,
      forReview: forReviewEvents.length,
      quarantined,
      rejected: 0,
      total: batch.marks.length,
      note: "ingesta procesada con idempotencia y perdida cero (I-2)",
    };
  }

  /** Consulta los registros en cuarentena para inspección y auditoría (S3). */
  @Get("quarantine")
  async listQuarantined(@Headers("authorization") authorization?: string) {
    const decision = authorize(authorization, "OPERACION");
    if (decision.status !== 200) {
      const reason = decision.status === 401 ? "invalid_or_missing_token" : "role_or_ie_not_allowed";
      // SR-9: the decision is also persisted in auditoria_accesos (best effort, never changes the response).
      console.warn(JSON.stringify({
        event: "access_denied",
        service: "biometric-gateway",
        action: "GET",
        resource: "ingest/quarantine",
        user_id: decision.status === 403 ? decision.actor.id : null,
        rol: decision.status === 403 ? decision.actor.role : null,
        target_ie: decision.status === 403 ? decision.actor.institution : null,
        granted: false,
        reason,
        created_at: new Date().toISOString(),
      }));
      await recordAccessAudit({
        userId: decision.status === 403 ? decision.actor.id : null,
        rol: decision.status === 403 ? decision.actor.role : null,
        action: "GET",
        resource: "ingest/quarantine",
        targetIe: decision.status === 403 ? decision.actor.institution : null,
        granted: false,
        reason,
      });
      if (decision.status === 401) throw new UnauthorizedException();
      throw new ForbiddenException();
    }
    await recordAccessAudit({
      userId: decision.actor.id,
      rol: decision.actor.role,
      action: "GET",
      resource: "ingest/quarantine",
      targetIe: decision.actor.institution,
      granted: true,
      reason: null,
    });
    return await getQuarantined();
  }

  /**
   * Parser tolerante: recibe trama cruda; si el parser no puede interpretarla,
   * se guarda en cuarentena sin lanzar error 500 ni descartar datos (S3 / pérdida cero).
   */
  @Post("raw")
  async ingestRaw(@Body() body: unknown): Promise<IngestSummary> {
    const rawString = typeof body === "string" ? body : JSON.stringify(body ?? {});
    try {
      const parsed = (typeof body === "string" ? JSON.parse(body) : body) as SimulateBatchDto;
      if (parsed && Array.isArray(parsed.marks)) {
        return await this.simulate(parsed);
      }
    } catch {
      // noop
    }

    const id = await quarantineRaw(rawString, "unrecognized_or_invalid_raw_payload");
    return {
      accepted: 0,
      duplicatesInWindow: 0,
      duplicatesOutsideWindow: 0,
      forReview: 0,
      quarantined: 1,
      rejected: 0,
      total: 1,
      note: `trama no reconocida guardada en cuarentena con id ${id}`,
    };
  }

  /** FileImportAdapter — esquema SUPUESTO hasta archivo real */
  @Post("file")
  async importFile(): Promise<IngestSummary> {
    return {
      accepted: 0,
      duplicatesInWindow: 0,
      duplicatesOutsideWindow: 0,
      forReview: 0,
      quarantined: 0,
      rejected: 0,
      total: 0,
      note: "FileImportAdapter: esquema supuesto pendiente de archivo real",
    };
  }
}
