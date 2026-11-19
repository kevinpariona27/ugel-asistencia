"""
normative-rag-assistant — Asistente RAG Normativo (ADR-013, RF-20, HU-12).
Cumple:
1. PIIGate estricto (bloqueo de DNI, nombres y datos de asistencia según Ley 29733).
2. Modo degradado determinista sin alucinaciones (citas exactas de R.S.G. 326-2017 y Ley 29944).
3. Cero persistencia de consultas (procesamiento puramente en memoria).
"""

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from pii_gate import check_query_privacy
from retriever import NormativeRetriever
from corpus import NORMATIVE_CORPUS

app = FastAPI(
    title="normative-rag-assistant",
    version="1.0.0",
    description="Asistente normativo institucional para UGEL Huamanga (ADR-013, RF-20)",
)

retriever = NormativeRetriever(NORMATIVE_CORPUS)


class AskRequest(BaseModel):
    question: str = Field(..., min_length=3, max_length=500, description="Consulta sobre normativa de asistencia")


@app.get("/health")
def health():
    return {
        "service": "normative-rag-assistant",
        "status": "ok",
        "mode": "degradado",
        "corpus_chunks": len(NORMATIVE_CORPUS),
        "pii_gate": "active",
    }


@app.get("/api/v1/corpus/stats")
def corpus_stats():
    docs = sorted(list({c["documento"] for c in NORMATIVE_CORPUS}))
    return {
        "total_chunks": len(NORMATIVE_CORPUS),
        "documentos_indexados": docs,
        "pii_protection": "Ley N° 29733 (HU-12)",
        "zero_persistence": True,
        "mode": "degradado_determinista",
    }


@app.post("/api/v1/ask")
def ask(payload: AskRequest):
    query = payload.question.strip()

    # 1. Gate de Privacidad (PIIGate — Ley 29733 / HU-12)
    pii_check = check_query_privacy(query)
    if not pii_check.allowed:
        return {
            "status": "REJECTED_PII",
            "mode": "pii_gate",
            "answer": None,
            "message": pii_check.reason,
            "citations": [],
            "norma_aplicable": "Ley N° 29733 de Protección de Datos Personales (HU-12)",
        }

    # 2. Búsqueda y recuperación normativa en Modo Degradado (ADR-013)
    response = retriever.answer_query(query)

    # 3. Cero persistencia: no se guarda query ni respuesta en BD ni archivo (ADR-013)
    return response
