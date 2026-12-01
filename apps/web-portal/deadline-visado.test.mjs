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
const closing = { sinDatos: false, diasConDatos: 20, pendientes: 0, incidencias: [] };
const declaracion = "Declaro bajo juramento que la información de asistencia remitida es veraz.";
const submitted = {
  institution: "IE-001", period: "2026-11", version: v1, receipt: "REC-1", submitted_by: "11",
  submitted_at: "2026-12-02T15:00:00Z", estado: "REMITIDO", numero_version: 1, observacion: null,
};

test("director sees the deadline and must accept the sworn statement before remitting (specs/005 SR-2, SR-3)", async () => {
  const html = await render("DirectorOperationalView", {
    institution: "IE-001", period: "2026-11", closing, reportVersion: v1, preview: { version: v1, content: "csv" },
    onSubmit: () => {}, onPreview: () => {}, deadline: "2026-12-03", plazo: "EN_PLAZO", declaracion,
  });
  assert.match(html, /Fecha límite de remisión/);
  assert.match(html, /03\/12\/2026/);
  assert.match(html, /En plazo/);
  assert.match(html, /<input[^>]*type="checkbox"[^>]*required=""/);
  assert.match(html, /Declaro bajo juramento/);
  // The statement starts unchecked, so remitting stays disabled.
  assert.match(html, /<button[^>]*disabled=""[^>]*>Remitir cierre mensual<\/button>/);
});

test("director sees a late submission and the visado state of a single-teacher school (SR-2, SR-5)", async () => {
  const pending = await render("DirectorOperationalView", {
    institution: "IE-001", period: "2026-11", closing, submission: submitted, deadline: "2026-12-03", plazo: "FUERA_DE_PLAZO",
    unidocente: true, versions: [{ numero_version: 1, version: v1, receipt: "REC-1", submitted_by: "11", submitted_at: submitted.submitted_at, visado_por: null, visado_at: null }],
  });
  assert.match(pending, /Fuera de plazo/);
  assert.match(pending, /Visado UGEL: pendiente/);

  const vised = await render("DirectorOperationalView", {
    institution: "IE-001", period: "2026-11", closing, submission: submitted, deadline: "2026-12-03", plazo: "A_TIEMPO",
    unidocente: true, versions: [{ numero_version: 1, version: v1, receipt: "REC-1", submitted_by: "11", submitted_at: submitted.submitted_at, visado_por: "21", visado_at: "2026-12-03T15:00:00Z" }],
  });
  assert.match(vised, /A tiempo/);
  assert.match(vised, /Visado UGEL: visado por 21/);
});

test("Personal sees the deadline, each IE's timeliness and vises only pending single-teacher closes (SR-2, SR-5, SR-6)", async () => {
  const html = await render("PersonalOperationalView", {
    period: "2026-11", deadline: "2026-12-03", onObserve: () => {}, onVisar: () => {},
    tracking: [
      { institution: "IE-001", estado: "REMITIDO", numero_version: 1, plazo: "A_TIEMPO", unidocente: true, pendienteVisado: true },
      { institution: "IE-002", estado: "REMITIDO", numero_version: 1, plazo: "FUERA_DE_PLAZO", unidocente: false, pendienteVisado: false },
      { institution: "IE-003", estado: "NO_REMITIDO", numero_version: null, plazo: "VENCIDO", unidocente: true, pendienteVisado: false },
    ],
  });
  assert.match(html, /Fecha límite: <strong>03\/12\/2026<\/strong>/);
  assert.match(html, /A tiempo/);
  assert.match(html, /Fuera de plazo/);
  assert.match(html, /Vencido/);
  assert.match(html, /Pendiente de visado/);
  assert.equal((html.match(/>Visar<\/button>/g) ?? []).length, 1);
  assert.doesNotMatch(html, /type="checkbox"/); // only administrators edit the single-teacher flag
});

test("the administrator marks single-teacher schools from the tracking table (SR-4)", async () => {
  const html = await render("PersonalOperationalView", {
    period: "2026-11", deadline: "2026-12-03", isAdmin: true, onSetUnidocente: () => {},
    tracking: [{ institution: "IE-001", estado: "NO_REMITIDO", numero_version: null, plazo: "EN_PLAZO", unidocente: true, pendienteVisado: false }],
  });
  assert.match(html, /<input[^>]*type="checkbox"[^>]*checked=""[^>]*aria-label="IE-001 unidocente"|<input[^>]*aria-label="IE-001 unidocente"[^>]*checked=""/);
});
