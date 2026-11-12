import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { Controller, Get, Module } from "@nestjs/common";
import { NotifConsumer } from "./consumer.service";

@Controller()
class HealthController {
  @Get("health")
  health() {
    return { service: "notification-hub", status: "ok" };
  }
}

@Module({
  controllers: [HealthController],
  providers: [NotifConsumer],
})
export class AppModule {}

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const port = Number(process.env.PORT ?? 3005);
  await app.listen(port, "0.0.0.0");
  console.log(`[notification-hub] escuchando en :${port}`);
}
bootstrap();
