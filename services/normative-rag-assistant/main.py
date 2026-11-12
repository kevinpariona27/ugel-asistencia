# normative-rag-assistant — skeleton I-1 (stub)
# Implementación completa (Ollama local, modo degradado, PIIGate): I-7 — ADR-013.
from fastapi import FastAPI

app = FastAPI(title="normative-rag-assistant", version="0.1.0-skeleton")


@app.get("/health")
def health():
    return {"service": "normative-rag-assistant", "status": "ok", "mode": "skeleton"}


@app.post("/api/v1/ask")
def ask(question: dict):
    # Stub del walking skeleton: la logica RAG completa llega en I-7.
    return {
        "mode": "skeleton",
        "answer": None,
        "citations": [],
        "detail": "Implementacion completa en I-7 (ADR-013): indice pgvector solo normativa, LLM local, modo degradado.",
        "question": question,
    }
