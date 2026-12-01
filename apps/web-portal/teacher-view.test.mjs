import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

async function render(name, props) {
  const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
  try {
    const module = await vite.ssrLoadModule("/src/OperationalPortal.jsx");
    return renderToStaticMarkup(React.createElement(module[name], props));
  } finally {
    await vite.close();
  }
}

const incidence = (overrides = {}) => ({
  id: 21, docentePin: "D-001", fecha: "2026-11-30", tipo: "FALTA_INJUSTIFICADA", minutosTardanza: 0,
  estado: "PENDIENTE", observacion: null, justificacion: null, ...overrides,
});

test("the teacher sees its own marks and incidences and can justify a pending one (specs/006 SR-3, SR-6)", async () => {
  const html = await render("TeacherOperationalView", {
    teacher: "D-001", institution: "IE-001", period: "2026-11", onJustify: () => {},
    history: {
      sinMarcaciones: false, pendientes: 1,
      marcaciones: [{ fecha: "2026-11-30", hora: "07:00", tipo: "IN", estado: "ACCEPTED" }],
      incidencias: [incidence(), incidence({ id: 22, fecha: "2026-11-27", estado: "JUSTIFICADA" })],
    },
  });
  assert.match(html, /Mi asistencia/);
  assert.match(html, /D-001/);
  assert.match(html, /<td>30\/11\/2026<\/td><td>07:00<\/td><td>Entrada<\/td>/);
  assert.equal((html.match(/>Justificar<\/button>/g) ?? []).length, 1);
  assert.match(html, /dentro de las 24 h/);
});

test("the teacher view separates no marks from no incidences and shows errors and permission states", async () => {
  const empty = await render("TeacherOperationalView", {
    teacher: "D-001", institution: "IE-001", period: "2026-11",
    history: { sinMarcaciones: true, pendientes: 0, marcaciones: [], incidencias: [] },
  });
  assert.match(empty, /Sin marcaciones registradas en el periodo/);
  assert.match(empty, /Sin incidencias en el periodo/);

  const loading = await render("TeacherOperationalView", { teacher: "D-001", institution: "IE-001", period: "2026-11", loading: true });
  assert.match(loading, /Cargando su asistencia/);
  const failed = await render("TeacherOperationalView", { teacher: "D-001", institution: "IE-001", period: "2026-11", error: "No se pudo consultar su asistencia." });
  assert.match(failed, /role="alert"[^>]*>No se pudo consultar su asistencia/);
  const denied = await render("TeacherOperationalView", { teacher: "D-001", institution: "IE-001", period: "2026-11", forbidden: true });
  assert.match(denied, /permiso/i);
});
