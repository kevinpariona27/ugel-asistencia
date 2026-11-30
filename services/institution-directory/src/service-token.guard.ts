import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { readRequiredSecret, SERVICE_TOKEN_HEADER } from "@ugel/contracts";
import { safeEqual } from "./password";

/** Environment variable holding the credential for a single internal caller. */
export type ServiceTokenName = "CONSENT_SERVICE_TOKEN" | "REPLICA_SERVICE_TOKEN" | "DEVICE_SERVICE_TOKEN";

function checkServiceToken(context: ExecutionContext, name: ServiceTokenName): true {
  const request = context.switchToHttp().getRequest();
  const provided = request.headers[SERVICE_TOKEN_HEADER];
  const expected = readRequiredSecret(name);
  if (typeof provided !== "string" || !safeEqual(provided, expected)) {
    throw new UnauthorizedException(`Encabezado ${SERVICE_TOKEN_HEADER} válido requerido`);
  }
  return true;
}

/**
 * Authenticates the biometric gateway's consent lookups with CONSENT_SERVICE_TOKEN only.
 * User JWTs and the replica token are not accepted here.
 */
@Injectable()
export class ConsentServiceTokenGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    return checkServiceToken(context, "CONSENT_SERVICE_TOKEN");
  }
}

/**
 * Authenticates the attendance engine's replica export with REPLICA_SERVICE_TOKEN only.
 * User JWTs and the consent token are not accepted here.
 */
@Injectable()
export class ReplicaServiceTokenGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    return checkServiceToken(context, "REPLICA_SERVICE_TOKEN");
  }
}

/**
 * Authenticates the gateway's device catalog export with DEVICE_SERVICE_TOKEN only.
 * User JWTs, the consent token and the replica token are not accepted here.
 */
@Injectable()
export class DeviceServiceTokenGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    return checkServiceToken(context, "DEVICE_SERVICE_TOKEN");
  }
}
