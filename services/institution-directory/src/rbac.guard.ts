import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
  SetMetadata,
  Inject,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AuthService, type TokenPayload } from "./auth.service";

export const ROLES_KEY = "roles";
export const Roles = (...roles: string[]) => SetMetadata(ROLES_KEY, roles);

export const REQUIRE_IE_SCOPE_KEY = "require_ie_scope";
export const RequireIeScope = (paramName = "ieCodigo") => SetMetadata(REQUIRE_IE_SCOPE_KEY, paramName);

@Injectable()
export class RbacGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AuthService) private readonly authService: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const authHeader = request.headers["authorization"] as string | undefined;

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      await this.authService.recordAudit({
        action: request.method,
        resource: request.url,
        granted: false,
        reason: "missing_or_invalid_bearer_token",
      });
      throw new UnauthorizedException("Encabezado Authorization: Bearer <token> requerido");
    }

    const token = authHeader.slice(7).trim();
    let user: TokenPayload;
    try {
      user = this.authService.verifyToken(token);
    } catch (err: any) {
      await this.authService.recordAudit({
        action: request.method,
        resource: request.url,
        granted: false,
        reason: err.message ?? "invalid_token",
      });
      throw err;
    }

    request.user = user;

    // 1. Verificación de Roles requeridos
    const requiredRoles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (requiredRoles && requiredRoles.length > 0 && !requiredRoles.includes(user.rol)) {
      await this.authService.recordAudit({
        userId: user.sub,
        userEmail: user.email,
        rol: user.rol,
        action: request.method,
        resource: request.url,
        targetIe: user.ieScope,
        granted: false,
        reason: `role_${user.rol}_not_allowed`,
      });
      throw new ForbiddenException(`Rol ${user.rol} no autorizado para este recurso`);
    }

    // 2. Control Multi-Tenant estricto de IE (Esc-04)
    // El Director de IE-001 NO puede consultar ni alterar datos de IE-002
    const ieParamName = this.reflector.getAllAndOverride<string>(REQUIRE_IE_SCOPE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]) ?? "ieCodigo";

    const targetIe =
      request.params[ieParamName] ??
      request.params["ieId"] ??
      request.params["ieCodigo"] ??
      request.query["ieId"] ??
      request.body?.ieId ??
      request.body?.ieCodigo;

    if (targetIe) {
      // Especialista UGEL y Administrador tienen acceso global (todas las II.EE.)
      if (user.rol === "ADMINISTRADOR" || user.rol === "ESPECIALISTA_UGEL") {
        await this.authService.recordAudit({
          userId: user.sub,
          userEmail: user.email,
          rol: user.rol,
          action: request.method,
          resource: request.url,
          targetIe,
          granted: true,
          reason: "global_role_authorized",
        });
        return true;
      }

      // Si el rol es DIRECTOR_IE o RESPONSABLE_IE, sólo puede acceder a su propia IE
      if (user.rol === "DIRECTOR_IE" || user.rol === "RESPONSABLE_IE") {
        if (!user.ieScope || user.ieScope !== targetIe) {
          await this.authService.recordAudit({
            userId: user.sub,
            userEmail: user.email,
            rol: user.rol,
            action: request.method,
            resource: request.url,
            targetIe,
            granted: false,
            reason: "cross_ie_access_denied",
          });
          throw new ForbiddenException(
            `Acceso denegado (Esc-04): El usuario con alcance '${user.ieScope}' intentó acceder a la '${targetIe}'`,
          );
        }
      }
    }

    await this.authService.recordAudit({
      userId: user.sub,
      userEmail: user.email,
      rol: user.rol,
      action: request.method,
      resource: request.url,
      targetIe: targetIe ?? user.ieScope,
      granted: true,
      reason: "authorized",
    });

    return true;
  }
}
