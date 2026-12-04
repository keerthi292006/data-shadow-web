from __future__ import annotations

from sqlalchemy import (
    CHAR,
    JSON,
    Column,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    MetaData,
    String,
    Table,
    UniqueConstraint,
    Uuid,
    create_engine,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.engine import Engine
from sqlalchemy.pool import StaticPool

metadata = MetaData()
json_type = JSON().with_variant(JSONB, "postgresql")

sessions = Table(
    "sessions",
    metadata,
    Column("session_id", Uuid(as_uuid=False), primary_key=True),
    Column("created_at", DateTime(timezone=True), nullable=False),
)

feature_requests = Table(
    "feature_requests",
    metadata,
    Column("id", Uuid(as_uuid=False), primary_key=True),
    Column("session_id", Uuid(as_uuid=False), ForeignKey("sessions.session_id"), nullable=False),
    Column("feature", String(64), nullable=False),
    Column("payload_derived", json_type, nullable=False),
    Column("route", String(128), nullable=False),
    Column("idempotency_key", String(64)),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("expires_at", DateTime(timezone=True), nullable=False),
    UniqueConstraint("session_id", "idempotency_key", name="uq_feature_request_idempotency"),
)
Index("ix_feature_requests_expires_at", feature_requests.c.expires_at)

rate_limit_hits = Table(
    "rate_limit_hits",
    metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("session_id", Uuid(as_uuid=False), ForeignKey("sessions.session_id"), nullable=False),
    Column("occurred_at", DateTime(timezone=True), nullable=False),
)
Index("ix_rate_limit_session_time", rate_limit_hits.c.session_id, rate_limit_hits.c.occurred_at)

identity_tokens = Table(
    "identity_tokens",
    metadata,
    Column("hmac", CHAR(64), primary_key=True),
    Column("created_at", DateTime(timezone=True), nullable=False),
)

encrypted_blobs = Table(
    "encrypted_blobs",
    metadata,
    Column("id", Uuid(as_uuid=False), primary_key=True),
    Column("session_id", Uuid(as_uuid=False), ForeignKey("sessions.session_id"), nullable=False),
    Column("ciphertext", LargeBinary, nullable=False),
    Column("iv", LargeBinary, nullable=False),
)


def create_database_engine(database_url: str) -> Engine:
    if database_url in {"sqlite:///:memory:", "sqlite+pysqlite:///:memory:"}:
        return create_engine(
            database_url,
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
    return create_engine(database_url, pool_pre_ping=True)


def initialize_database(engine: Engine) -> None:
    metadata.create_all(engine)
