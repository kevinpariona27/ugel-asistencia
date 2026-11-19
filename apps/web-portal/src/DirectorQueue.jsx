import { useState } from "react";

const demoCases = [
  { id: "DEMO-01", institution: "IE-001", period: "2026-11", pending: true, reason: "Omisión de ingreso", evidence: true, next: "Revisar la justificación" },
  { id: "DEMO-02", institution: "IE-002", period: "2026-11", pending: true, reason: "Salida sin registro", evidence: false, next: "Solicitar sustento" },
  { id: "DEMO-03", institution: "IE-001", period: "2026-10", pending: true, reason: "Registro incompleto", evidence: false, next: "Verificar la marcación" },
  { id: "DEMO-04", institution: "IE-001", period: "2026-11", pending: false, reason: "Incidencia resuelta de prueba" },
];

export function DirectorQueue() {
  const [institution, setInstitution] = useState("IE-001");
  const [period, setPeriod] = useState("2026-11");
  const pending = demoCases.filter((item) => item.pending && item.institution === institution && item.period === period);

  return (
    <section className="director-queue" aria-labelledby="director-title">
      <h2 id="director-title">Bandeja del director</h2>
      <p><strong>Datos sintéticos</strong> · Solo lectura. Esta vista no remite reportes.</p>
      <div className="director-filters">
        <label>Institución
          <select value={institution} onChange={(event) => setInstitution(event.target.value)}>
            <option value="IE-001">IE-001</option><option value="IE-002">IE-002</option>
          </select>
        </label>
        <label>Periodo
          <select value={period} onChange={(event) => setPeriod(event.target.value)}>
            <option value="2026-11">Noviembre 2026</option><option value="2026-10">Octubre 2026</option>
          </select>
        </label>
      </div>
      <p role="status">{pending.length ? `${pending.length} pendiente(s)` : "No hay incidencias pendientes para esta selección."}</p>
      {pending.length > 0 && <ul>
        {pending.map((item) => <li key={item.id}>
          <strong>{item.reason}</strong> · {item.id}
          <div>{item.evidence ? "Evidencia disponible (simulada)" : "Sin evidencia registrada"}</div>
          <div>Siguiente acción: {item.next}</div>
        </li>)}
      </ul>}
    </section>
  );
}
