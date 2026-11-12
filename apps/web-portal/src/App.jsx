import { useEffect, useState } from "react";

const API_BASE = import.meta.env.VITE_API_BASE ?? "http://localhost:3004";

export default function App() {
  const [ies, setIes] = useState([]);
  const [live, setLive] = useState("...");

  async function refresh() {
    try {
      const res = await fetch(`${API_BASE}/api/v1/dashboards/ugel`);
      const data = await res.json();
      setIes(data.ies ?? []);
    } catch {
      setLive("(reporting sin conexión)");
    }
  }

  useEffect(() => {
    refresh();
    const poll = setInterval(refresh, 3000);
    // WebSocket en vivo (ADR-012) — reconexión simple
    let ws;
    function connect() {
      try {
        ws = new WebSocket(`ws://localhost:3004/ws/attendance`);
        ws.onmessage = (e) => {
          const msg = JSON.parse(e.data);
          if (msg.type === "consolidated") setLive(`▲ ${new Date().toLocaleTimeString()} — ${msg.payload.ieId}`);
        };
        ws.onclose = () => setTimeout(connect, 2000);
      } catch {
        /* retry */
      }
    }
    connect();
    return () => {
      clearInterval(poll);
      ws?.close();
    };
  }, []);

  return (
    <main>
      <h1>UGEL Huamanga — Asistencia Docente</h1>
      <p className="live">
        Estado en vivo: <strong>{live}</strong>
      </p>
      <table>
        <thead>
          <tr>
            <th>II.EE.</th>
            <th>Fecha</th>
            <th>Presentes</th>
            <th>Faltas</th>
            <th>Total</th>
          </tr>
        </thead>
        <tbody>
          {ies.map((r) => (
            <tr key={`${r.ie_id}-${r.fecha}`}>
              <td>{r.ie_id}</td>
              <td>{r.fecha}</td>
              <td>{r.presentes}</td>
              <td>{r.faltas}</td>
              <td>{r.total}</td>
            </tr>
          ))}
          {ies.length === 0 && (
            <tr>
              <td colSpan={5}>Sin datos aún — esperando marcaciones del simulador…</td>
            </tr>
          )}
        </tbody>
      </table>
    </main>
  );
}
