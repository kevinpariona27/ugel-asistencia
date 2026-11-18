import { Body, Controller, Inject, Post } from "@nestjs/common";
import { PublisherService } from "./publisher.service";
import { buildEvents, type SimulateBatchDto, type IngestSummary } from "./events";
import { persistRaw } from "./db";

@Controller("api/v1/ingest")
export class IngestController {
  constructor(@Inject(PublisherService) private readonly publisher: PublisherService) {}

  /**
   * Entrada del simulador (mismo contrato que usara AdmsPushAdapter).
   * Skeleton I-1: publica AttendanceEvent por cada marcacion del lote.
   * Idempotencia por clave compuesta + parser tolerante + cuarentena: I-2 (ADR-004).
   */
  @Post("simulate")
  async simulate(@Body() batch: SimulateBatchDto): Promise<IngestSummary> {
    const events = buildEvents(batch);
    for (const ev of events) {
      await persistRaw(ev, ev);
    }
    await this.publisher.publishAttendance(events);
    return { accepted: events.length, rejected: 0, note: "skeleton I-1" };
  }

  /** FileImportAdapter — esquema SUPOUESTO hasta archivo real (criterio Fase 4, edge-biometrico.md) */
  @Post("file")
  async importFile(@Body() body: { ieId: string; rows: unknown[] }): Promise<IngestSummary> {
    return {
      accepted: 0,
      rejected: 0,
      note: "FileImportAdapter: esquema supuesto pendiente de archivo real (no implementado en skeleton)",
    };
  }
}
