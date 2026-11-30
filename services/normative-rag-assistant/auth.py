"""
Bearer-token validation for the RAG service (SR-1, RF-16, RF-24, ADR-015).

Mirrors `readActor` in packages/contracts/src/operational-actor.ts: HS256 only, constant-time
signature check, mandatory integer exp, known role and a scope consistent with the role.
Standard library only. Any doubt means rejection.
"""

import base64
import binascii
import hashlib
import hmac
import json
import os
import re
import time

GLOBAL_ROLES = frozenset({"ADMINISTRADOR", "ESPECIALISTA_UGEL"})
IE_SCOPED_ROLES = frozenset({"DIRECTOR_IE", "RESPONSABLE_IE", "DOCENTE"})
# HU-12 actors: the only roles allowed to query the normative assistant.
RAG_ROLES = frozenset({"ADMINISTRADOR", "ESPECIALISTA_UGEL"})

_BEARER = re.compile(r"^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$", re.IGNORECASE)


def _b64decode(segment):
    raw = base64.urlsafe_b64decode(segment + "=" * (-len(segment) % 4))
    # Reject non-canonical encodings, as the TS validator does.
    if base64.urlsafe_b64encode(raw).rstrip(b"=").decode() != segment:
        raise ValueError("non-canonical base64url")
    return raw


def _is_int(value):
    return isinstance(value, int) and not isinstance(value, bool)


def read_actor(authorization):
    """Return {"id", "role", "institution"} for a valid token, otherwise None."""
    secret = os.environ.get("JWT_SECRET")
    if not secret or len(secret.strip().encode()) < 32:
        return None
    if not isinstance(authorization, str) or len(authorization) > 4096:
        return None
    match = _BEARER.match(authorization)
    if not match:
        return None
    header, payload, signature = match.groups()
    expected = hmac.new(secret.encode(), f"{header}.{payload}".encode(), hashlib.sha256).digest()
    try:
        actual = _b64decode(signature)
        if not hmac.compare_digest(actual, expected):
            return None
        if json.loads(_b64decode(header)).get("alg") != "HS256":
            return None
        claims = json.loads(_b64decode(payload))
    except (ValueError, binascii.Error, AttributeError, UnicodeDecodeError):
        return None
    if not isinstance(claims, dict):
        return None
    sub, exp = claims.get("sub"), claims.get("exp")
    if not _is_int(sub) or sub < 1 or not _is_int(exp) or exp <= int(time.time()):
        return None
    role, scope = claims.get("rol"), claims.get("ieScope")
    if role not in GLOBAL_ROLES and role not in IE_SCOPED_ROLES:
        return None
    if scope is not None and (not isinstance(scope, str) or not scope.strip()):
        return None
    if (scope is None) == (role in IE_SCOPED_ROLES):
        return None
    return {"id": str(sub), "role": role, "institution": scope}


def authenticate(authorization):
    """Return (status, actor): 401 without a valid token, 403 outside HU-12 roles, else 200."""
    actor = read_actor(authorization)
    if actor is None:
        return 401, None
    if actor["role"] not in RAG_ROLES:
        return 403, actor
    return 200, actor
