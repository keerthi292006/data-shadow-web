from __future__ import annotations

import asyncio
import logging
import os
import threading
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from time import perf_counter
from typing import cast
from uuid import UUID

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy import Engine
from sqlalchemy.exc import SQLAlchemyError
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.base import RequestResponseEndpoint
from starlette.responses import Response

from app.db import create_database_engine, initialize_database
from app.routes import router
from app.scrubber import configure_log_scrubber
from app.services.store import (
    InvalidSessionError,
    RateLimitExceeded,
    cleanup_expired_records,
    consume_rate_limit,
)

logger = logging.getLogger("datashadow.api")


def _ensure_database_initialized(application: FastAPI) -> None:
    if getattr(application.state, "db_initialized", False):
        return
    lock = cast(threading.Lock, application.state.db_init_lock)
    with lock:
        if getattr(application.state, "db_initialized", False):
            return
        engine = cast(Engine, application.state.engine)
        initialize_database(engine)
        cleanup_expired_records(engine)
        application.state.db_initialized = True


@asynccontextmanager
async def lifespan(application: FastAPI) -> AsyncGenerator[None, None]:
    engine = cast(Engine, application.state.engine)
    try:
        _ensure_database_initialized(application)
    except SQLAlchemyError as exc:
        logger.error("database_initialization_failed error_type=%s", type(exc).__name__)
        raise RuntimeError("DataShadow database is unavailable") from None

    async def cleanup_loop() -> None:
        while True:
            await asyncio.sleep(3600)
            try:
                cleanup_expired_records(engine)
            except SQLAlchemyError as exc:
                logger.error("ttl_cleanup_failed error_type=%s", type(exc).__name__)

    cleanup_task = asyncio.create_task(cleanup_loop())
    try:
        yield
    finally:
        cleanup_task.cancel()
        try:
            await cleanup_task
        except asyncio.CancelledError:
            pass


def create_app(database_url: str | None = None) -> FastAPI:
    configure_log_scrubber()
    application = FastAPI(
        title="DataShadow Web API",
        version="0.1.0",
        lifespan=lifespan,
    )
    application.state.engine = create_database_engine(
        database_url or os.getenv("DATABASE_URL", "sqlite+pysqlite:///:memory:")
    )
    application.state.db_initialized = False
    application.state.db_init_lock = threading.Lock()
    application.state.rate_limit_per_minute = 60
    application.include_router(router, prefix="/api/v1")

    @application.middleware("http")
    async def enforce_session_rate_limit(
        request: Request, call_next: RequestResponseEndpoint
    ) -> Response:
        started_at = perf_counter()
        is_api_request = request.url.path.startswith("/api/v1/")
        response: Response | None = None

        def log_metrics(result: Response) -> None:
            route = request.scope.get("route")
            route_label = getattr(route, "path", "/api/v1/unmatched")
            logger.info(
                "api_request route=%s status=%d duration_ms=%.2f",
                route_label,
                result.status_code,
                (perf_counter() - started_at) * 1000,
            )

        if is_api_request:
            try:
                _ensure_database_initialized(request.app)
            except SQLAlchemyError as exc:
                logger.error("database_initialization_failed error_type=%s", type(exc).__name__)
                response = JSONResponse(
                    status_code=503,
                    content={"detail": "Service unavailable."},
                )

        if response is None and is_api_request and request.url.path != "/api/v1/sessions":
            raw_session_id = request.headers.get("X-Session-ID")
            try:
                session_id = str(UUID(raw_session_id or ""))
            except ValueError:
                response = JSONResponse(
                    status_code=400,
                    content={"detail": "A valid anonymous session is required."},
                )
            if response is None:
                try:
                    consume_rate_limit(
                        request.app.state.engine,
                        session_id,
                        request.app.state.rate_limit_per_minute,
                    )
                except InvalidSessionError:
                    response = JSONResponse(
                        status_code=400,
                        content={"detail": "A valid anonymous session is required."},
                    )
                except RateLimitExceeded:
                    response = JSONResponse(
                        status_code=429,
                        content={"detail": "Rate limit exceeded."},
                    )
                except SQLAlchemyError as exc:
                    logger.error("database_rate_limit_failed error_type=%s", type(exc).__name__)
                    response = JSONResponse(
                        status_code=503,
                        content={"detail": "Service unavailable."},
                    )
                else:
                    request.state.session_id = session_id

        if response is None:
            response = await call_next(request)
        if is_api_request:
            log_metrics(response)
        return response

    @application.exception_handler(RequestValidationError)
    async def validation_error_handler(
        _request: Request, _exc: RequestValidationError
    ) -> JSONResponse:
        return JSONResponse(status_code=422, content={"detail": "Invalid request."})

    @application.exception_handler(StarletteHTTPException)
    async def http_error_handler(_request: Request, exc: StarletteHTTPException) -> JSONResponse:
        detail = exc.detail if isinstance(exc.detail, str) else "Request rejected."
        return JSONResponse(status_code=exc.status_code, content={"detail": detail})

    @application.exception_handler(SQLAlchemyError)
    async def database_error_handler(_request: Request, exc: SQLAlchemyError) -> JSONResponse:
        logger.error("database_request_failed error_type=%s", type(exc).__name__)
        return JSONResponse(status_code=503, content={"detail": "Service unavailable."})

    @application.get("/health")
    @application.get("/healthz")
    def health() -> dict[str, str]:
        """Liveness check endpoint (returns no sensitive state)."""
        return {"status": "ok"}

    return application


app = create_app()
