import { readActor, type Actor, type Role } from "./operational-actor";

/**
 * Resources of the RBAC matrix (spec repo: diseño-de-software/diseño-interno/institution-directory.md).
 * OPERACION covers replica status, test hooks, cache and alert endpoints (ADMINISTRADOR only, specs/002).
 * REPLICA_LEER / REPLICA_SINCRONIZAR open the engine replica roster and its sync to UGEL staff and
 * to the director of the IE (user decision 2026-11-30, operational portal B01).
 */
export type Resource =
  | "DASHBOARD_UGEL"
  | "DASHBOARD_IE"
  | "MARCACIONES"
  | "REPORTES"
  | "PERMISOS_CREAR"
  | "PERMISOS_APROBAR"
  | "JUSTIFICACIONES_VER"
  | "JUSTIFICACIONES_CREAR"
  | "IMPORTACION"
  | "CATALOGOS_LEER"
  | "CATALOGOS_ESCRIBIR"
  | "CONSENTIMIENTOS_VER"
  | "CONSENTIMIENTOS_GESTIONAR"
  | "REGLAS"
  | "AUDITORIA"
  | "REPLICA_LEER"
  | "REPLICA_SINCRONIZAR"
  | "OPERACION"
  | "MIS_MARCACIONES"
  | "MIS_JUSTIFICACIONES";

/** "ALL" = any IE; "OWN" = only the actor's IE. Missing role = denied. */
type Scope = "ALL" | "OWN";

const G = "ALL" as const;
const O = "OWN" as const;

/**
 * DOCENTE never gets an IE-wide row. Its "solo propias" access (specs/006) uses dedicated resources whose
 * handlers take the teacher code from the token. Consent management follows RF-17/HU-16 (director of own IE included).
 */
const MATRIX: Record<Resource, Partial<Record<Role, Scope>>> = {
  DASHBOARD_UGEL: { ESPECIALISTA_UGEL: G, ADMINISTRADOR: G },
  DASHBOARD_IE: { ESPECIALISTA_UGEL: G, DIRECTOR_IE: O, RESPONSABLE_IE: O, ADMINISTRADOR: G },
  MARCACIONES: { ESPECIALISTA_UGEL: G, DIRECTOR_IE: O, ADMINISTRADOR: G },
  REPORTES: { ESPECIALISTA_UGEL: G, DIRECTOR_IE: O, ADMINISTRADOR: G },
  PERMISOS_CREAR: { ESPECIALISTA_UGEL: G, DIRECTOR_IE: O, ADMINISTRADOR: G },
  PERMISOS_APROBAR: { ESPECIALISTA_UGEL: G, ADMINISTRADOR: G },
  JUSTIFICACIONES_VER: { ESPECIALISTA_UGEL: G, DIRECTOR_IE: O, ADMINISTRADOR: G },
  JUSTIFICACIONES_CREAR: { ADMINISTRADOR: G },
  IMPORTACION: { ESPECIALISTA_UGEL: G, DIRECTOR_IE: O, RESPONSABLE_IE: O, ADMINISTRADOR: G },
  CATALOGOS_LEER: { ESPECIALISTA_UGEL: G, DIRECTOR_IE: O, RESPONSABLE_IE: O, ADMINISTRADOR: G },
  CATALOGOS_ESCRIBIR: { ADMINISTRADOR: G },
  CONSENTIMIENTOS_VER: { ESPECIALISTA_UGEL: G, DIRECTOR_IE: O, ADMINISTRADOR: G },
  CONSENTIMIENTOS_GESTIONAR: { ESPECIALISTA_UGEL: G, DIRECTOR_IE: O, ADMINISTRADOR: G },
  REGLAS: { ESPECIALISTA_UGEL: G, DIRECTOR_IE: O, ADMINISTRADOR: G },
  AUDITORIA: { ESPECIALISTA_UGEL: G, DIRECTOR_IE: O, ADMINISTRADOR: G },
  REPLICA_LEER: { ESPECIALISTA_UGEL: G, DIRECTOR_IE: O, ADMINISTRADOR: G },
  REPLICA_SINCRONIZAR: { ESPECIALISTA_UGEL: G, ADMINISTRADOR: G },
  OPERACION: { ADMINISTRADOR: G },
  MIS_MARCACIONES: { DOCENTE: O },
  MIS_JUSTIFICACIONES: { DOCENTE: O },
};

export type AuthorizationResult =
  | { status: 200; actor: Actor }
  | { status: 401 }
  | { status: 403; actor: Actor };

/**
 * Decides one request: 401 without a valid token, 403 outside role or IE, 200 otherwise.
 * `ieId` is the IE the request targets; null/undefined means a lookup across IEs,
 * which only UGEL-wide roles may perform.
 */
export function authorize(authorization: unknown, resource: Resource, ieId?: string | null): AuthorizationResult {
  const actor = readActor(authorization);
  if (!actor) return { status: 401 };
  const scope = MATRIX[resource][actor.role];
  if (!scope) return { status: 403, actor };
  if (scope === "ALL") return { status: 200, actor };
  return ieId != null && ieId === actor.institution ? { status: 200, actor } : { status: 403, actor };
}
