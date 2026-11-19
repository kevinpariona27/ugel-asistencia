import { useState } from "react";
import { transition } from "./demoWorkflow.mjs";

const labels = { draft: "Borrador", submitted: "Remitido", resolved: "Incidencia resuelta" };
const actionLabels = { submit: "Remitió el reporte", resolve: "Resolvió la incidencia" };

export function WorkflowDemo() {
  const [actor, setActor] = useState("Director");
  const [result, setResult] = useState({ report: { status: "draft", history: [] }, rejected: false });
  function apply(action) {
    const at = new Date().toISOString();
    setResult(({ report }) => {
      const next = transition(report, action, actor, at);
      return { report: next, rejected: next === report };
    });
  }
  return (
    <section className="director-queue" aria-labelledby="workflow-title">
      <h2 id="workflow-title">Remisión y resolución · simulación</h2>
      <p>IE-001 · Noviembre 2026 · Caso DEMO-01. Sin firma oficial. Los cambios se pierden al recargar.</p>
      <label>Rol simulado{" "}
        <select value={actor} onChange={(event) => setActor(event.target.value)}>
          <option>Director</option><option>Personal</option>
        </select>
      </label>
      <p role="status">Estado: {labels[result.report.status]}{result.rejected && " · Acción no permitida para este rol o estado."}</p>
      <div className="director-filters">
        <button type="button" onClick={() => apply("submit")}>Remitir reporte</button>
        <button type="button" onClick={() => apply("resolve")}>Resolver incidencia</button>
      </div>
      {result.report.history.length > 0 && <ol aria-label="Historial simulado">
        {result.report.history.map(({ actor: recordedActor, at, action }) => (
          <li key={action}>{recordedActor} · {actionLabels[action]} · <time dateTime={at}>{new Date(at).toLocaleString("es-PE", { timeZone: "America/Lima" })} (Lima)</time></li>
        ))}
      </ol>}
    </section>
  );
}
