import { afterEach, beforeEach, vi as testEnv } from "vitest";
beforeEach(() => testEnv.stubEnv("JWT_SECRET", "test-only-signing-key-not-for-deployment"));
afterEach(() => testEnv.unstubAllEnvs());
import { describe, it, expect } from "vitest";
import { AuthService, type TokenPayload } from "../src/auth.service";
import { RbacGuard } from "../src/rbac.guard";
import { Reflector } from "@nestjs/core";
import { ForbiddenException, UnauthorizedException } from "@nestjs/common";

process.env.JWT_SECRET = "test-jwt-secret-0123456789abcdef0123456789";

describe("RBAC and Multi-Tenant Security (Esc-04)", () => {
  const authService = new AuthService();

  it("should create and verify valid JWT token for Director", () => {
    const token = authService.createToken({
      id: 3,
      email: "director.ie001@ugel.gob.pe",
      nombre: "Director IE 001",
      rol: "DIRECTOR_IE",
      ie_scope: "IE-001",
    });

    expect(typeof token).toBe("string");
    const payload = authService.verifyToken(token);
    expect(payload.email).toBe("director.ie001@ugel.gob.pe");
    expect(payload.rol).toBe("DIRECTOR_IE");
    expect(payload.ieScope).toBe("IE-001");
  });

  it("should reject tampered or invalid token signature", () => {
    const token = authService.createToken({
      id: 1,
      email: "admin@ugel.gob.pe",
      nombre: "Admin",
      rol: "ADMINISTRADOR",
      ie_scope: null,
    });

    const parts = token.split(".");
    const tampered = `${parts[0]}.${parts[1]}.invalidsignature`;
    expect(() => authService.verifyToken(tampered)).toThrow(UnauthorizedException);
  });

  it("should enforce cross-IE barrier for Director (Esc-04: IE-001 director accessing IE-002)", async () => {
    const reflector = new Reflector();
    const guard = new RbacGuard(reflector, authService);

    const directorToken = authService.createToken({
      id: 3,
      email: "director.ie001@ugel.gob.pe",
      nombre: "Director IE 001",
      rol: "DIRECTOR_IE",
      ie_scope: "IE-001",
    });

    // Director intentando acceder a su propia IE -> PERMITIDO
    const allowedContext: any = {
      switchToHttp: () => ({
        getRequest: () => ({
          headers: { authorization: `Bearer ${directorToken}` },
          params: { ieCodigo: "IE-001" },
          query: {},
          method: "GET",
          url: "/api/v1/ie/IE-001/docentes",
        }),
      }),
      getHandler: () => () => {},
      getClass: () => class {},
    };

    const isAllowed = await guard.canActivate(allowedContext);
    expect(isAllowed).toBe(true);

    // Director de IE-001 intentando acceder a IE-002 -> DENEGADO (HTTP 403 Forbidden)
    const forbiddenContext: any = {
      switchToHttp: () => ({
        getRequest: () => ({
          headers: { authorization: `Bearer ${directorToken}` },
          params: { ieCodigo: "IE-002" },
          query: {},
          method: "GET",
          url: "/api/v1/ie/IE-002/docentes",
        }),
      }),
      getHandler: () => () => {},
      getClass: () => class {},
    };

    await expect(guard.canActivate(forbiddenContext)).rejects.toThrow(ForbiddenException);
  });

  it("should allow Especialista UGEL global access across all II.EE.", async () => {
    const reflector = new Reflector();
    const guard = new RbacGuard(reflector, authService);

    const especialistaToken = authService.createToken({
      id: 2,
      email: "especialista@ugel.gob.pe",
      nombre: "Especialista UGEL",
      rol: "ESPECIALISTA_UGEL",
      ie_scope: null,
    });

    for (const ie of ["IE-001", "IE-002", "IE-005"]) {
      const context: any = {
        switchToHttp: () => ({
          getRequest: () => ({
            headers: { authorization: `Bearer ${especialistaToken}` },
            params: { ieCodigo: ie },
            query: {},
            method: "GET",
            url: `/api/v1/ie/${ie}/docentes`,
          }),
        }),
        getHandler: () => () => {},
        getClass: () => class {},
      };

      const granted = await guard.canActivate(context);
      expect(granted).toBe(true);
    }
  });
});
