"""
Corpus Normativo Institucional — UGEL Huamanga (ADR-013).
EXCLUSIVAMENTE normativa pública: R.S.G. N° 326-2017-MINEDU, Ley N° 29944, Ley N° 29733.
PROHIBIDA la inclusión de datos personales de asistencia en este corpus (HU-12).
"""

from typing import TypedDict


class NormativeChunk(TypedDict):
    id: str
    documento: str
    norma_completa: str
    articulo: str
    titulo: str
    contenido: str
    pagina: int
    palabras_clave: list[str]


NORMATIVE_CORPUS: list[NormativeChunk] = [
    {
        "id": "RSG-326-ART-05-1",
        "documento": "R.S.G. N° 326-2017-MINEDU",
        "norma_completa": "Resolución de Secretaría General N° 326-2017-MINEDU: Norma técnica para el control de asistencia y permanencia del personal en las II.EE. públicas",
        "articulo": "Artículo 5.1",
        "titulo": "Jornada de Trabajo Ordinaria",
        "contenido": "La jornada ordinaria de trabajo del personal docente en las instituciones educativas públicas se cumple en turnos de mañana o tarde, conforme a 30 horas pedagógicas o 40 horas cronológicas según la modalidad y nivel educativo.",
        "pagina": 6,
        "palabras_clave": ["jornada", "horas", "turno", "docente", "horario", "tiempo"],
    },
    {
        "id": "RSG-326-ART-05-2",
        "documento": "R.S.G. N° 326-2017-MINEDU",
        "norma_completa": "Resolución de Secretaría General N° 326-2017-MINEDU",
        "articulo": "Artículo 5.2",
        "titulo": "Tolerancia de Ingreso",
        "contenido": "Se establece un periodo de tolerancia de hasta quince (15) minutos posteriores a la hora de ingreso oficial. Las marcaciones registradas dentro de este lapso son consideradas puntuales y no generan descuento en planilla ni demérito.",
        "pagina": 7,
        "palabras_clave": ["tolerancia", "minutos", "ingreso", "puntual", "puntualidad", "descuento"],
    },
    {
        "id": "RSG-326-ART-05-3",
        "documento": "R.S.G. N° 326-2017-MINEDU",
        "norma_completa": "Resolución de Secretaría General N° 326-2017-MINEDU",
        "articulo": "Artículo 5.3",
        "titulo": "Cómputo de Tardanzas",
        "contenido": "El ingreso comprendido entre el minuto 16 y el minuto 60 posterior a la hora límite de ingreso es calificado como tardanza. Los minutos de tardanza son acumulables durante el mes y se liquidan para descuento en planilla.",
        "pagina": 7,
        "palabras_clave": ["tardanza", "minutos", "computo", "acumulable", "planilla", "descuento"],
    },
    {
        "id": "RSG-326-ART-05-4",
        "documento": "R.S.G. N° 326-2017-MINEDU",
        "norma_completa": "Resolución de Secretaría General N° 326-2017-MINEDU",
        "articulo": "Artículo 5.4",
        "titulo": "Tardanza Reiterada e Inasistencia Injustificada",
        "contenido": "El ingreso posterior a los sesenta (60) minutos de la hora establecida de inicio de la jornada laboral se considera inasistencia injustificada de media jornada o jornada completa, impidiendo el cómputo de la asistencia ordinaria.",
        "pagina": 8,
        "palabras_clave": ["tardanza", "sesenta", "60", "falta", "inasistencia", "injustificada"],
    },
    {
        "id": "RSG-326-ART-06-1",
        "documento": "R.S.G. N° 326-2017-MINEDU",
        "norma_completa": "Resolución de Secretaría General N° 326-2017-MINEDU",
        "articulo": "Artículo 6.1",
        "titulo": "Justificación de Omisión de Marcación",
        "contenido": "El personal que por falla técnica comprobada del dispositivo biométrico, corte de energía o comisión de servicios debidamente autorizada omita registrar su marcación, tiene un plazo perentorio de 24 horas hábiles para presentar la justificación documentada ante la dirección de la IE.",
        "pagina": 9,
        "palabras_clave": ["justificacion", "omision", "marcacion", "plazo", "24 horas", "biometrico", "falla"],
    },
    {
        "id": "RSG-326-ART-07-1",
        "documento": "R.S.G. N° 326-2017-MINEDU",
        "norma_completa": "Resolución de Secretaría General N° 326-2017-MINEDU",
        "articulo": "Artículo 7.1",
        "titulo": "Cálculo de Descuentos por Inasistencias",
        "contenido": "El descuento por inasistencia injustificada se calcula tomando como base la remuneración mensual del docente dividida entre 30 días calendario (cuota diaria = RIM / 30). Las horas de permiso sin goce se calculan sobre la cuota hora respectiva.",
        "pagina": 11,
        "palabras_clave": ["descuento", "calculo", "cuota diaria", "30 dias", "remuneracion", "planilla"],
    },
    {
        "id": "RSG-326-ART-08-2",
        "documento": "R.S.G. N° 326-2017-MINEDU",
        "norma_completa": "Resolución de Secretaría General N° 326-2017-MINEDU",
        "articulo": "Artículo 8.2",
        "titulo": "Huelga y Paralización Diferenciada",
        "contenido": "Los días no laborados por motivos de paralizaciones o huelgas declaradas improcedentes o ilegales por la autoridad competente se reportan de forma diferenciada en el Formato 02 (Anexo 04), aplicándose el descuento diario correspondiente sin afectar la calificación de tardanza.",
        "pagina": 13,
        "palabras_clave": ["huelga", "paralizacion", "diferenciada", "formato 02", "anexo 04", "descuento"],
    },
    {
        "id": "RSG-326-ANEXOS-03-04",
        "documento": "R.S.G. N° 326-2017-MINEDU",
        "norma_completa": "Resolución de Secretaría General N° 326-2017-MINEDU",
        "articulo": "Anexos 03 y 04",
        "titulo": "Formatos 01 y 02 de Remisión Mensual a UGEL",
        "contenido": "El director de la institución educativa remite a la UGEL Huamanga el Formato 01 (Anexo 03: Reporte de asistencia y permanencia) y el Formato 02 (Anexo 04: Reporte consolidado de descuentos) dentro de los primeros tres (3) días hábiles del mes siguiente.",
        "pagina": 15,
        "palabras_clave": ["anexo 03", "anexo 04", "formato 01", "formato 02", "remision", "plazo", "3 dias habiles"],
    },
    {
        "id": "LEY-29944-ART-40",
        "documento": "Ley N° 29944",
        "norma_completa": "Ley N° 29944 de Reforma Magisterial",
        "articulo": "Artículo 40",
        "titulo": "Deberes del Profesor",
        "contenido": "Es deber del profesor cumplir con la asistencia y puntualidad debida en su centro de trabajo, respetando la jornada laboral asignada y registrando su permanencia conforme a los mecanismos de control establecidos por la autoridad educativa.",
        "pagina": 18,
        "palabras_clave": ["deberes", "profesor", "asistencia", "puntualidad", "reforma magisterial"],
    },
    {
        "id": "LEY-29944-ART-71",
        "documento": "Ley N° 29944",
        "norma_completa": "Ley N° 29944 de Reforma Magisterial",
        "articulo": "Artículo 71",
        "titulo": "Licencias con Goce de Remuneraciones",
        "contenido": "El docente tiene derecho a licencia con goce de remuneración por incapacidad temporal (enfermedad), maternidad, paternidad, fallecimiento de cónyuge o parientes directos, y por capacitación oficial promovida por el Ministerio de Educación.",
        "pagina": 25,
        "palabras_clave": ["licencia", "goce", "enfermedad", "maternidad", "fallecimiento", "capacitacion"],
    },
    {
        "id": "LEY-29733-ART-13",
        "documento": "Ley N° 29733",
        "norma_completa": "Ley N° 29733 de Protección de Datos Personales",
        "articulo": "Artículo 13",
        "titulo": "Consentimiento para Tratamiento de Datos Biométricos",
        "contenido": "El tratamiento de datos personales y sensibles, incluidos los patrones biométricos (huella dactilar y reconocimiento facial), requiere el consentimiento previo, informado, expreso e inequívoco del titular, el cual puede ser revocado en cualquier momento sin efectos retroactivos.",
        "pagina": 5,
        "palabras_clave": ["consentimiento", "datos personales", "biometrico", "huella", "facial", "revocacion"],
    },
]
