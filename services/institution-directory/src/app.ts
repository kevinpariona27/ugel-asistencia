import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { Controller, Get, Module, Param } from "@nestjs/common";
import { getPool, ensureSchema, type Ie, type Docente } from "./db";

@Controller("api/v1")
class CatalogController {
  @Get("ie")
  async listIe(): Promise<Ie[]> {
    const { rows } = await getPool().query(
      `SELECT codigo, nombre, nivel FROM ii_ee ORDER BY codigo`,
    );
    return rows;
  }

  @Get("ie/:ieCodigo/docentes")
  async listDocentes(@Param("ieCodigo") ieCodigo: string): Promise<Docente[]> {
    const { rows } = await getPool().query(
      `SELECT codigo, nombre, ie_codigo FROM docentes WHERE ie_codigo = $1 ORDER BY codigo`,
      [ieCodigo],
    );
    return rows;
  }
}

@Controller()
class HealthController {
  @Get("health")
  health() {
    return { service: "institution-directory", status: "ok" };
  }
}

@Module({
  controllers: [CatalogController, HealthController],
})
export class AppModule {}

async function bootstrap() {
  await ensureSchema();
  const app = await NestFactory.create(AppModule);
  app.enableCors();
  const port = Number(process.env.PORT ?? 3003);
  await app.listen(port, "0.0.0.0");
  console.log(`[institution-directory] escuchando en :${port}`);
}
bootstrap();
