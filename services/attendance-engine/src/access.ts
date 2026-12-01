import { BadRequestException, ForbiddenException, UnauthorizedException } from "@nestjs/common";
import {
  authorize, buildAccessAudit, enqueueAccessAudit, readActor, recordAccessAudit,
  type Actor, type AccessAuditRequest, type Resource,
} from "@ugel/contracts";
import { getPool } from "./db";

export interface AccessRequest extends AccessAuditRequest {
  headers?: { authorization?: string };
}

/**
 * Single authorization entry for this service: 401 without a valid token, 403 outside the RBAC
 * matrix, 400 when the target IE is required but invalid. Denials are always audited; granted reads
 * of marking data are queued for a batched audit when `auditGranted` is set (SR-9, RF-18). Audit failures never change the response.
 */
export async function enforce(
  request: AccessRequest,
  resource: Resource,
  ie: unknown,
  options: { requireIe?: boolean; auditGranted?: boolean } = {},
): Promise<Actor> {
  const validIe = typeof ie === "string" && ie.trim() ? ie : null;
  const token = request.headers?.authorization;
  // Without a valid IE a scoped role is probed against its own IE, so role denials still win over the 400.
  const probe = validIe ?? (options.requireIe ? readActor(token)?.institution ?? null : null);
  const result = authorize(token, resource, probe);
  const target = validIe ?? null;
  if (result.status !== 200) {
    await recordAccessAudit(getPool, buildAccessAudit(result, request, resource, target));
    if (result.status === 401) throw new UnauthorizedException("Sesión requerida");
    throw new ForbiddenException("La operación no está permitida para su rol o institución.");
  }
  if (options.requireIe && !validIe) throw new BadRequestException("Se requiere una institución válida.");
  // Granted reads are queued and written in batches, off the response path (QA-04).
  if (options.auditGranted) enqueueAccessAudit(getPool, buildAccessAudit(result, request, resource, target));
  return result.actor;
}
