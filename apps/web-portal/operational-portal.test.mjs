import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("DirectorOperationalView renders draft state with confirmation modal and submit button (T3, S1-S3, S10)", async () => {
  const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
  try {
    const { DirectorOperationalView } = await vite.ssrLoadModule("/src/OperationalPortal.jsx");
    const html = renderToStaticMarkup(React.createElement(DirectorOperationalView, {
      institution: "IE-001",
      period: "2026-11",
      submission: null,
      reportVersion: "a".repeat(64),
      preview: { version: "a".repeat(64), content: "<script>Synthetic</script>" },
      loading: false,
    }));
    assert.match(html, /Cierre mensual/);
    assert.match(html, /IE-001/);
    assert.match(html, /Borrador/);
    assert.match(html, /Versión de Formato 01/);
    assert.match(html, /&lt;script&gt;Synthetic&lt;\/script&gt;/);
    // specs/005 SR-3: without the sworn statement accepted, remitting stays disabled.
    assert.match(html, /<button[^>]*disabled[^>]*>Remitir cierre mensual/);
    assert.match(html, /No se pudo cargar la declaración jurada/);
    assert.match(html, /Remitir cierre mensual/);
    assert.match(html, /Confirmar remisión/);
    assert.doesNotMatch(html, /Datos sintéticos · Solo lectura/);
  } finally {
    await vite.close();
  }
});

test("DirectorOperationalView renders submitted state with receipt and audit history (T3, S3, S11)", async () => {
  const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
  try {
    const { DirectorOperationalView } = await vite.ssrLoadModule("/src/OperationalPortal.jsx");
    const submission = {
      institution: "IE-001",
      period: "2026-11",
      version: "v1.0",
      submitted_by: "dir-001",
      submitted_at: "2026-11-20T00:47:12.929Z",
      receipt: "REC-IE-001-2026-11-2F352E2CDF4C",
    };
    const history = [
      { id: 1, action: "SUBMITTED", actor_id: "dir-001", actor_role: "DIRECTOR_IE", recorded_at: "2026-11-20T00:47:12.916Z" },
    ];
    const html = renderToStaticMarkup(React.createElement(DirectorOperationalView, {
      institution: "IE-001",
      period: "2026-11",
      submission,
      history,
      loading: false,
    }));
    assert.match(html, /Remitido/);
    assert.match(html, /REC-IE-001-2026-11-2F352E2CDF4C/);
    assert.match(html, /Constancia/);
    assert.match(html, /dir-001/);
    assert.doesNotMatch(html, /button[^>]*>Remitir cierre mensual<\/button>/);
  } finally {
    await vite.close();
  }
});

test("PersonalOperationalView renders inbox with received submissions and detail (T3, S3)", async () => {
  const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
  try {
    const { PersonalOperationalView } = await vite.ssrLoadModule("/src/OperationalPortal.jsx");
    const submissions = [
      {
        id: 1,
        institution: "IE-001",
        period: "2026-11",
        version: "v1.0",
        submitted_by: "dir-001",
        submitted_at: "2026-11-20T00:47:12.929Z",
        receipt: "REC-IE-001-2026-11-2F352E2CDF4C",
      },
    ];
    const html = renderToStaticMarkup(React.createElement(PersonalOperationalView, {
      period: "2026-11",
      submissions,
      loading: false,
    }));
    assert.match(html, /Bandeja de remisiones/);
    assert.match(html, /IE-001/);
    assert.match(html, /REC-IE-001-2026-11-2F352E2CDF4C/);
    assert.match(html, /dir-001/);
  } finally {
    await vite.close();
  }
});

test("operational portal initially requires sign-in and does not offer roles", async () => {
  const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
  try {
    const { OperationalPortal } = await vite.ssrLoadModule("/src/OperationalPortal.jsx");
    const html = renderToStaticMarkup(React.createElement(OperationalPortal));
    assert.match(html, /Iniciar sesión/);
    assert.match(html, /autocomplete="current-password"/i);
    assert.doesNotMatch(html, /Selección de actor operativo|Director \(IE-001\)/);
  } finally {
    await vite.close();
  }
});
