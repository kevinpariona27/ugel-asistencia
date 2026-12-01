import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BadRequestException, ConflictException, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { scryptSync } from "node:crypto";
import { readActor } from "@ugel/contracts";

// specs/006 SR-1/SR-2: a DOCENTE account signs in only when linked to an active teacher of its IE.
const SECRET = "test-only-signing-key-not-for-deployment-0123";
beforeEach(() => vi.stubEnv("JWT_SECRET", SECRET));
afterEach(() => vi.unstubAllEnvs());

const { state } = vi.hoisted(() => ({ state: { user: null as any, docente: null as any, sql: [] as Array<[string, unknown[]]>, uniqueViolation: false } }));
const query = async (sql: string, params: unknown[] = []) => {
  state.sql.push([sql, params]);
  if (/FROM usuarios/.test(sql) && /lower\(u?\.?email\)/.test(sql)) return { rows: state.user ? [state.user] : [] };
  if (/^\s*SELECT id, rol, ie_scope FROM usuarios/.test(sql)) return { rows: state.user ? [state.user] : [] };
  if (/FROM docentes WHERE codigo/.test(sql)) return { rows: state.docente ? [state.docente] : [] };
  if (/^\s*UPDATE usuarios SET docente_codigo/.test(sql)) {
    if (state.uniqueViolation) throw Object.assign(new Error("duplicate"), { code: "23505" });
    return { rows: [{ id: state.user.id, email: state.user.email, rol: state.user.rol, ie_scope: state.user.ie_scope, docente_codigo: params[0] }] };
  }
  return { rows: [] };
};
vi.mock("../src/db", () => ({ getPool: () => ({ query, connect: async () => ({ query, release() {} }) }) }));

import { AuthService } from "../src/auth.service";
import { linkTeacherAccount } from "../src/teacher-link";

const password = "synthetic-password-for-test";
const salt = Buffer.alloc(16, 7);
const passwordHash = ["scrypt", salt.toString("base64url"), scryptSync(password, salt, 64).toString("base64url")].join("$");
const teacherAccount = (overrides: Record<string, unknown> = {}) => ({
  id: 5, email: "docente.d001@example.test", nombre: "Docente 01", rol: "DOCENTE", ie_scope: "IE-001",
  password_hash: passwordHash, docente_codigo: "D-001", docente_estado: "ACTIVO", docente_ie: "IE-001", ...overrides,
});
const audits = () => state.sql.filter(([sql]) => /INSERT INTO auditoria_accesos/.test(sql)).map(([, params]) => params);

describe("DOCENTE sign-in (SR-2)", () => {
  beforeEach(() => { state.sql = []; state.user = null; });

  it("issues a token that carries the linked teacher code", async () => {
    state.user = teacherAccount();
    const { token, user } = await new AuthService().login(state.user.email, password);
    expect(user).toMatchObject({ rol: "DOCENTE", docente_codigo: "D-001" });
    expect(readActor(`Bearer ${token}`)).toEqual({ id: "5", role: "DOCENTE", institution: "IE-001", teacher: "D-001" });
  });

  it.each([
    ["without a link", { docente_codigo: null, docente_estado: null, docente_ie: null }],
    ["linked to an inactive teacher", { docente_estado: "CESADO" }],
    ["linked to a teacher of another IE", { docente_ie: "IE-002" }],
  ])("refuses a DOCENTE account %s with the generic 401 and an audit reason", async (_label, overrides) => {
    state.user = teacherAccount(overrides);
    await expect(new AuthService().login(state.user.email, password)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(audits().some((params) => params.includes("teacher_link_missing"))).toBe(true);
  });

  it("never puts a teacher code in other roles' tokens", async () => {
    state.user = teacherAccount({ rol: "DIRECTOR_IE", docente_codigo: "D-001" });
    const { token } = await new AuthService().login(state.user.email, password);
    const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    expect(claims.docente).toBeNull();
    expect(readActor(`Bearer ${token}`)).toEqual({ id: "5", role: "DIRECTOR_IE", institution: "IE-001" });
  });
});

describe("linkTeacherAccount (SR-1)", () => {
  const pool = { query } as any;
  beforeEach(() => {
    state.sql = [];
    state.user = { id: 5, email: "docente@example.test", rol: "DOCENTE", ie_scope: "IE-001" };
    state.docente = { ie_codigo: "IE-001", estado: "ACTIVO" };
    state.uniqueViolation = false;
  });
  const updates = () => state.sql.filter(([sql]) => /^\s*UPDATE/.test(sql));

  it("links an active teacher of the same IE and allows unlinking", async () => {
    await expect(linkTeacherAccount(pool, "5", "D-001")).resolves.toMatchObject({ id: 5, docente_codigo: "D-001" });
    await expect(linkTeacherAccount(pool, "5", null)).resolves.toMatchObject({ docente_codigo: null });
  });

  it.each([["0", "D-001"], ["abc", "D-001"], ["5", "D 001;"], ["5", 7]])("rejects id %j / code %j with 400 before any write", async (id, code) => {
    await expect(linkTeacherAccount(pool, id, code)).rejects.toBeInstanceOf(BadRequestException);
    expect(updates()).toEqual([]);
  });

  it("returns 404 for an unknown account or teacher", async () => {
    state.user = null;
    await expect(linkTeacherAccount(pool, "5", "D-001")).rejects.toBeInstanceOf(NotFoundException);
    state.user = { id: 5, rol: "DOCENTE", ie_scope: "IE-001" };
    state.docente = null;
    await expect(linkTeacherAccount(pool, "5", "D-404")).rejects.toBeInstanceOf(NotFoundException);
    expect(updates()).toEqual([]);
  });

  it.each([
    ["a non-DOCENTE account", () => { state.user.rol = "DIRECTOR_IE"; }],
    ["an inactive teacher", () => { state.docente.estado = "CESADO"; }],
    ["a teacher of another IE", () => { state.docente.ie_codigo = "IE-002"; }],
  ])("returns 409 without writes for %s", async (_label, arrange) => {
    arrange();
    await expect(linkTeacherAccount(pool, "5", "D-001")).rejects.toBeInstanceOf(ConflictException);
    expect(updates()).toEqual([]);
  });

  it("returns 409 when the teacher already has another account", async () => {
    state.uniqueViolation = true;
    await expect(linkTeacherAccount(pool, "5", "D-001")).rejects.toBeInstanceOf(ConflictException);
  });
});
