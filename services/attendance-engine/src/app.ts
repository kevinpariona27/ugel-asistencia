import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { readRequiredSecret } from "@ugel/contracts";
import { Controller, Get, Module } from "@nestjs/common";
import { EngineConsumer } from "./consumer.service";
import { AttendanceController } from "./attendance.controller";
import { OutboxService } from "./outbox.service";
import { PermissionsService } from "./permissions.service";
import { DiscountEngine } from "./discount-engine";
import { ReplicaService } from "./replica.service";

@Controller()
class HealthController {
  @Get("health")
  health() {
    return { service: "attendance-engine", status: "ok" };
  }
}

@Module({
  controllers: [HealthController, AttendanceController],
  providers: [EngineConsumer, OutboxService, PermissionsService, DiscountEngine, ReplicaService],
})
export class AppModule {}

async function bootstrap() {
  // Fail fast: replica sync with institution-directory needs its dedicated token.
  readRequiredSecret("REPLICA_SERVICE_TOKEN");
  const app = await NestFactory.create(AppModule);
  app.enableCors();
  const port = Number(process.env.PORT ?? 3002);
  await app.listen(port, process.env.HTTP_BIND_HOST ?? "0.0.0.0");
  console.log(`[attendance-engine] escuchando en :${port}`);
}
bootstrap();
