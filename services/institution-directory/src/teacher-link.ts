import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import type { Pool } from "pg";

const TEACHER_CODE = /^[A-Za-z0-9-]{1,32}$/;

/**
 * specs/006 SR-1: links a DOCENTE account to exactly one active teacher of the same IE, or unlinks it
 * with `null`. A teacher has at most one account (unique index on usuarios.docente_codigo).
 */
export async function linkTeacherAccount(pool: Pick<Pool, "query">, userId: unknown, teacherCode: unknown) {
  const id = typeof userId === "string" && /^[1-9]\d{0,9}$/.test(userId) ? Number(userId) : NaN;
  if (!Number.isSafeInteger(id)) throw new BadRequestException("Identificador de cuenta inválido.");
  if (teacherCode !== null && (typeof teacherCode !== "string" || !TEACHER_CODE.test(teacherCode))) {
    throw new BadRequestException("docenteCodigo debe ser un código de docente o null.");
  }

  const account = (await pool.query(`SELECT id, rol, ie_scope FROM usuarios WHERE id = $1`, [id])).rows[0];
  if (!account) throw new NotFoundException("La cuenta no existe.");
  if (account.rol !== "DOCENTE") throw new ConflictException("Solo una cuenta con rol DOCENTE se vincula a un docente.");

  if (teacherCode !== null) {
    const teacher = (await pool.query(`SELECT ie_codigo, estado FROM docentes WHERE codigo = $1`, [teacherCode])).rows[0];
    if (!teacher) throw new NotFoundException("El docente no existe en el catálogo.");
    if (teacher.estado !== "ACTIVO") throw new ConflictException("El docente no está activo.");
    if (teacher.ie_codigo !== account.ie_scope) throw new ConflictException("El docente pertenece a otra institución.");
  }

  try {
    const { rows } = await pool.query(
      `UPDATE usuarios SET docente_codigo = $1 WHERE id = $2 RETURNING id, email, rol, ie_scope, docente_codigo`,
      [teacherCode, id],
    );
    return rows[0];
  } catch (err) {
    if ((err as { code?: string }).code === "23505") {
      throw new ConflictException("Ese docente ya está vinculado a otra cuenta.");
    }
    throw err;
  }
}
