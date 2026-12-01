# Operational portal acceptance
Branch: codex/operational-monthly-submission. Runner: package tests, PostgreSQL and browser.

## Specs
- S1: “Identidad y alcance reales” — verified session, no client identity claims.
- S2: “Versión real y constancia confiable” — stored version and concurrent replay.
- S3: “Decisión de Personal y conciliación” — same submitted case and result.
- S4: “Frontend de trabajo, no de demostración” — authenticated role views and accessibility.
- S5: “Evidencia y cierre de entrega” — two synthetic institutions, no public deploy.

## Tasks
- [ ] T1 · S1 · Inline · Establish verified actor for remittance and decisions.
- [ ] T2 · S2 · Pending · Validate stored version and concurrency.
- [ ] T3 · S3 · Pending · Persist linked decision and reconcile.
- [ ] T4 · S4 · Pending · Use authenticated portal, validate interaction.
- [ ] T5 · S5 · Pending · Run isolated end-to-end acceptance and reconcile SDD.

## Log
- L1: “Please implement the plan.”
- L2: T1 backend partial. RED: missing credentials reached the service. GREEN: 3 contracts, 17 reporting, 12 engine tests and typechecks; independent checks confirmed signed claim behavior. Portal still sends demo headers; do not deploy until Bearer integration, scoped operational reads, HTTP proof, and review. Portal runner now includes all six render tests.
- L3: Portal uses directory login, in-memory Bearer token and account-specific view; removed demo role switch and fake report version. RED: sign-in screen test failed; GREEN: seven render tests and build. Independent static check passed; HTTP/browser login and authorization coverage remain pending. Submission stays disabled without a verified version.
- L4: T2 partial. New remittance validates FORMATO_01 checksum under the same IE/period; conflict recovery uses ON CONFLICT and a new SELECT instead of recursive retry/double-release. 18 reporting tests and typecheck passed; independent verifier found no deterministic defect. Isolated PostgreSQL concurrency, preview and report-version wiring in the portal still pending.
- L5: T2 version metadata and UI submission wired. Director sees checksum and generation date of saved Formato 01 scoped to own IE/period. No available report means no submission. Success reloads persisted receipt. RED missing endpoint; GREEN 20 reporting tests, 7 portal render tests, typecheck/build; independent scope check passed. Actual content preview, browser/HTTP integration and isolated PostgreSQL concurrency remain pending.
- L6: T2 exact saved CSV preview added. Signed, IE-scoped route, no-store, escaped text, version must match before remitting. RED missing method, GREEN 21 reporting and 7 portal tests, typecheck/build and scoped independent verification. PostgreSQL/HTTP/browser acceptance still pending.
- L7: B01/T1 partial. All /api/v1/reports routes require a verified actor; directors are restricted to their IE and unscoped lookups require UGEL staff. Export attribution comes from the token. Local HTTP test RED 200 without token, GREEN 401/403/200 and no-store; 22 reporting tests and typecheck. Independent verifier found legacy script incompatibility; I-5, I-9 and demo scripts now require a synthetic staff token. Bash syntax and missing-token check pass; no authenticated E2E run or native review.
- L-final (2026-11-30): superseded by specs/003-portal-operativo-r1 in the specification repository. Justification decisions with history, Formato 01 reconciliation and the role views were delivered on branch feat/operational-portal-r1 and accepted with scripts/verify-portal-r1.mjs on a fresh stack. This file is historical.
