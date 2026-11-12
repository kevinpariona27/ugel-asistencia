import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { Controller, Get, Module } from "@nestjs/common";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import { ProjectionService } from "./projection.service";
import { getPool, ensureSchema } from "./db";

@Controller("api/v1/dashboards")
class DashboardController {
  @Get("ugel")
  async consolidated(): Promise<unknown> {
    const { rows } = await getPool().query(
      `SELECT ie_id, fecha, presentes, faltas, total, updated_at FROM proy_consolidado ORDER BY ie_id`,
    );
    return { generatedAt: new Date().toISOString(), ies: rows };
  }
}

@Controller()
class HealthController {
  @Get("health")
  health() {
    return { service: "reporting-and-analytics", status: "ok" };
  }
}

@Module({
  controllers: [DashboardController, HealthController],
  providers: [ProjectionService],
})
export class AppModule {}

async function bootstrap() {
  await ensureSchema();
  const app = await NestFactory.create(AppModule);
  app.enableCors();
  const port = Number(process.env.PORT ?? 3004);
  await app.listen(port, "0.0.0.0");
  console.log(`[reporting] escuchando en :${port}`);

  // WebSocket en vivo (ADR-012): /ws/attendance — autenticacion RBAC real: I-4
  const wss = new WebSocketServer({ noServer: true });
  ProjectionService.attachWss(wss);
  app.getHttpServer().on(
    "upgrade",
    (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const url = req.url ?? "";
      if (url.startsWith("/ws/attendance")) {
        wss.handleUpgrade(req, socket, head, (client) => wss.emit("connection", client, req));
      } else {
        socket.destroy();
      }
    },
  );
}
bootstrap();
