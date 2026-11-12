import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { Controller, Get, Module } from "@nestjs/common";
import { EngineConsumer } from "./consumer.service";

@Controller()
class HealthController {
  @Get("health")
  health() {
    return { service: "attendance-engine", status: "ok" };
  }
}

@Module({
  controllers: [HealthController],
  providers: [EngineConsumer],
})
export class AppModule {}

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const port = Number(process.env.PORT ?? 3002);
  await app.listen(port, "0.0.0.0");
  console.log(`[attendance-engine] escuchando en :${port}`);
}
bootstrap();
