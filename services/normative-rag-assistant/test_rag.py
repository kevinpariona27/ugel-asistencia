"""
Tests unitarios del Asistente Normativo RAG (ADR-013, RF-20, HU-12).
"""

from pii_gate import check_query_privacy
from retriever import NormativeRetriever
from corpus import NORMATIVE_CORPUS


def test_pii_gate_rejects_dni():
    res = check_query_privacy("Deseo saber si el docente con DNI 40000001 tiene faltas")
    assert res.allowed is False
    assert "DNI" in res.reason


def test_pii_gate_rejects_docente_pin():
    res = check_query_privacy("Consulta de tardanzas del profesor D-001 en noviembre")
    assert res.allowed is False
    assert "código" in res.reason or "PIN" in res.reason


def test_pii_gate_rejects_personal_query():
    res = check_query_privacy("Cuántas faltas tiene el docente Juan Perez en la IE-001?")
    assert res.allowed is False


def test_pii_gate_allows_general_normative_query():
    res = check_query_privacy("Cuál es el plazo para justificar una inasistencia o falla de reloj?")
    assert res.allowed is True
    assert res.reason is None


def test_retriever_answers_tolerance():
    retriever = NormativeRetriever(NORMATIVE_CORPUS)
    res = retriever.answer_query("cuál es el tiempo de tolerancia para el ingreso docente?")
    assert res["status"] == "OK"
    assert res["mode"] == "degradado"
    assert len(res["citations"]) > 0

    first = res["citations"][0]
    assert first["documento"] == "R.S.G. N° 326-2017-MINEDU"
    assert "5.2" in first["articulo"] or "Tolerancia" in first["titulo"]


def test_retriever_answers_justification_window():
    retriever = NormativeRetriever(NORMATIVE_CORPUS)
    res = retriever.answer_query("cuánto tiempo tengo para justificar una omisión de marcación?")
    assert res["status"] == "OK"
    assert "24 horas" in res["answer"]
    citations = res["citations"]
    assert any("6.1" in c["articulo"] for c in citations)


def test_retriever_answers_huelga_diferenciada():
    retriever = NormativeRetriever(NORMATIVE_CORPUS)
    res = retriever.answer_query("cómo se descuentan los días de huelga y paralizaciones?")
    assert res["status"] == "OK"
    assert "huelga" in res["answer"].lower() or "paralizaciones" in res["answer"].lower()


def test_retriever_rejects_out_of_scope():
    retriever = NormativeRetriever(NORMATIVE_CORPUS)
    res = retriever.answer_query("cuál es la capital de Italia y su población?")
    assert res["status"] == "NOT_FOUND"
    assert "No encontrada" in res["answer"]
    assert res["citations"] == []


if __name__ == "__main__":
    # Ejecución simple para pytest o python directo
    test_pii_gate_rejects_dni()
    test_pii_gate_rejects_docente_pin()
    test_pii_gate_rejects_personal_query()
    test_pii_gate_allows_general_normative_query()
    test_retriever_answers_tolerance()
    test_retriever_answers_justification_window()
    test_retriever_answers_huelga_diferenciada()
    test_retriever_rejects_out_of_scope()
    print("Todos los tests de RAG pasaron exitosamente.")
