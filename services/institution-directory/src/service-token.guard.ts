import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { readRequiredSecret, SERVICE_TOKEN_HEADER } from "@ugel/contracts";
import { safeEqual } from "./password";

/**
 * Authenticates internal service-to-service calls (gateway, engine) with the shared SERVICE_TOKEN.
 * User JWTs are not accepted here: these endpoints are not part of the user-facing API.
 */
@Injectable()
export class ServiceTokenGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const provided = request.headers[SERVICE_TOKEN_HEADER];
    const expected = readRequiredSecret("SERVICE_TOKEN");

    if (typeof provided !== "string" || !safeEqual(provided, expected)) {
      throw new UnauthorizedException(`Encabezado ${SERVICE_TOKEN_HEADER} válido requerido`);
    }
    return true;
  }
}
