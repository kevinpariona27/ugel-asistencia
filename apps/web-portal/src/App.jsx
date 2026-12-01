import { useEffect, useState } from "react";
import { OperationalPortal } from "./OperationalPortal.jsx";

const API_BASE = import.meta.env.VITE_API_BASE ?? "http://localhost:3004";
const localTime = new Intl.DateTimeFormat("es-PE", {
  dateStyle: "short", timeStyle: "short", timeZone: "America/Lima",
});

function displayTime(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? localTime.format(date) : "No disponible";
}

/** UGEL-wide monitoring: only UGEL staff and administrators hold DASHBOARD_UGEL (specs/002). */
const canMonitor = (user) => user?.rol === "ESPECIALISTA_UGEL" || user?.rol === "ADMINISTRADOR";

export default function App() {
  return (
    <main>
      <h1>UGEL Huamanga — Sistema de Asistencia</h1>
      <OperationalPortal secondary={(session) => (canMonitor(session.user) ? <LiveDashboard token={session.token} /> : null)} />
    </main>
  );
}

/** Polls the UGEL dashboard and listens to the live socket with the signed-in session's token. */
export function LiveDashboard({ token }) {
  const [ies, setIes] = useState([]);
  const [status, setStatus] = useState("loading");
  const [connected, setConnected] = useState(false);
  const [event, setEvent] = useState(null);

  useEffect(() => {
    const lifetime = new AbortController();
    let refreshTimer, retryTimer, socket;
    async function refresh() {
      try {
        const response = await fetch(`${API_BASE}/api/v1/dashboards/ugel`, {
          signal: lifetime.signal, headers: { Authorization: `Bearer ${token}` },
        });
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
      // Browsers cannot set headers on WebSocket; reporting accepts the token as a query parameter.
      url.searchParams.set("token", token);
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
  }, [token]);

  return <Dashboard {...{ ies, status, connected, event }} />;
}

export function Dashboard({ ies, status, connected, event }) {
  return (
    <section className="dashboard-secondary" aria-labelledby="monitoring-heading">
      <h2 id="monitoring-heading">Monitoreo consolidado de II.EE.</h2>
      <p className="live">Canal en vivo: <strong>{connected ? "Conectado" : "Sin conexión"}</strong>
        {event && <> · Último evento: {event.ieId} · {displayTime(event.time)}</>}
      </p>
      {status === "error" && <p role="status">{ies.length ? "No se pudo actualizar; se muestran los últimos datos disponibles." : "No se pudo cargar la asistencia."}</p>}
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Monitoreo consolidado (desplazable)">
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
      </div>
    </section>
  );
}
