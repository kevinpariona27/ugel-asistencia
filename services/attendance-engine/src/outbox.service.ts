import { Injectable } from "@nestjs/common";
import type { ChannelWrapper } from "amqp-connection-manager";
import type { Pool, PoolClient } from "pg";
import { EXCHANGE_EVENTS, ROUTING_CONSOLIDATED, ROUTING_INCIDENCE } from "@ugel/contracts";
import { getPool } from "./db";

export interface OutboxRecord {
  id: number;
  tipo: string;
  payload: unknown;
  trace_id?: string;
}

@Injectable()
export class OutboxService {
  /**
   * Encola atómicamente un evento en el outbox dentro de la misma transacción (ADR-004).
   */
  async enqueue(
    runner: Pool | PoolClient,
    tipo: string,
    payload: unknown,
    traceId?: string,
  ): Promise<number> {
    const res = await runner.query(
      `INSERT INTO outbox (tipo, payload, estado, trace_id)
       VALUES ($1, $2, 'PENDIENTE', $3)
       RETURNING id`,
      [tipo, JSON.stringify(payload), traceId ?? null],
    );
    return Number(res.rows[0].id);
  }

  /**
   * Drena los eventos pendientes del outbox y los publica en RabbitMQ de forma desacoplada y garantizada.
   */
  async drainPending(channel: ChannelWrapper): Promise<number> {
    const pool = getPool();
    const client = await pool.connect();
    let publishedCount = 0;

    try {
      await client.query("BEGIN");
      const res = await client.query(
        `SELECT id, tipo, payload, trace_id
         FROM outbox
         WHERE estado = 'PENDIENTE'
         ORDER BY id ASC
         LIMIT 50
         FOR UPDATE SKIP LOCKED`,
      );

      for (const row of res.rows) {
        let routingKey = ROUTING_CONSOLIDATED;
        if (row.tipo === "IncidenceRecorded") {
          routingKey = ROUTING_INCIDENCE;
        }

        const buffer = Buffer.from(JSON.stringify(row.payload));
        await channel.publish(EXCHANGE_EVENTS, routingKey, buffer, {
          contentType: "application/json",
          persistent: true,
          headers: row.trace_id ? { traceparent: row.trace_id } : undefined,
        });

        await client.query(
          `UPDATE outbox SET estado = 'PUBLICADO', published_at = now() WHERE id = $1`,
          [row.id],
        );
        publishedCount++;
      }

      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      console.error("[outbox] error al drenar eventos pendientes:", err);
    } finally {
      client.release();
    }

    return publishedCount;
  }
}
