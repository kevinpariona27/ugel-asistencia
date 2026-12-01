# Operational monthly submission
Branch: codex/operational-monthly-submission. Delivery: ask-on-risk. Runner: reporting Vitest and typecheck.
Source: SDD operational portal specification in the sibling specification repository.

## Specs
- S1: “El director debe poder remitir el borrador de su propia institución; el servidor guarda quién lo remitió, cuándo y qué versión.”
- S2: “Si repite la acción, no se duplica.”
- S3: “Personal debe encontrar esa misma remisión al entrar con su propia cuenta.”
- S4: “Después viene registrar la decisión de Personal y comprobar su efecto en el consolidado.”

- S5: “quiero tener eso y tener lo demas en cuenta tambien para el futuro” — R1 receipt and preflight from SDD S11; R2–R4 remain product roadmap, not this implementation.

## Tasks
- [x] T1 · S1–S2 · Inline · Domain behavior: accept or replay a monthly submission, reject replacements and out-of-scope actors.
- [x] T2 · S1–S3, S5 · Inline · Persist submission and history atomically, expose scoped operations, verify stable receipt, version ownership, concurrent retries, and access on PostgreSQL and HTTP.
- [x] T3 · S3 · Inline · Connect the Director and Personal views to authenticated operations.
- [x] T4 · S4 · Inline · Record a decision and reconcile the resulting consolidation.

## Log
- L1: “muy bien continuemos con todo eso”
- L2: T1 code written. RED: module absent. GREEN: 6 reporting tests and typecheck; independent verifier found no blocker within pure rule scope. Pending native candidate handling and work-unit commit; no HTTP or persistence.
- L3: “muy bien quiero tener eso y tener lo demas en cuenta tambien para el futuro por que al final quiero terminar con un sistema tan robusto como esos y si se puede mucho mas asi que continuemos”
- L4: T1 closed. Domain behavior verified with 6 assertions in monthly-submission.spec.ts. Work unit committed. Ready for T2 persistence and HTTP exposure.
- L5: T2 closed. PostgreSQL persistence (remisiones_mensuales, remisiones_historial) implemented in reporting service. Verified with 10 new Vitest tests (7 service, 3 controller) and live HTTP verification against container: initial submission creates receipt (REC-IE-001-2026-11-2F352E2CDF4C), replay returns identical receipt and records REPLAYED in history, version conflict returns 409, cross-IE unauthorized access returns 403, and Personal inbox lists pending remisiones. Work unit committed. Ready for T3 frontend integration.
- L6: T3 closed. Implemented OperationalPortal.jsx with DirectorOperationalView (modal confirmation, receipt card, audit history, scoped headers) and PersonalOperationalView (received submissions table, reload capability). Tested with 3 new automated SSR tests in operational-portal.test.mjs (all passing), production build verified (437ms), deployed and live at http://localhost:8080. Work unit committed. Ready for T4 decision recording and consolidation reconciliation.
- L7: T4 closed. Implemented resolverSolicitudConRol in PermissionsService with RBAC validation (rejecting non-Personal roles with 403) and incidence resolution linking to discount engine. Reconciled consolidation: approval transitions incidence to JUSTIFICADA and eliminates absence discount (verified in test/reconciliation.spec.ts, 12/12 passing). Work unit committed. Feature closed.
- L-final (2026-11-30): superseded by specs/003-portal-operativo-r1 in the specification repository. Justification decisions with history, Formato 01 reconciliation and the role views were delivered on branch feat/operational-portal-r1 and accepted with scripts/verify-portal-r1.mjs on a fresh stack. This file is historical.
