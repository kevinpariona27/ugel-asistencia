import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import amqp, { AmqpConnectionManager, ChannelWrapper } from "amqp-connection-manager";
import * as amqplib from "amqplib";
import {
  EXCHANGE_EVENTS,
  QUEUE_ENGINE_MASTER,
  ROUTING_MASTER,
  type MasterDataChangedV1,
} from "@ugel/contracts";
import { getPool } from "./db";

export interface ReplicaStatus {
  isStale: boolean;
  isInitialized: boolean;
  lastSyncedAt: string | null;
  alert: "ReplicaStale" | "ReplicaEmpty" | null;
  reason?: string;
}

@Injectable()
export class ReplicaService implements OnModuleInit, OnModuleDestroy {
  private connection?: AmqpConnectionManager;
  private channel?: ChannelWrapper;

  async onModuleInit() {
    await this.ensureReplicaSchema();

    // Sincronización inicial con directory
    try {
      await this.syncFromDirectory();
    } catch (err) {
      console.warn("[attendance-engine] sincronización inicial de réplica diferida:", (err as any)?.message);
    }

    // Suscripción al bus de eventos de datos maestros (AsyncAPI / ADR-004)
    const url = process.env.RABBITMQ_URL ?? "amqp://ugel:ugel_dev_only@rabbitmq:5672";
    this.connection = amqp.connect([url]);
    this.channel = this.connection.createChannel({
      json: false,
      setup: async (ch: amqplib.Channel) => {
        await ch.assertExchange(EXCHANGE_EVENTS, "topic", { durable: true });
        await ch.assertQueue(QUEUE_ENGINE_MASTER, { durable: true });
        await ch.bindQueue(QUEUE_ENGINE_MASTER, EXCHANGE_EVENTS, ROUTING_MASTER);
      },
    });

    await this.channel.consume(
      QUEUE_ENGINE_MASTER,
      (msg: amqplib.ConsumeMessage | null) => {
        if (!msg) return;
        void this.handleMasterEvent(msg);
      },
      { noAck: false },
    );
    console.log("[attendance-engine] consumiendo réplica en", QUEUE_ENGINE_MASTER);
  }

  async ensureReplicaSchema(): Promise<void> {
    const pool = getPool();
    await pool.query(`
      CREATE TABLE IF NOT EXISTS _replica_ii_ee (
        codigo text PRIMARY KEY,
        nombre text NOT NULL,
        nivel text NOT NULL,
        modalidad text NOT NULL DEFAULT 'EBR',
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS _replica_docentes (
        codigo text PRIMARY KEY,
        nombre text NOT NULL,
        ie_codigo text NOT NULL,
        dni text,
        apellidos text,
        estado text NOT NULL DEFAULT 'ACTIVO',
        consentimiento text,
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS _replica_metadata (
        entity text PRIMARY KEY,
        last_synced_at timestamptz NOT NULL,
        version text NOT NULL,
        is_stale boolean NOT NULL DEFAULT false
      );
    `);
  }

  private async handleMasterEvent(msg: amqplib.ConsumeMessage): Promise<void> {
    try {
      const ev = JSON.parse(msg.content.toString()) as MasterDataChangedV1;
      console.log(`[attendance-engine] recibido evento MasterDataChanged: entidad=${ev.entity}, op=${ev.operation}`);
      await this.syncFromDirectory();
      this.channel!.ack(msg);
    } catch (err) {
      console.error("[attendance-engine] error procesando réplica master data:", err);
      this.channel!.nack(msg, false, false);
    }
  }

  /**
   * Consulta al servicio institution-directory para refrescar las tablas réplica (_replica_*).
   */
  async syncFromDirectory(): Promise<void> {
    const directoryUrl = process.env.DIRECTORY_URL ?? "http://institution-directory:3003";
    const token = process.env.REPLICA_SERVICE_TOKEN;
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
      throw new Error("REPLICA_SERVICE_TOKEN must be configured for directory synchronization");
    }
    const res = await fetch(`${directoryUrl}/api/v1/internal/replica/export`, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`Directory respondió status ${res.status}`);
    }

    const data = (await res.json()) as {
      version: string;
      timestamp: string;
      ies: Array<{ codigo: string; nombre: string; nivel: string; modalidad: string }>;
      docentes: Array<{
        codigo: string;
        nombre: string;
        ie_codigo: string;
        dni?: string;
        apellidos?: string;
        estado?: string;
        consentimiento?: string;
      }>;
    };

    const client = await getPool().connect();
    try {
      await client.query("BEGIN");

      // Actualiza _replica_ii_ee
      for (const ie of data.ies) {
        await client.query(
          `INSERT INTO _replica_ii_ee (codigo, nombre, nivel, modalidad, updated_at)
           VALUES ($1, $2, $3, $4, now())
           ON CONFLICT (codigo) DO UPDATE
             SET nombre = EXCLUDED.nombre, nivel = EXCLUDED.nivel, updated_at = now()`,
          [ie.codigo, ie.nombre, ie.nivel, ie.modalidad ?? "EBR"],
        );
      }

      // Actualiza _replica_docentes
      for (const d of data.docentes) {
        await client.query(
          `INSERT INTO _replica_docentes (codigo, nombre, ie_codigo, dni, apellidos, estado, consentimiento, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, now())
           ON CONFLICT (codigo) DO UPDATE
             SET nombre = EXCLUDED.nombre, ie_codigo = EXCLUDED.ie_codigo,
                 dni = EXCLUDED.dni, apellidos = EXCLUDED.apellidos,
                 estado = EXCLUDED.estado, consentimiento = EXCLUDED.consentimiento,
                 updated_at = now()`,
          [d.codigo, d.nombre, d.ie_codigo, d.dni ?? null, d.apellidos ?? null, d.estado ?? "ACTIVO", d.consentimiento ?? null],
        );
      }

      // Actualiza metadatos de sincronización
      await client.query(
        `INSERT INTO _replica_metadata (entity, last_synced_at, version, is_stale)
         VALUES ('MASTER', now(), $1, false)
         ON CONFLICT (entity) DO UPDATE
           SET last_synced_at = now(), version = EXCLUDED.version, is_stale = false`,
        [data.version],
      );

      await client.query("COMMIT");
      console.log(`[attendance-engine] réplica actualizada con éxito: ${data.ies.length} II.EE., ${data.docentes.length} docentes`);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Comprueba el estado de salud y frescura de la réplica local contra el umbral de 24 h (I-4 / Esc-04).
   */
  async checkStaleness(thresholdHours = 24): Promise<ReplicaStatus> {
    const pool = getPool();
    const metaRes = await pool.query(
      `SELECT last_synced_at, version, is_stale FROM _replica_metadata WHERE entity = 'MASTER'`,
    );

    if (metaRes.rows.length === 0) {
      return {
        isStale: true,
        isInitialized: false,
        lastSyncedAt: null,
        alert: "ReplicaEmpty",
        reason: "replica_not_initialized",
      };
    }

    const { last_synced_at } = metaRes.rows[0];
    const lastSyncDate = new Date(last_synced_at);
    const now = new Date();
    const elapsedHours = (now.getTime() - lastSyncDate.getTime()) / (3600 * 1000);

    if (elapsedHours > thresholdHours) {
      await pool.query(
        `UPDATE _replica_metadata SET is_stale = true WHERE entity = 'MASTER'`,
      );
      console.warn(
        `[attendance-engine] ALERTA: ReplicaStale detectada (${elapsedHours.toFixed(1)}h > ${thresholdHours}h)`,
      );
      return {
        isStale: true,
        isInitialized: true,
        lastSyncedAt: lastSyncDate.toISOString(),
        alert: "ReplicaStale",
        reason: `stale_threshold_exceeded_${thresholdHours}h`,
      };
    }

    return {
      isStale: false,
      isInitialized: true,
      lastSyncedAt: lastSyncDate.toISOString(),
      alert: null,
    };
  }

  /**
   * Endpoint de soporte para pruebas automatizadas: simula desfase >24 h para probar la alerta ReplicaStale.
   */
  async setArtificialStaleOffset(hours = 25): Promise<void> {
    const pool = getPool();
    await pool.query(
      `UPDATE _replica_metadata
       SET last_synced_at = now() - ($1 || ' hours')::interval, is_stale = true
       WHERE entity = 'MASTER'`,
      [hours],
    );
  }

  onModuleDestroy() {
    this.connection?.close();
  }
}
