import { ForbiddenException, UnauthorizedException } from "@nestjs/common";
import {
  authorize, buildAccessAudit, enqueueAccessAudit, recordAccessAudit,
  type AccessAuditRequest, type Actor, type Resource,
} from "@ugel/contracts";
import { getPool } from "./db";

export interface AccessRequest extends AccessAuditRequest {
  headers?: { authorization?: string };
}

/**
 * Single authorization entry for this service: 401 without a valid token, 403 outside the RBAC matrix.
 * Denials are always audited; granted reads of marking data are queued for a batched audit when `auditGranted` is set
 * (SR-9, RF-18). Audit failures never change the response.
 */
export async function enforce(
  request: AccessRequest,
  resource: Resource,
  ie: unknown,
  options: { auditGranted?: boolean } = {},
): Promise<Actor> {
  const target = typeof ie === "string" && ie.trim() ? ie : null;
  const result = authorize(request.headers?.authorization, resource, target);
  if (result.status !== 200) {
    await recordAccessAudit(getPool, buildAccessAudit(result, request, resource, target));
    if (result.status === 401) throw new UnauthorizedException("Sesión requerida");
    throw new ForbiddenException("La operación no está permitida para su rol o institución.");
  }
  // Granted reads are queued and written in batches, off the response path (QA-04).
  if (options.auditGranted) enqueueAccessAudit(getPool, buildAccessAudit(result, request, resource, target));
  return result.actor;
}
