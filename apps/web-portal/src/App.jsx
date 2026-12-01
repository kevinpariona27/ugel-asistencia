import { useEffect, useState } from "react";
import { OperationalPortal } from "./OperationalPortal.jsx";
import { DirectorQueue } from "./DirectorQueue.jsx";
import { WorkflowDemo } from "./WorkflowDemo.jsx";

const API_BASE = import.meta.env.VITE_API_BASE ?? "http://localhost:3004";
const localTime = new Intl.DateTimeFormat("es-PE", {
  dateStyle: "short", timeStyle: "short", timeZone: "America/Lima",
});

function displayTime(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? localTime.format(date) : "No disponible";
}

export default function App() {
  const [ies, setIes] = useState([]);
  const [status, setStatus] = useState("loading");
  const [connected, setConnected] = useState(false);
  const [event, setEvent] = useState(null);

  useEffect(() => {
    const lifetime = new AbortController();
    let refreshTimer, retryTimer, socket;
    async function refresh() {
      try {
        const response = await fetch(`${API_BASE}/api/v1/dashboards/ugel`, { signal: lifetime.signal });
        if (!response.ok) throw new Error("Dashboard request failed");
        const data = await response.json();
        if (!Array.isArray(data.ies)) throw new Error("Invalid dashboard payload");
        if (lifetime.signal.aborted) return;
        setIes(data.ies);
        setStatus("ready");
      } catch {
        if (!lifetime.signal.aborted) setStatus("error");
      } finally {
        if (!lifetime.signal.aborted) refreshTimer = setTimeout(refresh, 3000);
      }
    }
    function connect() {
      const url = new URL("/ws/attendance", new URL(API_BASE, window.location.href));
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      socket = new WebSocket(url);
      socket.onopen = () => setConnected(true);
      socket.onerror = () => setConnected(false);
      socket.onclose = () => {
        if (lifetime.signal.aborted) return;
        setConnected(false);
        retryTimer = setTimeout(connect, 2000);
      };
      socket.onmessage = ({ data }) => {
        try {
          const message = JSON.parse(data);
          if (message?.type === "consolidated" && typeof message.payload?.ieId === "string" && message.payload.ieId.trim()) {
            setEvent({ ieId: message.payload.ieId, time: Date.now() });
          }
        } catch {
          // Ignore malformed messages; HTTP polling remains independent.
        }
      };
    }
    refresh();
    connect();
    return () => {
      lifetime.abort();
      clearTimeout(refreshTimer);
      clearTimeout(retryTimer);
      socket?.close();
    };
  }, []);

  return <Dashboard {...{ ies, status, connected, event }} />;
}

export function Dashboard({ ies, status, connected, event }) {
  return (
    <main>
      <h1>UGEL Huamanga — Sistema de Asistencia</h1>
      <p className="live">Canal en vivo: <strong>{connected ? "Conectado" : "Sin conexión"}</strong>
        {event && <> · Último evento: {event.ieId} · {displayTime(event.time)}</>}
      </p>

      {/* Portal Operativo Real Persistente (T3 / S1-S4, S11) */}
      <OperationalPortal />

      <section className="dashboard-secondary">
        <h2>Monitoreo consolidado de II.EE.</h2>
        {status === "error" && <p role="status">{ies.length ? "No se pudo actualizar; se muestran los últimos datos disponibles." : "No se pudo cargar la asistencia."}</p>}
        <table>
          <thead><tr>
            <th>II.EE.</th><th>Fecha</th><th>Presentes</th><th>Faltas</th><th>Total</th><th>Actualización (Lima)</th>
          </tr></thead>
          <tbody>
            {ies.map((row) => {
              const date = /^(\d{4})-(\d{2})-(\d{2})/.exec(row.fecha);
              return (
                <tr key={`${row.ie_id}-${row.fecha}`}>
                  <td>{row.ie_id}</td><td>{date ? `${date[3]}/${date[2]}/${date[1]}` : "No disponible"}</td>
                  {row.sin_datos === false
                    ? <><td>{row.presentes}</td><td>{row.faltas}</td><td>{row.total}</td></>
                    : <td colSpan={3}>Sin datos</td>}
                  <td>{displayTime(row.updated_at)}</td>
                </tr>
              );
            })}
            {ies.length === 0 && status !== "error" && (
              <tr><td colSpan={6}>{status === "loading" ? "Cargando asistencia…" : "No hay registros de asistencia."}</td></tr>
            )}
          </tbody>
        </table>

        {/* Componentes de simulación previa */}
        <DirectorQueue />
        <WorkflowDemo />
      </section>
    </main>
  );
}
