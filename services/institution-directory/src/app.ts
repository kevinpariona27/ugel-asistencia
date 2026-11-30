import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { readRequiredSecret } from "@ugel/contracts";
import { ensureSchema } from "./db";
import { AppModule } from "./app.module";

async function bootstrap() {
  // Fail fast: there are no default secrets.
  readRequiredSecret("JWT_SECRET");
  readRequiredSecret("CONSENT_SERVICE_TOKEN");
  readRequiredSecret("REPLICA_SERVICE_TOKEN");
  readRequiredSecret("DEVICE_SERVICE_TOKEN");

  await ensureSchema();
  const app = await NestFactory.create(AppModule);
  app.enableCors();
  const port = Number(process.env.PORT ?? 3003);
  await app.listen(port, process.env.HTTP_BIND_HOST ?? "0.0.0.0");
  console.log(`[institution-directory] escuchando en :${port}`);
}
bootstrap();
