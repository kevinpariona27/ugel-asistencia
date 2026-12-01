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
  id: 11, docentePin: "D-001", fecha: "2026-11-19", tipo: "FALTA_INJUSTIFICADA", minutosTardanza: 0,
  estado: "PENDIENTE", observacion: null, justificacion: null, ...overrides,
});

test("director closing separates no attendance data from no incidences (specs/003 SR-5)", async () => {
  const noData = await render("DirectorOperationalView", {
    institution: "IE-002", period: "2026-11", closing: { sinDatos: true, diasConDatos: 0, pendientes: 0, incidencias: [] },
  });
  assert.match(noData, /Sin datos de asistencia en el periodo/);
  assert.doesNotMatch(noData, /Sin incidencias en el periodo/);

  const clean = await render("DirectorOperationalView", {
    institution: "IE-001", period: "2026-11", closing: { sinDatos: false, diasConDatos: 20, pendientes: 0, incidencias: [] },
  });
  assert.match(clean, /Sin incidencias en el periodo/);
  assert.match(clean, /20 días con datos/);
});

test("director sees pending incidences, the next action and can justify only what is still pending (SR-5, SR-6)", async () => {
  const html = await render("DirectorOperationalView", {
    institution: "IE-001", period: "2026-11", onJustify: () => {},
    closing: {
      sinDatos: false, diasConDatos: 20, pendientes: 2,
      incidencias: [
        incidence(),
        incidence({ id: 12, docentePin: "D-002", justificacion: { id: 7, estado: "PENDIENTE", motivo: "Cita médica", solicitadaAt: null } }),
        incidence({ id: 13, docentePin: "D-003", estado: "JUSTIFICADA" }),
      ],
    },
  });
  assert.match(html, /Siguiente acción/);
  assert.match(html, /2 incidencias pendientes/);
  assert.match(html, /D-001/);
  assert.match(html, /Justificación en revisión/);
  assert.match(html, /Justificada/);
  // One justify action: D-002 already has a pending justification and D-003 is justified.
  assert.equal((html.match(/>Justificar<\/button>/g) ?? []).length, 1);
});

test("Personal reviews a pending justification with a required reason and history (SR-2, SR-6)", async () => {
  const item = {
    id: 7, ieId: "IE-001", docentePin: "D-001", fecha: "2026-11-19", motivo: "Cita médica <b>urgente</b>", estado: "PENDIENTE",
    solicitadaAt: "2026-11-20T10:00:00Z", historial: [],
  };
  const inbox = await render("PersonalOperationalView", {
    period: "2026-11", submissions: [], pending: [item], selected: null, onSelect: () => {}, onDecide: () => {},
  });
  assert.match(inbox, /Justificaciones pendientes/);
  assert.match(inbox, /Cita médica &lt;b&gt;urgente&lt;\/b&gt;/);
  assert.match(inbox, />Revisar<\/button>/);

  // The detail replaces the inbox; the period stays selected in the header (S8).
  const html = await render("PersonalOperationalView", {
    period: "2026-11", submissions: [], pending: [item], selected: item, onSelect: () => {}, onDecide: () => {},
  });
  assert.match(html, /<option value="2026-11" selected="">/);
  assert.match(html, /Volver a la bandeja/);
  assert.match(html, /Cita médica &lt;b&gt;urgente&lt;\/b&gt;/);
  assert.match(html, /Aprobar/);
  assert.match(html, /Rechazar/);
  assert.match(html, /<textarea[^>]*required[^>]*minLength="3"|<textarea[^>]*minLength="3"[^>]*required/);
  assert.match(html, /Registrar decisión/);
  assert.match(html, /Sin decisiones registradas/);
  // The confirmation dialog is opened with showModal(), never pre-rendered open.
  assert.doesNotMatch(html, /<dialog[^>]* open/);
});

test("both roles show an explicit permission state instead of a generic error (SR-6)", async () => {
  for (const name of ["DirectorOperationalView", "PersonalOperationalView"]) {
    const html = await render(name, { period: "2026-11", institution: "IE-001", forbidden: true });
    assert.match(html, /No tiene permiso para ver esta información/);
  }
});

test("Personal inbox keeps the received submissions table inside its own scroll container (S9, 360 px)", async () => {
  const html = await render("PersonalOperationalView", {
    period: "2026-11", pending: [],
    submissions: [{ id: 1, institution: "IE-001", period: "2026-11", receipt: "REC-1", submitted_by: "3", submitted_at: "2026-11-30T12:00:00Z", version: "v" }],
  });
  assert.match(html, /<div class="table-scroll"[^>]*><table class="portal-table"/);
  assert.match(html, /No hay justificaciones pendientes/);
});
