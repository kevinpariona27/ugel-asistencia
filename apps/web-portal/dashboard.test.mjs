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

test("director demo shows pending work and makes its read-only scope explicit", async () => {
  const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
  try {
    const { DirectorQueue } = await vite.ssrLoadModule("/src/DirectorQueue.jsx");
    const html = renderToStaticMarkup(React.createElement(DirectorQueue));
    assert.match(html, /Datos sintéticos/);
    assert.match(html, /Omisión de ingreso/);
    assert.match(html, /Revisar la justificación/);
    assert.match(html, /Evidencia disponible/);
    assert.doesNotMatch(html, /Incidencia resuelta de prueba/);
  } finally {
    await vite.close();
  }
});

test("synthetic workflow rejects the wrong actor and repeat submissions", async () => {
  const { transition } = await import("./src/demoWorkflow.mjs");
  const initial = { status: "draft", history: [] };
  const at = "2026-11-19T15:00:00Z";
  assert.equal(transition(initial, "submit", "Personal", at), initial);
  assert.equal(transition(initial, "resolve", "Personal", at), initial);
  const submitted = transition(initial, "submit", "Director", at);
  assert.equal(submitted.status, "submitted");
  assert.deepEqual(submitted.history, [{ actor: "Director", at, action: "submit" }]);
  assert.equal(transition(submitted, "submit", "Director", at), submitted);
  assert.equal(transition(submitted, "resolve", "Director", at), submitted);
  const resolved = transition(submitted, "resolve", "Personal", at);
  assert.equal(resolved.status, "resolved");
  assert.deepEqual(resolved.history.at(-1), { actor: "Personal", at, action: "resolve" });
});
