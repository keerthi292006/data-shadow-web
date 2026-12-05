from __future__ import annotations

import base64
import hashlib
import json
import logging
from base64 import b64encode
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import quote

import pytest
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
from fastapi.testclient import TestClient
from sqlalchemy import func, inspect, select
from sqlalchemy.engine import Engine

from app.db import feature_requests, sessions
from app.main import create_app
from app.services.store import cleanup_expired_records

PLAN_PAYLOAD = {
    "ageBand": "30-39",
    "bmiBand": "25-29.9",
    "riskBucket": "MEDIUM",
}
PII_SAMPLES = [
    "ABCDE1234F",
    "234567890128",
    "4111111111111111",
    "alice@example.in",
    "+91 98765 43210",
    "1991-04-12",
    "12.9716,77.5946",
    b64encode(b"ABCDE1234F").decode("ascii"),
]


@pytest.fixture
def api() -> Iterator[tuple[TestClient, str, Engine]]:
    application = create_app()
    with TestClient(application) as client:
        response = client.post("/api/v1/sessions")
        assert response.status_code == 201
        yield client, response.json()["sessionId"], application.state.engine


def _session_headers(session_id: str) -> dict[str, str]:
    return {"X-Session-ID": session_id}


@pytest.mark.parametrize("sensitive_value", PII_SAMPLES)
def test_pii_values_are_rejected_without_echo(api, sensitive_value: str) -> None:
    client, session_id, _engine = api
    payload = {**PLAN_PAYLOAD, "bmiBand": sensitive_value}
    response = client.post(
        "/api/v1/plans/recommend",
        headers=_session_headers(session_id),
        json=payload,
    )
    assert response.status_code == 422
    assert sensitive_value not in response.text


def test_raw_field_names_and_encoded_pii_are_rejected(api) -> None:
    client, session_id, _engine = api
    raw_field_response = client.post(
        "/api/v1/plans/recommend",
        headers=_session_headers(session_id),
        json={**PLAN_PAYLOAD, "monthlyIncome": 90000},
    )
    encoded_pii_response = client.post(
        "/api/v1/plans/recommend",
        headers=_session_headers(session_id),
        json={**PLAN_PAYLOAD, "riskBucket": "alice%40example.in"},
    )
    nested_pii_response = client.post(
        "/api/v1/plans/recommend",
        headers=_session_headers(session_id),
        json={**PLAN_PAYLOAD, "riskBucket": {"renamed": "ABCDE1234F"}},
    )
    query_response = client.get(
        "/api/v1/policy?dob=1991%2D04%2D12",
        headers=_session_headers(session_id),
    )
    embedded_encoded_pii_response = client.get(
        f"/api/v1/policy?opaque={quote('prefix-' + b64encode(b'ABCDE1234F').decode())}",
        headers=_session_headers(session_id),
    )
    assert raw_field_response.status_code == 422
    assert encoded_pii_response.status_code == 422
    assert nested_pii_response.status_code == 422
    assert query_response.status_code == 422
    assert embedded_encoded_pii_response.status_code == 422
    assert "90000" not in raw_field_response.text


def test_rejected_canary_does_not_reach_logs_or_database(api, caplog) -> None:
    client, session_id, engine = api
    canary = "ABCDE1234F"
    caplog.set_level(logging.WARNING, logger="datashadow.api")
    response = client.post(
        "/api/v1/plans/recommend",
        headers=_session_headers(session_id),
        json={**PLAN_PAYLOAD, "riskBucket": canary},
    )

    with engine.connect() as connection:
        rows = connection.execute(select(feature_requests.c.payload_derived)).scalars().all()
    assert response.status_code == 422
    assert canary not in response.text
    assert canary not in caplog.text
    assert all(canary not in json.dumps(row) for row in rows)


def test_strict_enums_undeclared_fields_and_session_header(api) -> None:
    client, session_id, _engine = api
    bad_band = client.post(
        "/api/v1/plans/recommend",
        headers=_session_headers(session_id),
        json={**PLAN_PAYLOAD, "ageBand": "35"},
    )
    extra_field = client.post(
        "/api/v1/plans/recommend",
        headers=_session_headers(session_id),
        json={**PLAN_PAYLOAD, "extra": "not-allowed"},
    )
    missing_session = client.post("/api/v1/plans/recommend", json=PLAN_PAYLOAD)
    assert bad_band.status_code == 422
    assert extra_field.status_code == 422
    assert "not-allowed" not in extra_field.text
    assert missing_session.status_code == 400


def test_session_endpoint_rejects_unspecified_body(api) -> None:
    client, _session_id, _engine = api
    response = client.post("/api/v1/sessions", json={"unexpected": "field"})
    assert response.status_code == 400
    assert "unexpected" not in response.text


def test_malformed_json_returns_400(api) -> None:
    client, session_id, _engine = api
    response = client.post(
        "/api/v1/plans/recommend",
        headers={
            **_session_headers(session_id),
            "Content-Type": "application/json",
        },
        content='{"ageBand":',
    )
    assert response.status_code == 400
    assert response.json() == {"detail": "Malformed request."}


def test_synthetic_catalog_responses_and_derived_only_storage(api) -> None:
    client, session_id, engine = api
    plan_response = client.post(
        "/api/v1/plans/recommend",
        headers=_session_headers(session_id),
        json=PLAN_PAYLOAD,
    )
    loan_response = client.post(
        "/api/v1/loans/offers",
        headers=_session_headers(session_id),
        json={"incomeBand": "50K-1L", "dtiBand": "MODERATE", "eligible": True},
    )
    declined_response = client.post(
        "/api/v1/loans/offers",
        headers=_session_headers(session_id),
        json={"incomeBand": "50K-1L", "dtiBand": "LOW", "eligible": False},
    )

    with engine.connect() as connection:
        saved = connection.execute(
            select(feature_requests.c.feature, feature_requests.c.payload_derived)
        ).all()
        session_count = connection.execute(select(func.count()).select_from(sessions)).scalar_one()
    assert plan_response.json() == {
        "planId": "PLN-204",
        "content": ["diet-medium", "walk-30"],
    }
    assert loan_response.json()["offerIds"] == ["OFF-305"]
    assert declined_response.json() == {"offerIds": [], "terms": []}
    assert session_count == 1
    assert len(saved) == 3
    assert saved[0].payload_derived == PLAN_PAYLOAD
    assert all("name" not in row.payload_derived for row in saved)


def test_server_data_model_includes_privacy_safe_tables(api) -> None:
    _client, _session_id, engine = api
    table_names = set(inspect(engine).get_table_names())
    assert {
        "sessions",
        "feature_requests",
        "identity_tokens",
        "encrypted_blobs",
        "rate_limit_hits",
    }.issubset(table_names)


def test_idempotency_replay_and_conflicting_reuse(api) -> None:
    client, session_id, engine = api
    headers = {**_session_headers(session_id), "Idempotency-Key": "queued-job-001"}
    first = client.post("/api/v1/plans/recommend", headers=headers, json=PLAN_PAYLOAD)
    replay = client.post("/api/v1/plans/recommend", headers=headers, json=PLAN_PAYLOAD)
    conflict = client.post(
        "/api/v1/plans/recommend",
        headers=headers,
        json={**PLAN_PAYLOAD, "riskBucket": "LOW"},
    )
    with engine.connect() as connection:
        request_count = connection.execute(
            select(func.count()).select_from(feature_requests)
        ).scalar_one()
    assert first.status_code == replay.status_code == 200
    assert first.json() == replay.json()
    assert conflict.status_code == 400
    assert request_count == 1
    with engine.connect() as connection:
        stored_key = connection.execute(select(feature_requests.c.idempotency_key)).scalar_one()
    assert stored_key != "queued-job-001"


def test_pii_in_idempotency_key_is_rejected(api) -> None:
    client, session_id, engine = api
    response = client.post(
        "/api/v1/plans/recommend",
        headers={
            **_session_headers(session_id),
            "Idempotency-Key": "ABCDE1234F",
        },
        json=PLAN_PAYLOAD,
    )
    with engine.connect() as connection:
        request_count = connection.execute(
            select(func.count()).select_from(feature_requests)
        ).scalar_one()
    assert response.status_code == 422
    assert request_count == 0


def test_session_rate_limit_returns_429(api) -> None:
    client, session_id, _engine = api
    client.app.state.rate_limit_per_minute = 1
    first = client.post(
        "/api/v1/plans/recommend",
        headers=_session_headers(session_id),
        json=PLAN_PAYLOAD,
    )
    second = client.post(
        "/api/v1/plans/recommend",
        headers=_session_headers(session_id),
        json={**PLAN_PAYLOAD, "riskBucket": "ABCDE1234F"},
    )
    assert first.status_code == 200
    assert second.status_code == 429


def test_policy_endpoint_returns_verifiable_p256_signature(api) -> None:
    client, session_id, _engine = api
    response = client.get("/api/v1/policy", headers=_session_headers(session_id))
    result = response.json()
    public_key = ec.EllipticCurvePublicKey.from_encoded_point(
        ec.SECP256R1(), base64.b64decode(result["publicKey"])
    )
    raw_signature = base64.b64decode(result["signature"])
    der_signature = encode_dss_signature(
        int.from_bytes(raw_signature[:32], "big"),
        int.from_bytes(raw_signature[32:], "big"),
    )
    canonical_policy = json.dumps(
        result["policy"], sort_keys=True, separators=(",", ":"), ensure_ascii=False
    ).encode("utf-8")
    assert response.status_code == 200
    assert result["algorithm"] == "ECDSA-P256-SHA256"
    public_key.verify(der_signature, canonical_policy, ec.ECDSA(hashes.SHA256()))
    manifest_path = Path(__file__).resolve().parents[1] / "manifests" / "features.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    canonical_manifest = json.dumps(
        manifest, sort_keys=True, separators=(",", ":"), ensure_ascii=False
    ).encode("utf-8")
    assert (
        result["policy"]["featureManifestSha256"] == hashlib.sha256(canonical_manifest).hexdigest()
    )


def test_production_policy_fails_closed_without_signing_key(api, monkeypatch) -> None:
    from app.services import policy

    client, session_id, _engine = api
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.delenv("DATASHADOW_POLICY_SIGNING_PRIVATE_KEY", raising=False)
    policy._signing_key.cache_clear()
    try:
        response = client.get("/api/v1/policy", headers=_session_headers(session_id))
    finally:
        policy._signing_key.cache_clear()
        monkeypatch.delenv("APP_ENV", raising=False)
    assert response.status_code == 503


def test_expired_derived_records_are_removed(api) -> None:
    client, session_id, engine = api
    response = client.post(
        "/api/v1/plans/recommend",
        headers=_session_headers(session_id),
        json=PLAN_PAYLOAD,
    )
    with engine.begin() as connection:
        connection.execute(
            feature_requests.update().values(expires_at=datetime.now(UTC) - timedelta(days=31))
        )
    assert response.status_code == 200
    assert cleanup_expired_records(engine) == 1


def test_log_scrubber_redacts_l3_patterns() -> None:
    from app.scrubber import PIIScrubbingFilter

    samples = [
        "ABCDE1234F",
        quote("ABCDE1234F", safe=""),
        b64encode(b"ABCDE1234F").decode("ascii"),
    ]
    for sample in samples:
        record = logging.LogRecord(
            "test",
            logging.WARNING,
            __file__,
            1,
            "Rejected value %s",
            (sample,),
            None,
        )
        assert PIIScrubbingFilter().filter(record)
        assert "ABCDE1234F" not in record.getMessage()


def test_vercel_entrypoint_and_serverless_lazy_db_init() -> None:
    import importlib.util

    entrypoint_path = Path(__file__).resolve().parents[2] / "api" / "index.py"
    spec = importlib.util.spec_from_file_location("vercel_api_index", entrypoint_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.app is not None

    # Simulate serverless ASGI dispatch when lifespan startup has not run.
    serverless_app = create_app()
    client = TestClient(serverless_app)
    session_response = client.post("/api/v1/sessions")
    assert session_response.status_code == 201
    session_id = session_response.json()["sessionId"]
    assert session_id

    policy_response = client.get("/api/v1/policy", headers=_session_headers(session_id))
    assert policy_response.status_code == 200
