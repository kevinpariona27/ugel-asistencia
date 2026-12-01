import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("dashboard distinguishes missing data from a recorded zero without shifting the date", async () => {
  const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
  try {
    const { Dashboard } = await vite.ssrLoadModule("/src/App.jsx");
    const row = { ie_id: "IE-001", fecha: "2026-11-19T00:00:00Z", presentes: 4, faltas: 0, total: 4 };
    const render = (ies, status = "ready") => renderToStaticMarkup(React.createElement(Dashboard, { ies, status, connected: false }));
    assert.match(render([]), /No hay registros/);
    assert.match(render([{ ...row, sin_datos: true }]), /Sin datos/);
    assert.doesNotMatch(render([{ ...row, sin_datos: true }]), /<td>0<\/td>/);
    assert.match(render([{ ...row, sin_datos: false }]), /<td>0<\/td>/);
    assert.match(render([row]), /19\/11\/2026/);
    assert.match(render([row], "error"), /últimos datos disponibles/);
  } finally {
    await vite.close();
  }
});

test("the portal shows no simulated roles or demo cases, and the live dashboard needs a session (spec: no role selector)", async () => {
  const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
  try {
    const { default: App, Dashboard } = await vite.ssrLoadModule("/src/App.jsx");
    const page = renderToStaticMarkup(React.createElement(App));
    assert.match(page, /Iniciar sesión/);
    assert.doesNotMatch(page, /Rol simulado|Datos sintéticos · Solo lectura|simulación/);
    assert.doesNotMatch(page, /Monitoreo consolidado/);
    const dashboard = renderToStaticMarkup(React.createElement(Dashboard, { ies: [], status: "ready", connected: false }));
    assert.match(dashboard, /Monitoreo consolidado/);
    assert.doesNotMatch(dashboard, /Rol simulado|Datos sintéticos/);
  } finally {
    await vite.close();
  }
});
