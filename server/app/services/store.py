from __future__ import annotations

from datetime import UTC, datetime, timedelta
from hashlib import sha256
from uuid import uuid4

from sqlalchemy import delete, func, insert, select
from sqlalchemy.engine import Connection, Engine

from app.db import feature_requests, rate_limit_hits, sessions

RETENTION_DAYS = 30


class InvalidSessionError(Exception):
    pass


class RateLimitExceeded(Exception):
    pass


class IdempotencyConflict(Exception):
    pass


def create_anonymous_session(engine: Engine) -> tuple[str, datetime]:
    session_id = str(uuid4())
    created_at = datetime.now(UTC)
    with engine.begin() as connection:
        connection.execute(insert(sessions).values(session_id=session_id, created_at=created_at))
    return session_id, created_at


def consume_rate_limit(
    engine: Engine, session_id: str, limit: int, now: datetime | None = None
) -> None:
    current_time = now or datetime.now(UTC)
    window_start = current_time - timedelta(minutes=1)
    with engine.begin() as connection:
        session_row = connection.execute(
            select(sessions.c.session_id)
            .where(sessions.c.session_id == session_id)
            .with_for_update()
        ).first()
        if session_row is None:
            raise InvalidSessionError
        connection.execute(
            delete(rate_limit_hits).where(rate_limit_hits.c.occurred_at < window_start)
        )
        hit_count = connection.execute(
            select(func.count())
            .select_from(rate_limit_hits)
            .where(
                rate_limit_hits.c.session_id == session_id,
                rate_limit_hits.c.occurred_at >= window_start,
            )
        ).scalar_one()
        if hit_count >= limit:
            raise RateLimitExceeded
        connection.execute(
            insert(rate_limit_hits).values(
                session_id=session_id,
                occurred_at=current_time,
            )
        )


def persist_derived_request(
    engine: Engine,
    *,
    session_id: str,
    feature: str,
    payload: dict[str, str | bool],
    idempotency_key: str | None,
) -> bool:
    now = datetime.now(UTC)
    key_fingerprint = (
        sha256(idempotency_key.encode("utf-8")).hexdigest() if idempotency_key is not None else None
    )
    with engine.begin() as connection:
        _lock_session(connection, session_id)
        if key_fingerprint is not None:
            existing = connection.execute(
                select(
                    feature_requests.c.feature,
                    feature_requests.c.payload_derived,
                    feature_requests.c.route,
                ).where(
                    feature_requests.c.session_id == session_id,
                    feature_requests.c.idempotency_key == key_fingerprint,
                )
            ).first()
            if existing is not None:
                if (
                    existing.feature != feature
                    or existing.payload_derived != payload
                    or existing.route != "REMOTE"
                ):
                    raise IdempotencyConflict
                return False

        connection.execute(delete(feature_requests).where(feature_requests.c.expires_at <= now))
        connection.execute(
            insert(feature_requests).values(
                id=str(uuid4()),
                session_id=session_id,
                feature=feature,
                payload_derived=payload,
                route="REMOTE",
                idempotency_key=key_fingerprint,
                created_at=now,
                expires_at=now + timedelta(days=RETENTION_DAYS),
            )
        )
    return True


def cleanup_expired_records(engine: Engine, now: datetime | None = None) -> int:
    current_time = now or datetime.now(UTC)
    with engine.begin() as connection:
        deleted = connection.execute(
            delete(feature_requests).where(feature_requests.c.expires_at <= current_time)
        )
        connection.execute(
            delete(rate_limit_hits).where(
                rate_limit_hits.c.occurred_at < current_time - timedelta(minutes=1)
            )
        )
    return deleted.rowcount or 0


def _lock_session(connection: Connection, session_id: str) -> None:
    session_row = connection.execute(
        select(sessions.c.session_id).where(sessions.c.session_id == session_id).with_for_update()
    ).first()
    if session_row is None:
        raise InvalidSessionError
