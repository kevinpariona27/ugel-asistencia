import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { ensureSchema } from "./db";

async function bootstrap() {
  await ensureSchema();
  const app = await NestFactory.create(AppModule);
  app.enableCors();
  const port = Number(process.env.PORT ?? 3005);
  await app.listen(port, "0.0.0.0");
  console.log(`[notification-hub] escuchando en :${port}`);
}
bootstrap();
