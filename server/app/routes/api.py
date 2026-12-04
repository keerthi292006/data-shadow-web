from __future__ import annotations

import json
import logging
import re
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from sqlalchemy import Engine

from app.services import (
    IdempotencyConflict,
    InvalidSessionError,
    PolicySigningUnavailable,
    create_anonymous_session,
    match_loan_offers,
    persist_derived_request,
    recommend_plan,
    signed_policy,
)
from app.validators import (
    LoanOfferRequest,
    PlanRecommendationRequest,
    contains_sensitive_payload,
    contains_sensitive_text,
)

logger = logging.getLogger("datashadow.api")
router = APIRouter(route_class=APIRoute)
MAX_API_BODY_BYTES = 65_536


class PrivacySafeRoute(APIRoute):
    def get_route_handler(self) -> Any:
        original_handler = super().get_route_handler()

        async def handler(request: Request) -> Any:
            decoded_body: object = None
            content_length = request.headers.get("content-length")
            if (
                content_length
                and content_length.isdecimal()
                and int(content_length) > MAX_API_BODY_BYTES
            ):
                return JSONResponse(
                    status_code=400,
                    content={"detail": "Request body is too large."},
                )
            body = await request.body()
            if body:
                try:
                    decoded_body = json.loads(body)
                except (json.JSONDecodeError, UnicodeDecodeError, RecursionError):
                    return JSONResponse(
                        status_code=400,
                        content={"detail": "Malformed request."},
                    )
            query_values = {key: value for key, value in request.query_params.multi_items()}
            if contains_sensitive_payload(decoded_body) or contains_sensitive_payload(query_values):
                logger.warning("privacy_guard_block route=%s", request.url.path)
                return JSONResponse(
                    status_code=422,
                    content={"detail": "Request contains prohibited sensitive data."},
                )
            if request.method in {"GET", "HEAD"} and body:
                return JSONResponse(
                    status_code=400,
                    content={"detail": "This request method does not accept a body."},
                )
            if request.url.path == "/api/v1/sessions" and body:
                return JSONResponse(
                    status_code=400,
                    content={"detail": "Session creation does not accept a request body."},
                )
            return await original_handler(request)

        return handler


router.route_class = PrivacySafeRoute


def _engine(request: Request) -> Engine:
    return request.app.state.engine


def _authorized_session(
    request: Request,
) -> str:
    return request.state.session_id


def _validate_idempotency_key(key: str | None) -> str | None:
    if key is None:
        return None
    if not re.fullmatch(r"[A-Za-z0-9._:-]{1,128}", key):
        raise HTTPException(status_code=400, detail="Invalid Idempotency-Key.")
    if contains_sensitive_text(key):
        raise HTTPException(
            status_code=422,
            detail="Request contains prohibited sensitive data.",
        )
    return key


def _persist(
    request: Request,
    *,
    session_id: str,
    feature: str,
    payload: dict[str, str | bool],
    idempotency_key: str | None,
) -> None:
    try:
        persist_derived_request(
            _engine(request),
            session_id=session_id,
            feature=feature,
            payload=payload,
            idempotency_key=_validate_idempotency_key(idempotency_key),
        )
    except (IdempotencyConflict, InvalidSessionError):
        raise HTTPException(
            status_code=400,
            detail="Idempotency-Key conflicts with an existing request.",
        ) from None


@router.post("/sessions", status_code=201)
def create_session(request: Request) -> dict[str, str]:
    session_id, created_at = create_anonymous_session(_engine(request))
    return {"sessionId": session_id, "createdAt": created_at.isoformat()}


@router.post("/plans/recommend")
def plans_recommend(
    payload: PlanRecommendationRequest,
    request: Request,
    session_id: str = Depends(_authorized_session),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
) -> dict[str, Any]:
    _persist(
        request,
        session_id=session_id,
        feature="health-risk-check",
        payload=payload.model_dump(mode="json"),
        idempotency_key=idempotency_key,
    )
    return recommend_plan(payload)


@router.post("/loans/offers")
def loans_offers(
    payload: LoanOfferRequest,
    request: Request,
    session_id: str = Depends(_authorized_session),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
) -> dict[str, Any]:
    _persist(
        request,
        session_id=session_id,
        feature="loan-pre-eligibility",
        payload=payload.model_dump(mode="json"),
        idempotency_key=idempotency_key,
    )
    return match_loan_offers(payload)


@router.get("/policy", dependencies=[Depends(_authorized_session)])
def get_policy() -> dict[str, Any]:
    try:
        return signed_policy()
    except PolicySigningUnavailable:
        logger.error("policy_signing_unavailable")
        raise HTTPException(status_code=503, detail="Service unavailable.") from None
