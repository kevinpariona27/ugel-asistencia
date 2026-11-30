"""
Tests for the RAG bearer-token validation (SR-1). Same token shapes as
packages/contracts/test/rbac.spec.ts (readActor).
"""

import base64
import hashlib
import hmac
import json
import time

import pytest

import auth

SECRET = "test-jwt-secret-0123456789abcdef0123456789"


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def token(claims, alg="HS256", secret=SECRET):
    header = _b64(json.dumps({"alg": alg, "typ": "JWT"}).encode())
    body = _b64(json.dumps({"exp": int(time.time()) + 600, **claims}).encode())
    sig = _b64(hmac.new(secret.encode(), f"{header}.{body}".encode(), hashlib.sha256).digest())
    return f"Bearer {header}.{body}.{sig}"


ADMIN = lambda: token({"sub": 1, "rol": "ADMINISTRADOR", "ieScope": None})
ESPECIALISTA = lambda: token({"sub": 2, "rol": "ESPECIALISTA_UGEL", "ieScope": None})
DIRECTOR = lambda: token({"sub": 3, "rol": "DIRECTOR_IE", "ieScope": "IE-001"})
RESPONSABLE = lambda: token({"sub": 4, "rol": "RESPONSABLE_IE", "ieScope": "IE-001"})
DOCENTE = lambda: token({"sub": 5, "rol": "DOCENTE", "ieScope": "IE-001"})


@pytest.fixture(autouse=True)
def jwt_secret(monkeypatch):
    monkeypatch.setenv("JWT_SECRET", SECRET)


def test_read_actor_accepts_all_five_roles():
    assert auth.read_actor(ADMIN()) == {"id": "1", "role": "ADMINISTRADOR", "institution": None}
    assert auth.read_actor(ESPECIALISTA())["role"] == "ESPECIALISTA_UGEL"
    assert auth.read_actor(DIRECTOR())["institution"] == "IE-001"
    assert auth.read_actor(RESPONSABLE())["role"] == "RESPONSABLE_IE"
    assert auth.read_actor(DOCENTE())["id"] == "5"


def test_read_actor_rejects_bad_signature_alg_expiry_and_role():
    claims = {"sub": 1, "rol": "ADMINISTRADOR", "ieScope": None}
    assert auth.read_actor(token(claims, secret="x" * 40)) is None
    assert auth.read_actor(token(claims, alg="none")) is None
    assert auth.read_actor(token({**claims, "exp": 1})) is None
    assert auth.read_actor(token({**claims, "rol": "ROOT"})) is None
    assert auth.read_actor(token({**claims, "sub": 0})) is None


def test_read_actor_rejects_inconsistent_scope():
    assert auth.read_actor(token({"sub": 4, "rol": "RESPONSABLE_IE", "ieScope": None})) is None
    assert auth.read_actor(token({"sub": 2, "rol": "ESPECIALISTA_UGEL", "ieScope": "IE-001"})) is None
    assert auth.read_actor(token({"sub": 3, "rol": "DIRECTOR_IE", "ieScope": "  "})) is None


def test_read_actor_rejects_malformed_header_and_missing_or_short_secret(monkeypatch):
    assert auth.read_actor(None) is None
    assert auth.read_actor("") is None
    assert auth.read_actor("Bearer a.b") is None
    assert auth.read_actor(ADMIN().replace("Bearer ", "Basic ")) is None
    monkeypatch.setenv("JWT_SECRET", "short")
    assert auth.read_actor(ADMIN()) is None
    monkeypatch.delenv("JWT_SECRET")
    assert auth.read_actor(ADMIN()) is None


def test_authenticate_maps_to_401_and_403():
    assert auth.authenticate(None) == (401, None)
    assert auth.authenticate(token({"sub": 1, "rol": "ROOT", "ieScope": None}))[0] == 401
    assert auth.authenticate(ADMIN())[0] == 200
    assert auth.authenticate(ESPECIALISTA())[0] == 200
    for tok in (DIRECTOR(), RESPONSABLE(), DOCENTE()):
        assert auth.authenticate(tok)[0] == 403


def test_http_endpoints_enforce_auth_and_keep_health_public():
    pytest.importorskip("fastapi")
    pytest.importorskip("httpx")
    from fastapi.testclient import TestClient
    from main import app

    client = TestClient(app)
    ask = {"question": "Cual es el plazo para justificar una inasistencia?"}
    assert client.get("/health").status_code == 200
    assert client.get("/api/v1/corpus/stats").status_code == 401
    assert client.post("/api/v1/ask", json=ask).status_code == 401
    assert client.post("/api/v1/ask", json=ask, headers={"Authorization": DOCENTE()}).status_code == 403
    assert client.get("/api/v1/corpus/stats", headers={"Authorization": DIRECTOR()}).status_code == 403
    assert client.post("/api/v1/ask", json=ask, headers={"Authorization": ADMIN()}).status_code == 200
    assert client.get("/api/v1/corpus/stats", headers={"Authorization": ESPECIALISTA()}).status_code == 200
