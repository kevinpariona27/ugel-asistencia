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

const v1 = "a".repeat(64);
const v2 = "b".repeat(64);
const closing = { sinDatos: false, diasConDatos: 20, pendientes: 0, incidencias: [] };
const observed = {
  institution: "IE-001", period: "2026-11", version: v1, receipt: "REC-IE-001-2026-11-AAAAAAAAAAAA",
  submitted_by: "11", submitted_at: "2026-11-30T15:00:00Z", estado: "OBSERVADO", numero_version: 1,
  observacion: "Falta justificar <b>D-002</b>",
};
const versions = [{ numero_version: 1, version: v1, receipt: observed.receipt, submitted_by: "11", submitted_at: observed.submitted_at }];

test("director sees the observation, its reason and can remit a new version (specs/004 SR-7)", async () => {
  const html = await render("DirectorOperationalView", {
    institution: "IE-001", period: "2026-11", closing, submission: observed, versions,
    reportVersion: v2, reportGeneratedAt: "2026-12-01T10:00:00Z", onSubmit: () => {}, onPreview: () => {}, onGenerate: () => {},
  });
  assert.match(html, /Observado/);
  assert.match(html, /Falta justificar &lt;b&gt;D-002&lt;\/b&gt;/); // escaped, never raw HTML
  assert.match(html, /Siguiente acción:<\/strong> Personal observó el cierre/);
  assert.match(html, /Remitir nueva versión/);
  assert.match(html, /Generar Formato 01 actualizado/);
  assert.match(html, /Versión 1/);
  assert.match(html, /REC-IE-001-2026-11-AAAAAAAAAAAA/);
});

test("director cannot remit the observed version again (SR-4)", async () => {
  const html = await render("DirectorOperationalView", {
    institution: "IE-001", period: "2026-11", closing, submission: observed, versions,
    reportVersion: v1, preview: { version: v1, content: "csv" }, onSubmit: () => {}, onPreview: () => {},
  });
  assert.match(html, /es la misma que se observó/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>Remitir nueva versión<\/button>/);
});

test("director sees every remitted version after a resubmission (SR-6)", async () => {
  const html = await render("DirectorOperationalView", {
    institution: "IE-001", period: "2026-11", closing,
    submission: { ...observed, estado: "REMITIDO", observacion: null, version: v2, numero_version: 2, receipt: "REC-IE-001-2026-11-BBBBBBBBBBBB" },
    versions: [...versions, { numero_version: 2, version: v2, receipt: "REC-IE-001-2026-11-BBBBBBBBBBBB", submitted_by: "11", submitted_at: "2026-12-01T11:00:00Z" }],
    history: [
      { id: 1, action: "SUBMITTED", actor_id: "11", actor_role: "DIRECTOR_IE", numero_version: 1, motivo: null, recorded_at: "2026-11-30T15:00:00Z" },
      { id: 2, action: "OBSERVED", actor_id: "21", actor_role: "ESPECIALISTA_UGEL", numero_version: 1, motivo: "Falta justificar", recorded_at: "2026-11-30T16:00:00Z" },
    ],
  });
  assert.match(html, /Remitido/);
  assert.match(html, /Versión 1/);
  assert.match(html, /Versión 2/);
  assert.match(html, /REC-IE-001-2026-11-BBBBBBBBBBBB/);
  assert.match(html, /Observado<\/strong> por 21/);
  assert.match(html, /Falta justificar/);
  assert.doesNotMatch(html, /Remitir nueva versión/);
});

test("Personal tracks every IE by state and can observe only submitted closes (SR-2, SR-7)", async () => {
  const html = await render("PersonalOperationalView", {
    period: "2026-11", onObserve: () => {},
    tracking: [
      { institution: "IE-001", estado: "REMITIDO", numero_version: 2, receipt: "REC-1", last_action_at: "2026-12-01T11:00:00Z" },
      { institution: "IE-002", estado: "NO_REMITIDO", numero_version: null },
      { institution: "IE-003", estado: "OBSERVADO", numero_version: 1, observacion: "Corregir", last_action_at: "2026-12-01T09:00:00Z" },
    ],
  });
  assert.match(html, /Seguimiento de cierres/);
  assert.match(html, /No remitido/);
  assert.match(html, /Observado/);
  assert.match(html, /v2/);
  assert.equal((html.match(/>Observar<\/button>/g) ?? []).length, 1);
});

test("Personal observes with a required reason and confirmation (SR-3, SR-7)", async () => {
  const html = await render("PersonalOperationalView", {
    period: "2026-11", onObserve: () => {},
    observing: { institution: "IE-001", estado: "REMITIDO", numero_version: 2, receipt: "REC-1" },
    tracking: [{ institution: "IE-001", estado: "REMITIDO", numero_version: 2, receipt: "REC-1" }],
  });
  assert.match(html, /Observar remisión · IE-001/);
  assert.match(html, /<textarea[^>]*required=""[^>]*minLength="3"|<textarea[^>]*minLength="3"[^>]*required=""/);
  assert.match(html, /Volver al seguimiento/);
});

test("a tracking failure is shown in its table without hiding the inbox", async () => {
  const html = await render("PersonalOperationalView", {
    period: "2026-11", onObserve: () => {}, tracking: [], trackingError: "No se pudo consultar el seguimiento de cierres.",
    pending: [{ id: 7, ieId: "IE-001", docentePin: "D-001", fecha: "2026-11-19", motivo: "Cita", estado: "PENDIENTE" }],
  });
  assert.match(html, /No se pudo consultar el seguimiento de cierres/);
  assert.match(html, /Justificaciones pendientes/);
  assert.match(html, /D-001/);
});
