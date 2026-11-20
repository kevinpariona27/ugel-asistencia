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
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function handleConfirm() {
    setConfirmOpen(false);
    if (!onSubmit) return;
    setSubmitting(true);
    try {
      await onSubmit({ institution, period, version: "v1.0" });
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
          <div className="portal-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={submitting}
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

export function OperationalPortal() {
  const [activeRole, setActiveRole] = useState("DIRECTOR"); // "DIRECTOR" | "PERSONAL"
  const [period, setPeriod] = useState("2026-11");
  const [institution] = useState("IE-001");

  // Director state
  const [directorSubmission, setDirectorSubmission] = useState(null);
  const [directorHistory, setDirectorHistory] = useState([]);
  const [directorLoading, setDirectorLoading] = useState(false);
  const [directorError, setDirectorError] = useState(null);

  // Personal state
  const [personalSubmissions, setPersonalSubmissions] = useState([]);
  const [personalLoading, setPersonalLoading] = useState(false);
  const [personalError, setPersonalError] = useState(null);

  // Fetch Director status
  async function loadDirectorStatus() {
    setDirectorLoading(true);
    setDirectorError(null);
    try {
      const res = await fetch(`${API_BASE}/api/v1/submissions/monthly/${institution}/${period}`, {
        headers: {
          "X-User-Id": "dir-001",
          "X-User-Role": "DIRECTOR_IE",
          "X-User-Institution": institution,
        },
      });
      if (res.status === 404) {
        setDirectorSubmission(null);
        setDirectorHistory([]);
      } else if (!res.ok) {
        throw new Error(`Error del servidor (${res.status})`);
      } else {
        const data = await res.json();
        setDirectorSubmission(data.submission);
        setDirectorHistory(data.history || []);
      }
    } catch (err) {
      setDirectorError(err.message || "No se pudo consultar el estado del cierre");
    } finally {
      setDirectorLoading(false);
    }
  }

  // Fetch Personal status
  async function loadPersonalInbox() {
    setPersonalLoading(true);
    setPersonalError(null);
    try {
      const res = await fetch(`${API_BASE}/api/v1/submissions/monthly?period=${period}`, {
        headers: {
          "X-User-Id": "pers-01",
          "X-User-Role": "ESPECIALISTA_UGEL",
        },
      });
      if (!res.ok) throw new Error(`Error del servidor (${res.status})`);
      const data = await res.json();
      setPersonalSubmissions(Array.isArray(data) ? data : []);
    } catch (err) {
      setPersonalError(err.message || "No se pudo consultar la bandeja de Personal");
    } finally {
      setPersonalLoading(false);
    }
  }

  useEffect(() => {
    if (activeRole === "DIRECTOR") {
      loadDirectorStatus();
    } else {
      loadPersonalInbox();
    }
  }, [activeRole, period]);

  // Handle director submit
  async function handleDirectorSubmit(draft) {
    setDirectorLoading(true);
    setDirectorError(null);
    try {
      const res = await fetch(`${API_BASE}/api/v1/submissions/monthly`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-User-Id": "dir-001",
          "X-User-Role": "DIRECTOR_IE",
          "X-User-Institution": institution,
        },
        body: JSON.stringify(draft),
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.message || `Error al remitir (${res.status})`);
      }
      await loadDirectorStatus();
    } catch (err) {
      setDirectorError(err.message || "Error al procesar la remisión");
    } finally {
      setDirectorLoading(false);
    }
  }

  return (
    <div className="operational-portal-root">
      <nav className="role-nav" aria-label="Selección de actor operativo">
        <span className="role-nav-label">Sesión institucional:</span>
        <button
          type="button"
          className={`role-tab ${activeRole === "DIRECTOR" ? "active" : ""}`}
          onClick={() => setActiveRole("DIRECTOR")}
          aria-current={activeRole === "DIRECTOR" ? "page" : undefined}
        >
          Director (IE-001)
        </button>
        <button
          type="button"
          className={`role-tab ${activeRole === "PERSONAL" ? "active" : ""}`}
          onClick={() => setActiveRole("PERSONAL")}
          aria-current={activeRole === "PERSONAL" ? "page" : undefined}
        >
          Personal UGEL
        </button>
      </nav>

      {activeRole === "DIRECTOR" ? (
        <DirectorOperationalView
          institution={institution}
          period={period}
          submission={directorSubmission}
          history={directorHistory}
          loading={directorLoading}
          error={directorError}
          onPeriodChange={setPeriod}
          onSubmit={handleDirectorSubmit}
        />
      ) : (
        <PersonalOperationalView
          period={period}
          submissions={personalSubmissions}
          loading={personalLoading}
          error={personalError}
          onPeriodChange={setPeriod}
          onRefresh={loadPersonalInbox}
        />
      )}
    </div>
  );
}
