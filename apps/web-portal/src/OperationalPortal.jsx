import { useEffect, useRef, useState } from "react";

const API_BASE = import.meta.env.VITE_API_BASE ?? "http://localhost:3004";
const ENGINE_BASE = import.meta.env.VITE_ENGINE_BASE ?? "http://localhost:3002";
const DIRECTORY_BASE = import.meta.env.VITE_DIRECTORY_BASE ?? "http://localhost:3003";

const PERIODS = [
  ["2026-12", "Diciembre 2026"],
  ["2026-11", "Noviembre 2026"],
  ["2026-10", "Octubre 2026"],
];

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

const INCIDENCE_STATE = { PENDIENTE: "Pendiente", JUSTIFICADA: "Justificada", RESUELTA: "Resuelta" };
const REQUEST_STATE = { PENDIENTE: "Justificación en revisión", APROBADO: "Justificación aprobada", RECHAZADO: "Justificación rechazada" };
const MIN_REASON = 3;
const MAX_REASON = 500;

/** Thrown for 403 so views can show the permission state instead of a generic error. */
class ForbiddenError extends Error {}

async function readJson(response, failure) {
  if (response.status === 403) throw new ForbiddenError("No tiene permiso para esta operación.");
  if (response.status === 401) throw new Error("Sesión no válida. Cierre sesión y vuelva a ingresar.");
  if (!response.ok) throw new Error(failure);
  return response.json();
}

function PeriodSelect({ period, onPeriodChange, disabled }) {
  return (
    <label>
      Periodo
      <select value={period} onChange={(e) => onPeriodChange?.(e.target.value)} disabled={disabled}>
        {PERIODS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
  );
}

function Forbidden() {
  return (
    <div className="alert-box error" role="alert">
      No tiene permiso para ver esta información. Si cree que es un error, consulte con el administrador de la UGEL.
    </div>
  );
}

/**
 * S10: confirmation before a change. Opened with showModal() so focus moves into the dialog and
 * Escape cancels; the trigger gets focus back when it closes.
 */
function ConfirmDialog({ open, title, children, confirmLabel, onCancel, onConfirm }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal?.();
    if (!open && dialog.open) dialog.close?.();
  }, [open]);
  return (
    <dialog ref={ref} aria-labelledby="confirm-title" className="modal-dialog"
      onCancel={(event) => { event.preventDefault(); onCancel(); }}>
      <div className="modal-card">
        <h3 id="confirm-title">{title}</h3>
        {children}
        <div className="modal-actions">
          <button type="button" className="btn btn-secondary" onClick={onCancel} autoFocus>Cancelar</button>
          <button type="button" className="btn btn-primary" onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </div>
    </dialog>
  );
}

function nextAction({ closing, submission, reportVersion }) {
  if (submission) return "Cierre remitido. Personal UGEL lo revisará.";
  if (closing?.sinDatos) return "Revise la carga de marcaciones: no hay datos de asistencia en el periodo.";
  if (closing?.pendientes > 0) {
    return `${closing.pendientes} ${closing.pendientes === 1 ? "incidencia pendiente" : "incidencias pendientes"}: justifique las que correspondan antes de remitir.`;
  }
  return reportVersion ? "Revise el Formato 01 y remita el cierre." : "Genere el Formato 01 del periodo para poder remitir.";
}

function JustifyForm({ incidence, onJustify, onDone }) {
  const [reason, setReason] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  async function submit(event) {
    event.preventDefault();
    if (sending) return;
    setSending(true);
    setError(null);
    try {
      await onJustify(incidence, reason.trim());
      onDone();
    } catch (failure) {
      setError(failure.message);
    } finally {
      setSending(false);
    }
  }
  const id = `justify-${incidence.id}`;
  return (
    <form className="inline-form" onSubmit={submit} aria-labelledby={`${id}-label`}>
      <label id={`${id}-label`} htmlFor={id}>Motivo de la justificación de {incidence.docentePin} ({incidence.fecha})</label>
      <textarea id={id} value={reason} onChange={(e) => setReason(e.target.value)} required minLength={MIN_REASON} maxLength={MAX_REASON} rows={3} />
      {error && <p role="alert" className="field-error">{error}</p>}
      <div className="portal-actions">
        <button type="button" className="btn btn-secondary" onClick={onDone} disabled={sending}>Cancelar</button>
        <button type="submit" className="btn btn-primary" disabled={sending || reason.trim().length < MIN_REASON}>
          {sending ? "Enviando…" : "Presentar justificación"}
        </button>
      </div>
    </form>
  );
}

function IncidencesPanel({ closing, onJustify, onJustified }) {
  const [justifying, setJustifying] = useState(null);
  if (!closing) return null;
  return (
    <section className="closing-incidences" aria-labelledby="incidences-heading">
      <h3 id="incidences-heading">Incidencias del periodo</h3>
      {closing.sinDatos ? (
        <div className="empty-state">Sin datos de asistencia en el periodo. Esto no equivale a cero incidencias.</div>
      ) : closing.incidencias.length === 0 ? (
        <div className="empty-state">Sin incidencias en el periodo ({closing.diasConDatos} días con datos).</div>
      ) : (
        <>
          <p className="portal-subtitle">{closing.diasConDatos} días con datos · {closing.pendientes} pendientes</p>
          <ul className="card-list">
            {closing.incidencias.map((item) => {
              const canJustify = item.estado === "PENDIENTE" && item.justificacion?.estado !== "PENDIENTE" && Boolean(onJustify);
              return (
                <li key={item.id} className="item-card">
                  <div className="item-main">
                    <strong>{item.docentePin}</strong> · {item.fecha} · {item.tipo.replaceAll("_", " ").toLowerCase()}
                    {item.minutosTardanza > 0 && ` (${item.minutosTardanza} min)`}
                  </div>
                  <div className="item-meta">
                    <span className={`status-badge ${item.estado === "PENDIENTE" ? "badge-draft" : "badge-submitted"}`}>
                      {INCIDENCE_STATE[item.estado] ?? item.estado}
                    </span>
                    {item.justificacion && <span className="item-note">{REQUEST_STATE[item.justificacion.estado] ?? item.justificacion.estado}</span>}
                  </div>
                  {canJustify && justifying !== item.id && (
                    <button type="button" className="btn" onClick={() => setJustifying(item.id)}>Justificar</button>
                  )}
                  {justifying === item.id && (
                    <JustifyForm incidence={item} onJustify={onJustify}
                      onDone={() => { setJustifying(null); onJustified?.(); }} />
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

export function DirectorOperationalView({
  institution = "IE-001",
  period = "2026-11",
  submission = null,
  history = [],
  loading = false,
  error = null,
  forbidden = false,
  closing = null,
  onPeriodChange,
  onSubmit,
  onJustify,
  onJustified,
  reportVersion,
  reportGeneratedAt,
  preview, onPreview, previewLoading, previewError,
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function handleConfirm() {
    setConfirmOpen(false);
    if (submitting || !onSubmit || !reportVersion || preview?.version !== reportVersion) return;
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
          <PeriodSelect period={period} onPeriodChange={onPeriodChange} disabled={loading || submitting} />
        </div>
      </div>

      {forbidden ? <Forbidden /> : (
        <>
          {!loading && (
            <p className="next-action" role="status"><strong>Siguiente acción:</strong> {nextAction({ closing, submission, reportVersion })}</p>
          )}
          {error && <div className="alert-box error" role="alert">{error}</div>}

          {loading ? (
            <div className="loading-state" role="status">Cargando estado del cierre...</div>
          ) : (
            <>
              <IncidencesPanel closing={closing} onJustify={submission ? undefined : onJustify} onJustified={onJustified} />
              {submission ? (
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
                    <dd className="wrap-anywhere">{submission.version}</dd>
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
                    <dt>Versión de Formato 01</dt><dd className="wrap-anywhere">{reportVersion}</dd>
                    <dt>Generado</dt><dd>{formatLima(reportGeneratedAt)} (Lima)</dd>
                  </dl> : <p>No hay una versión disponible para remitir.</p>}
                  {reportVersion && <button type="button" className="btn" onClick={onPreview} disabled={!onPreview || previewLoading}>
                    {previewLoading ? "Cargando vista previa…" : "Ver contenido del reporte"}
                  </button>}
                  {previewError && <p role="alert">{previewError}</p>}
                  {preview?.version === reportVersion && preview?.content && (
                    <section aria-labelledby="report-preview-title">
                      <h3 id="report-preview-title">Vista previa de Formato 01</h3>
                      <pre tabIndex={0} aria-labelledby="report-preview-title" className="report-preview">{preview.content}</pre>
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
            </>
          )}
        </>
      )}

      <ConfirmDialog open={confirmOpen} title="Confirmar remisión de cierre mensual" confirmLabel="Confirmar remisión"
        onCancel={() => setConfirmOpen(false)} onConfirm={handleConfirm}>
        <p>
          ¿Está seguro de remitir el cierre mensual de <strong>{institution}</strong> para el periodo{" "}
          <strong>{period}</strong>? El servidor guardará la versión, identidad y hora exacta. Esta acción
          es definitiva y será visible para Personal UGEL.
        </p>
      </ConfirmDialog>
    </section>
  );
}

function DecisionPanel({ item, onDecide, onClose }) {
  const [decision, setDecision] = useState("APROBADO");
  const [reason, setReason] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const [error, setError] = useState(null);
  const valid = reason.trim().length >= MIN_REASON;

  async function confirm() {
    setConfirmOpen(false);
    if (deciding || !valid) return;
    setDeciding(true);
    setError(null);
    try {
      await onDecide(item, decision, reason.trim());
    } catch (failure) {
      setError(failure.message);
    } finally {
      setDeciding(false);
    }
  }

  const history = item.historial ?? [];
  return (
    <section className="decision-panel" aria-labelledby="decision-heading">
      <div className="receipt-header">
        <h3 id="decision-heading">Justificación de {item.docentePin} · {item.ieId}</h3>
        <button type="button" className="btn btn-secondary" onClick={onClose}>Volver a la bandeja</button>
      </div>
      <dl className="receipt-details">
        <dt>Fecha de la incidencia</dt><dd>{item.fecha}</dd>
        <dt>Motivo presentado</dt><dd className="wrap-anywhere">{item.motivo}</dd>
        <dt>Presentada</dt><dd>{formatLima(item.solicitadaAt)} (Lima)</dd>
        <dt>Estado</dt><dd>{REQUEST_STATE[item.estado] ?? item.estado}</dd>
      </dl>
      <div className="audit-history">
        <h4>Historial de decisiones</h4>
        {history.length === 0 ? <p>Sin decisiones registradas.</p> : (
          <ol>{history.map((h, i) => (
            <li key={i}><strong>{h.decision}</strong> · {h.actorRol} · {formatLima(h.decididoAt)} · {h.motivo}</li>
          ))}</ol>
        )}
      </div>
      {item.estado === "PENDIENTE" && onDecide && (
        <form className="inline-form" onSubmit={(event) => { event.preventDefault(); if (valid && !deciding) setConfirmOpen(true); }}>
          <fieldset>
            <legend>Decisión</legend>
            <label className="choice"><input type="radio" name="decision" value="APROBADO" checked={decision === "APROBADO"} onChange={() => setDecision("APROBADO")} /> Aprobar</label>
            <label className="choice"><input type="radio" name="decision" value="RECHAZADO" checked={decision === "RECHAZADO"} onChange={() => setDecision("RECHAZADO")} /> Rechazar</label>
          </fieldset>
          <label htmlFor="decision-reason">Motivo de la decisión (obligatorio)</label>
          <textarea id="decision-reason" value={reason} onChange={(e) => setReason(e.target.value)} required minLength={MIN_REASON} maxLength={MAX_REASON} rows={3} />
          {error && <p role="alert" className="field-error">{error}</p>}
          <div className="portal-actions">
            <button type="submit" className="btn btn-primary" disabled={deciding || !valid}>
              {deciding ? "Registrando…" : "Registrar decisión"}
            </button>
          </div>
        </form>
      )}
      <ConfirmDialog open={confirmOpen} title="Confirmar decisión" confirmLabel="Confirmar decisión"
        onCancel={() => setConfirmOpen(false)} onConfirm={confirm}>
        <p>
          Se registrará <strong>{decision === "APROBADO" ? "la aprobación" : "el rechazo"}</strong> de la justificación de{" "}
          <strong>{item.docentePin}</strong> ({item.ieId}, {item.fecha}) con su motivo. La decisión es definitiva
          {decision === "APROBADO" ? " y el consolidado del periodo contará la inasistencia como justificada." : "."}
        </p>
      </ConfirmDialog>
    </section>
  );
}

export function PersonalOperationalView({
  period = "2026-11",
  submissions = [],
  pending = [],
  selected = null,
  loading = false,
  error = null,
  notice = null,
  forbidden = false,
  onPeriodChange,
  onRefresh,
  onSelect,
  onDecide,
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
          <PeriodSelect period={period} onPeriodChange={onPeriodChange} disabled={loading} />
          <button type="button" className="btn btn-secondary" onClick={() => onRefresh?.()} disabled={loading}>
            Actualizar
          </button>
        </div>
      </div>

      {forbidden ? <Forbidden /> : (
        <>
          {error && <div className="alert-box error" role="alert">{error}</div>}
          {notice && <p className="notice" role="status">{notice}</p>}

          {loading ? (
            <div className="loading-state" role="status">Cargando bandeja de remisiones...</div>
          ) : selected ? (
            <DecisionPanel key={selected.id} item={selected} onDecide={onDecide} onClose={() => onSelect?.(null)} />
          ) : (
            <>
              <section aria-labelledby="pending-heading">
                <h3 id="pending-heading">Justificaciones pendientes</h3>
                {pending.length === 0 ? (
                  <div className="empty-state">No hay justificaciones pendientes para este periodo.</div>
                ) : (
                  <ul className="card-list">
                    {pending.map((item) => (
                      <li key={item.id} className="item-card">
                        <div className="item-main"><strong>{item.ieId}</strong> · {item.docentePin} · {item.fecha}</div>
                        <div className="item-note wrap-anywhere">{item.motivo}</div>
                        <button type="button" className="btn" onClick={() => onSelect?.(item)}>Revisar</button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section aria-labelledby="submissions-heading">
                <h3 id="submissions-heading">Remisiones recibidas</h3>
                {submissions.length === 0 ? (
                  <div className="empty-state">No hay remisiones registradas para este periodo.</div>
                ) : (
                  <div className="table-scroll" tabIndex={0} role="region" aria-label="Remisiones recibidas (desplazable)">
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
                            <td className="wrap-anywhere">{sub.version}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}
        </>
      )}
    </section>
  );
}

/** `secondary(session)` renders optional content (the UGEL monitor) below the role view after sign-in. */
export function OperationalPortal({ secondary } = {}) {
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

  if (session) {
    return (
      <>
        <AuthenticatedPortal session={session} onExit={() => setSession(null)} />
        {secondary?.(session)}
      </>
    );
  }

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
  const [selected, setSelected] = useState(null);
  const [notice, setNotice] = useState(null);
  const auth = { Authorization: `Bearer ${token}` };

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    const base = `${API_BASE}/api/v1/submissions/monthly`;
    async function loadDirector() {
      const url = `${base}/${encodeURIComponent(institution)}/${encodeURIComponent(period)}`;
      const response = await fetch(url, { signal, headers: auth });
      const data = response.status === 404 ? { submission: null, history: [] } : await readJson(response, "No se pudo consultar el cierre.");
      const closing = await readJson(
        await fetch(`${ENGINE_BASE}/api/v1/incidences/${encodeURIComponent(institution)}/month/${encodeURIComponent(period)}`, { signal, headers: auth }),
        "No se pudieron consultar las incidencias del periodo.",
      );
      if (!data.submission) {
        const { report } = await readJson(await fetch(`${url}/version`, { signal, headers: auth }), "No se pudo consultar la versión de Formato 01.");
        return { ...data, report, closing };
      }
      return { ...data, closing };
    }
    async function loadPersonal() {
      const [submissions, pending] = await Promise.all([
        fetch(`${base}?period=${encodeURIComponent(period)}`, { signal, headers: auth }).then((r) => readJson(r, "No se pudo consultar la bandeja.")),
        fetch(`${ENGINE_BASE}/api/v1/justifications/pending?periodo=${encodeURIComponent(period)}`, { signal, headers: auth })
          .then((r) => readJson(r, "No se pudieron consultar las justificaciones pendientes.")),
      ]);
      return { submissions, pending };
    }
    (isDirector ? loadDirector() : loadPersonal())
      .then((data) => { if (!signal.aborted) setResult({ period, refresh, data }); })
      .catch((failure) => {
        if (signal.aborted) return;
        setResult({ period, refresh, error: failure.message, forbidden: failure instanceof ForbiddenError });
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, institution, isDirector, period, refresh]);

  async function loadPreview(version) {
    const context = { period, version };
    setPreviewState({ ...context, loading: true });
    try {
      const url = `${API_BASE}/api/v1/submissions/monthly/${encodeURIComponent(institution)}/${encodeURIComponent(period)}/version/${encodeURIComponent(version)}`;
      const data = await readJson(await fetch(url, { headers: auth }), "No se pudo obtener el contenido del reporte.");
      if (data.version !== version || typeof data.content !== "string" || !data.content.trim()) {
        throw new Error("El contenido no corresponde a la versión solicitada.");
      }
      setPreviewState({ ...context, data });
    } catch (failure) {
      setPreviewState({ ...context, error: failure.message });
    }
  }

  async function submitDraft(draft) {
    setSubmissionError(null);
    try {
      const response = await fetch(`${API_BASE}/api/v1/submissions/monthly`, {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      if (response.status === 409) throw new Error("La versión no se pudo remitir. Vuelva a consultar el periodo.");
      await readJson(response, "No se pudo remitir el cierre.");
      setRefresh((count) => count + 1);
    } catch (failure) {
      setSubmissionError({ period, message: failure.message });
    }
  }

  async function justify(incidence, motivo) {
    const response = await fetch(`${ENGINE_BASE}/api/v1/justifications`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ ieId: institution, docentePin: incidence.docentePin, fechaOmision: incidence.fecha, motivo }),
    });
    const result = await readJson(response, "No se pudo presentar la justificación.");
    if (result?.admisible === false) throw new Error(result.mensaje ?? "La justificación no es admisible.");
  }

  async function decide(item, decision, motivo) {
    const response = await fetch(`${ENGINE_BASE}/api/v1/justifications/${encodeURIComponent(item.id)}/decision`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ decision, motivo }),
    });
    if (response.status === 409) {
      setSelected(null);
      setRefresh((count) => count + 1);
      throw new Error("Otra persona ya decidió esta justificación. La bandeja se actualizó.");
    }
    await readJson(response, "No se pudo registrar la decisión.");
    setNotice(`Decisión registrada para ${item.docentePin} (${item.ieId}, ${item.fecha}).`);
    setSelected(null);
    setRefresh((count) => count + 1);
  }

  const current = result?.period === period && result.refresh === refresh ? result : null;
  const availableVersion = current?.data?.report?.version;
  const preview = previewState?.period === period && previewState?.version === availableVersion ? previewState : null;
  function changePeriod(next) {
    setPreviewState(null);
    setSelected(null);
    setNotice(null);
    setPeriod(next);
  }
  return (
    <div className="operational-portal-root">
      <div className="role-nav">
        <span>{isDirector ? `Mi institución: ${institution}` : "Personal UGEL"}</span>
        <button type="button" className="btn" onClick={onExit}>Cerrar sesión</button>
      </div>
      {isDirector ? (
        <DirectorOperationalView institution={institution} period={period} loading={!current}
          forbidden={Boolean(current?.forbidden)}
          error={current?.forbidden ? null : current?.error ?? (submissionError?.period === period ? submissionError.message : null)}
          submission={current?.data?.submission} history={current?.data?.history} closing={current?.data?.closing}
          reportVersion={availableVersion} reportGeneratedAt={current?.data?.report?.generatedAt}
          preview={preview?.data} previewError={preview?.error} previewLoading={preview?.loading}
          onPreview={availableVersion ? () => loadPreview(availableVersion) : undefined}
          onSubmit={submitDraft} onJustify={justify} onJustified={() => setRefresh((count) => count + 1)}
          onPeriodChange={changePeriod} />
      ) : (
        <PersonalOperationalView period={period} loading={!current} forbidden={Boolean(current?.forbidden)}
          error={current?.forbidden ? null : current?.error} notice={notice}
          submissions={Array.isArray(current?.data?.submissions) ? current.data.submissions : []}
          pending={Array.isArray(current?.data?.pending) ? current.data.pending : []}
          selected={selected} onSelect={(item) => { setNotice(null); setSelected(item); }} onDecide={decide}
          onPeriodChange={changePeriod} onRefresh={() => setRefresh((count) => count + 1)} />
      )}
    </div>
  );
}
