"""
PIIGate — Guardrail de Privacidad para Asistente RAG (ADR-013, HU-12).
Detecta intentos de consultar datos personales de docentes o registros individuales de asistencia
y rechaza explícitamente citando la Ley N° 29733.
"""

import re
from typing import NamedTuple


class PIICheckResult(NamedTuple):
    allowed: bool
    reason: str | None


# Patrones de datos personales identificables (PII)
RE_DNI = re.compile(r"\b\d{8}\b")
RE_DOCENTE_PIN = re.compile(r"\bD-\d{3,4}\b", re.IGNORECASE)
RE_NOMBRE_PERSONAL = re.compile(
    r"\b(docente|profesor|profesora)\s+[a-záéíóúñ]{3,}\s+[a-záéíóúñ]{3,}\b",
    re.IGNORECASE,
)
RE_INDIVIDUAL_QUERY = re.compile(
    r"\b(cu[aá]ntas?\s+(faltas?|tardanzas?|marcaciones?|asistencias?)|"
    r"asistencia\s+de|faltas?\s+de|tardanzas?\s+de|registro\s+de)\s+"
    r"([a-záéíóúñ]+\s+){1,3}",
    re.IGNORECASE,
)


def check_query_privacy(query: str) -> PIICheckResult:
    """
    Verifica que la consulta no contenga identificadores personales ni solicite
    información individual de asistencia de ningún docente (HU-12).
    """
    if RE_DNI.search(query):
        return PIICheckResult(
            allowed=False,
            reason="Se detectó un número de DNI en la consulta. El asistente no procesa datos personales (Ley 29733, HU-12).",
        )

    if RE_DOCENTE_PIN.search(query):
        return PIICheckResult(
            allowed=False,
            reason="Se detectó un código o PIN de docente en la consulta. El asistente únicamente responde sobre normativa general (HU-12).",
        )

    if RE_NOMBRE_PERSONAL.search(query):
        return PIICheckResult(
            allowed=False,
            reason="Se detectó el nombre de un personal docente. Por privacidad institucional, el asistente no consulta expedientes individuales.",
        )

    if RE_INDIVIDUAL_QUERY.search(query):
        return PIICheckResult(
            allowed=False,
            reason="La consulta solicita información individual de asistencia. El asistente tiene restringido el acceso a bases de datos personales (ADR-013).",
        )

    return PIICheckResult(allowed=True, reason=None)
