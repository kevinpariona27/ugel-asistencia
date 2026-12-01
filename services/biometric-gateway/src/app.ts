import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { readRequiredSecret } from "@ugel/contracts";
import { Module, Controller, Get } from "@nestjs/common";
import { IngestController } from "./ingest.controller";
import { PublisherService } from "./publisher.service";
import { IdempotencyService, INGESTION_STORE } from "./idempotency.service";
import { ConsentGateService } from "./consent-gate.service";
import { DeviceRegistryService } from "./device-registry.service";
import { PgIngestionStore, ensureSchema } from "./db";

@Controller()
class HealthController {
  @Get("health")
  health() {
    return { service: "biometric-gateway", status: "ok" };
  }
}

@Module({
  controllers: [HealthController, IngestController],
  providers: [
    PublisherService,
    {
      provide: INGESTION_STORE,
      useClass: PgIngestionStore,
    },
    IdempotencyService,
    ConsentGateService,
    DeviceRegistryService,
  ],
})
export class AppModule {}

async function bootstrap() {
  // Fail fast: the consent gate needs its dedicated token to query institution-directory.
  readRequiredSecret("CONSENT_SERVICE_TOKEN");
  readRequiredSecret("DEVICE_SERVICE_TOKEN");
  await ensureSchema();
  const app = await NestFactory.create(AppModule);
  app.enableCors();
  const port = Number(process.env.PORT ?? 3001);
  await app.listen(port, process.env.HTTP_BIND_HOST ?? "0.0.0.0");
  console.log(`[biometric-gateway] escuchando en :${port}`);
}
bootstrap();
