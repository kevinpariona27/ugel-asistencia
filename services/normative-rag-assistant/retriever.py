"""
Motor de Búsqueda y Recuperación Normativa con Citas Verificadas (ADR-013).
Operación en Modo Degradado Determinista (sin alucinaciones cuando no hay LLM externo).
"""

import re
import unicodedata
from typing import Any
from corpus import NORMATIVE_CORPUS, NormativeChunk

STOPWORDS = {
    "el", "la", "los", "las", "un", "una", "unos", "unas", "de", "del", "a", "al",
    "en", "por", "para", "con", "sin", "sobre", "que", "cual", "cuales", "como",
    "cuando", "donde", "es", "son", "se", "un", "su", "sus", "mi", "mis", "y", "o",
}


def normalize_text(text: str) -> str:
    """Elimina tildes y caracteres especiales, convirtiendo a minúsculas."""
    text = text.lower()
    text = unicodedata.normalize("NFD", text)
    text = "".join(c for c in text if unicodedata.category(c) != "Mn")
    return re.sub(r"[^\w\s]", " ", text)


def tokenize(text: str) -> set[str]:
    words = normalize_text(text).split()
    return {w for w in words if len(w) > 2 and w not in STOPWORDS}


class NormativeRetriever:
    def __init__(self, corpus: list[NormativeChunk] = NORMATIVE_CORPUS):
        self.corpus = corpus

    def score_chunk(self, query_tokens: set[str], chunk: NormativeChunk) -> float:
        if not query_tokens:
            return 0.0

        score = 0.0
        content_tokens = tokenize(chunk["contenido"])
        title_tokens = tokenize(chunk["titulo"])
        keyword_tokens = {normalize_text(k) for k in chunk["palabras_clave"]}

        for qt in query_tokens:
            # Coincidencia exacta o parcial en palabras clave (peso alto)
            if any(qt in kw or kw in qt for kw in keyword_tokens):
                score += 3.0
            # Coincidencia en título
            if any(qt in tt for tt in title_tokens):
                score += 2.0
            # Coincidencia en contenido
            if qt in content_tokens:
                score += 1.0

        return score

    def search(self, query: str, top_k: int = 3, min_score: float = 2.0) -> list[tuple[NormativeChunk, float]]:
        tokens = tokenize(query)
        if not tokens:
            return []

        scored: list[tuple[NormativeChunk, float]] = []
        for chunk in self.corpus:
            s = self.score_chunk(tokens, chunk)
            if s >= min_score:
                scored.append((chunk, s))

        scored.sort(key=lambda x: x[1], reverse=True)
        return scored[:top_k]

    def answer_query(self, query: str) -> dict[str, Any]:
        """
        Responde a la consulta normativa en Modo Degradado determinista (ADR-013).
        Cita exactamente documento, artículo y página sin alucinar.
        """
        results = self.search(query)

        if not results:
            return {
                "status": "NOT_FOUND",
                "mode": "degradado",
                "answer": "No encontrada en el corpus normativo institucional de UGEL Huamanga.",
                "citations": [],
                "nota": "El asistente solo responde preguntas contenidas en la normativa oficial (R.S.G. 326-2017, Ley 29944, Ley 29733).",
            }

        citations = []
        answer_paragraphs = []

        for chunk, score in results:
            citations.append({
                "documento": chunk["documento"],
                "norma": chunk["norma_completa"],
                "articulo": chunk["articulo"],
                "titulo": chunk["titulo"],
                "pagina": chunk["pagina"],
                "fragmento": chunk["contenido"],
                "relevancia": round(score, 2),
            })
            answer_paragraphs.append(
                f"Conforme al {chunk['articulo']} ({chunk['titulo']}) de la {chunk['documento']}: \"{chunk['contenido']}\""
            )

        full_answer = "\n\n".join(answer_paragraphs)

        return {
            "status": "OK",
            "mode": "degradado",
            "answer": full_answer,
            "citations": citations,
            "total_citas": len(citations),
        }
