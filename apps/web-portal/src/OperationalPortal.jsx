import { useState, useEffect } from "react";

const API_BASE = import.meta.env.VITE_API_BASE ?? "http://localhost:3004";
const localFormat = new Intl.DateTimeFormat("es-PE", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "America/Lima",
});

function formatLima(dateStr) {
  if (!dateStr) return "No disponible";
  const d = new Date(dateStr);
  return Number.isFinite(d.getTime()) ? localFormat.format(d) : "No disponible";
}

export function DirectorOperationalView({
  institution = "IE-001",
  period = "2026-11",
  submission = null,
  history = [],
  loading = false,
  error = null,
  onPeriodChange,
  onSubmit,
  reportVersion,
  reportGeneratedAt,
  preview, onPreview, previewLoading, previewError,
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function handleConfirm() {
    setConfirmOpen(false);
    if (!onSubmit || !reportVersion || preview?.version !== reportVersion) return;
    setSubmitting(true);
    try {
      await onSubmit({ institution, period, version: reportVersion });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="portal-scope" aria-labelledby="director-heading">
      <div className="portal-header">
        <div>
          <span className={`status-badge ${submission ? "badge-submitted" : "badge-draft"}`}>
            {submission ? "Remitido" : "Borrador"}
          </span>
          <h2 id="director-heading">Cierre mensual · {institution}</h2>
          <p className="portal-subtitle">Director de IE · Periodo {period}</p>
        </div>
        <div className="portal-controls">
          <label>
            Periodo
            <select
              value={period}
              onChange={(e) => onPeriodChange?.(e.target.value)}
              disabled={loading || submitting}
            >
              <option value="2026-11">Noviembre 2026</option>
              <option value="2026-10">Octubre 2026</option>
            </select>
          </label>
        </div>
      </div>

      {error && <div className="alert-box error" role="alert">{error}</div>}

      {loading ? (
        <div className="loading-state" role="status">Cargando estado del cierre...</div>
      ) : submission ? (
        <div className="submission-receipt-card">
          <div className="receipt-header">
            <h3>Constancia de remisión</h3>
            <span className="receipt-code">{submission.receipt}</span>
          </div>
          <dl className="receipt-details">
            <dt>Institución:</dt>
            <dd>{submission.institution}</dd>
            <dt>Periodo:</dt>
            <dd>{submission.period}</dd>
            <dt>Versión remitida:</dt>
            <dd>{submission.version}</dd>
            <dt>Remitido por:</dt>
            <dd>{submission.submitted_by}</dd>
            <dt>Fecha de confirmación:</dt>
            <dd>{formatLima(submission.submitted_at)} (Lima)</dd>
          </dl>

          {history && history.length > 0 && (
            <div className="audit-history">
              <h4>Historial de auditoría</h4>
              <ol>
                {history.map((h, i) => (
                  <li key={h.id || i}>
                    <strong>{h.action}</strong> · {h.actor_id} ({h.actor_role}) ·{" "}
                    {formatLima(h.recorded_at)}
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      ) : (
        <div className="draft-summary-card">
          <p>
            El reporte del periodo se encuentra en estado <strong>Borrador</strong>. Una vez
            remitido, Personal UGEL podrá acceder al consolidado para su revisión formal.
          </p>
          {reportVersion ? <dl className="receipt-details">
            <dt>Versión de Formato 01</dt><dd style={{ overflowWrap: "anywhere" }}>{reportVersion}</dd>
            <dt>Generado</dt><dd>{formatLima(reportGeneratedAt)} (Lima)</dd>
          </dl> : <p>No hay una versión disponible para remitir.</p>}
          {reportVersion && <button type="button" className="btn" onClick={onPreview} disabled={!onPreview || previewLoading}>
            {previewLoading ? "Cargando vista previa…" : "Ver contenido del reporte"}
          </button>}
          {previewError && <p role="alert">{previewError}</p>}
          {preview?.version === reportVersion && preview?.content && (
            <section aria-labelledby="report-preview-title">
              <h3 id="report-preview-title">Vista previa de Formato 01</h3>
              <pre tabIndex={0} aria-labelledby="report-preview-title" style={{ overflow: "auto", maxHeight: "20rem", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{preview.content}</pre>
            </section>
          )}
          <div className="portal-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={submitting || !reportVersion || preview?.version !== reportVersion}
              onClick={() => setConfirmOpen(true)}
            >
              {submitting ? "Remitiendo..." : "Remitir cierre mensual"}
            </button>
          </div>
        </div>
      )}

      {/* S10: Dialog modal de confirmación antes de mutar */}
      <dialog
        id="confirm-dialog"
        open={confirmOpen}
        aria-labelledby="confirm-title"
        className="modal-dialog"
      >
        <div className="modal-card">
          <h3 id="confirm-title">Confirmar remisión de cierre mensual</h3>
          <p>
            ¿Está seguro de remitir el cierre mensual de <strong>{institution}</strong> para el periodo{" "}
            <strong>{period}</strong>? El servidor guardará la versión, identidad y hora exacta. Esta acción
            es definitiva y será visible para Personal UGEL.
          </p>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setConfirmOpen(false)}
            >
              Cancelar
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleConfirm}
            >
              Confirmar remisión
            </button>
          </div>
        </div>
      </dialog>
    </section>
  );
}

export function PersonalOperationalView({
  period = "2026-11",
  submissions = [],
  loading = false,
  error = null,
  onPeriodChange,
  onRefresh,
}) {
  return (
    <section className="portal-scope" aria-labelledby="personal-heading">
      <div className="portal-header">
        <div>
          <span className="status-badge badge-personal">Personal UGEL</span>
          <h2 id="personal-heading">Bandeja de remisiones</h2>
          <p className="portal-subtitle">Revisión y consolidación de cierres de asistencia</p>
        </div>
        <div className="portal-controls">
          <label>
            Periodo
            <select
              value={period}
              onChange={(e) => onPeriodChange?.(e.target.value)}
              disabled={loading}
            >
              <option value="2026-11">Noviembre 2026</option>
              <option value="2026-10">Octubre 2026</option>
            </select>
          </label>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => onRefresh?.()}
            disabled={loading}
          >
            Actualizar
          </button>
        </div>
      </div>

      {error && <div className="alert-box error" role="alert">{error}</div>}

      {loading ? (
        <div className="loading-state" role="status">Cargando bandeja de remisiones...</div>
      ) : submissions.length === 0 ? (
        <div className="empty-state">No hay remisiones registradas para este periodo.</div>
      ) : (
        <table className="portal-table" aria-label="Remisiones recibidas">
          <thead>
            <tr>
              <th>Institución</th>
              <th>Periodo</th>
              <th>Constancia</th>
              <th>Remitido por</th>
              <th>Fecha confirmación (Lima)</th>
              <th>Versión</th>
            </tr>
          </thead>
          <tbody>
            {submissions.map((sub) => (
              <tr key={sub.id || sub.receipt}>
                <td><strong>{sub.institution}</strong></td>
                <td>{sub.period}</td>
                <td><code className="receipt-tag">{sub.receipt}</code></td>
                <td>{sub.submitted_by}</td>
                <td>{formatLima(sub.submitted_at)}</td>
                <td>{sub.version}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

const DIRECTORY_BASE = import.meta.env.VITE_DIRECTORY_BASE ?? "http://localhost:3003";

export function OperationalPortal() {
  const [session, setSession] = useState(null);
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState(null);

  async function signIn(event) {
    event.preventDefault();
    if (signingIn) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    setSigningIn(true);
    setError(null);
    try {
      const response = await fetch(`${DIRECTORY_BASE}/api/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: values.get("email"), password: values.get("password") }),
      });
      if (!response.ok) throw new Error("No se pudo iniciar sesión. Revise sus credenciales.");
      const { token, user } = await response.json();
      const validRole = user?.rol === "DIRECTOR_IE"
        ? typeof user.ie_scope === "string" && Boolean(user.ie_scope.trim())
        : ["ESPECIALISTA_UGEL", "ADMINISTRADOR"].includes(user?.rol) && user.ie_scope === null;
      if (!validRole || typeof token !== "string" || !token) {
        throw new Error("La cuenta no tiene acceso al portal de cierre.");
      }
      form.reset();
      setSession({ token, user });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "No se pudo iniciar sesión.");
    } finally {
      setSigningIn(false);
    }
  }

  if (session) return <AuthenticatedPortal session={session} onExit={() => setSession(null)} />;

  return (
    <section className="portal-scope" aria-labelledby="sign-in-heading">
      <h2 id="sign-in-heading">Iniciar sesión</h2>
      {error && <p role="alert">{error}</p>}
      <form className="portal-controls" onSubmit={signIn}>
        <label>Correo institucional <input name="email" type="email" autoComplete="username" required /></label>
        <label>Contraseña <input name="password" type="password" autoComplete="current-password" required /></label>
        <button type="submit" className="btn btn-primary" disabled={signingIn}>{signingIn ? "Ingresando…" : "Ingresar"}</button>
      </form>
    </section>
  );
}

function AuthenticatedPortal({ session, onExit }) {
  const { token, user } = session;
  const isDirector = user.rol === "DIRECTOR_IE";
  const institution = user.ie_scope;
  const [period, setPeriod] = useState("2026-11");
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState(null);
  const [submissionError, setSubmissionError] = useState(null);
  const [previewState, setPreviewState] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    const base = `${API_BASE}/api/v1/submissions/monthly`;
    const url = isDirector
      ? `${base}/${encodeURIComponent(institution)}/${encodeURIComponent(period)}`
      : `${base}?period=${encodeURIComponent(period)}`;
    async function load() {
      try {
        const response = await fetch(url, { signal: controller.signal, headers: { Authorization: `Bearer ${token}` } });
        let data;
        if (response.status === 404 && isDirector) data = { submission: null, history: [] };
        else {
          if (!response.ok) throw new Error(response.status === 401 ? "Sesión no válida. Cierre sesión y vuelva a ingresar." : "No se pudo consultar el cierre.");
          data = await response.json();
        }
        if (isDirector && !data.submission) {
          const version = await fetch(`${url}/version`, {
            signal: controller.signal, headers: { Authorization: `Bearer ${token}` },
          });
          if (!version.ok) throw new Error("No se pudo consultar la versión de Formato 01.");
          const { report } = await version.json();
          data = { ...data, report };
        }
        if (!controller.signal.aborted) setResult({ period, refresh, data });
      } catch (error) {
        if (!controller.signal.aborted) setResult({ period, refresh, error: error.message });
      }
    }
    load();
    return () => controller.abort();
  }, [token, institution, isDirector, period, refresh]);

  async function loadPreview(version) {
    const context = { period, version };
    setPreviewState({ ...context, loading: true });
    try {
      const url = `${API_BASE}/api/v1/submissions/monthly/${encodeURIComponent(institution)}/${encodeURIComponent(period)}/version/${encodeURIComponent(version)}`;
      const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) throw new Error("No se pudo obtener el contenido del reporte.");
      const data = await response.json();
      if (data.version !== version || typeof data.content !== "string" || !data.content.trim()) {
        throw new Error("El contenido no corresponde a la versión solicitada.");
      }
      setPreviewState({ ...context, data });
    } catch (error) {
      setPreviewState({ ...context, error: error.message });
    }
  }

  async function submitDraft(draft) {
    setSubmissionError(null);
    try {
      const response = await fetch(`${API_BASE}/api/v1/submissions/monthly`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      if (!response.ok) {
        throw new Error(response.status === 409
          ? "La versión no se pudo remitir. Vuelva a consultar el periodo."
          : "No se pudo remitir el cierre.");
      }
      setRefresh((count) => count + 1);
    } catch (error) {
      setSubmissionError({ period, message: error.message });
    }
  }

  const current = result?.period === period && result.refresh === refresh ? result : null;
  const availableVersion = current?.data?.report?.version;
  const preview = previewState?.period === period && previewState?.version === availableVersion ? previewState : null;
  return (
    <div className="operational-portal-root">
      <div className="role-nav">
        <span>{isDirector ? `Mi institución: ${institution}` : "Personal UGEL"}</span>
        <button type="button" className="btn" onClick={onExit}>Cerrar sesión</button>
      </div>
      {isDirector ? (
        <DirectorOperationalView institution={institution} period={period} loading={!current}
          error={current?.error ?? (submissionError?.period === period ? submissionError.message : null)}
          submission={current?.data?.submission} history={current?.data?.history}
          reportVersion={availableVersion} reportGeneratedAt={current?.data?.report?.generatedAt}
          preview={preview?.data} previewError={preview?.error} previewLoading={preview?.loading}
          onPreview={availableVersion ? () => loadPreview(availableVersion) : undefined}
          onSubmit={submitDraft}
          onPeriodChange={(next) => { setPreviewState(null); setPeriod(next); }} />
      ) : (
        <PersonalOperationalView period={period} loading={!current} error={current?.error}
          submissions={Array.isArray(current?.data) ? current.data : []}
          onPeriodChange={setPeriod} onRefresh={() => setRefresh((count) => count + 1)} />
      )}
    </div>
  );
}