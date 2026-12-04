from __future__ import annotations

from app.validators.schemas import LoanOfferRequest, PlanRecommendationRequest

PLAN_CATALOG: dict[tuple[str, str, str], dict[str, object]] = {
    ("30-39", "25-29.9", "MEDIUM"): {
        "planId": "PLN-204",
        "content": ["diet-medium", "walk-30"],
    },
    ("18-29", "18.5-24.9", "LOW"): {
        "planId": "PLN-101",
        "content": ["balanced-meals", "walk-20"],
    },
    ("60+", "30+", "HIGH"): {
        "planId": "PLN-309",
        "content": ["clinician-follow-up", "gentle-activity"],
    },
}

OFFER_CATALOG: dict[str, dict[str, object]] = {
    "<25K": {"offerId": "OFF-101", "apr": 18.0, "maxIncomeMultiplier": 4},
    "25K-50K": {"offerId": "OFF-204", "apr": 16.5, "maxIncomeMultiplier": 6},
    "50K-1L": {"offerId": "OFF-305", "apr": 14.0, "maxIncomeMultiplier": 8},
    "1L-2L": {"offerId": "OFF-410", "apr": 12.5, "maxIncomeMultiplier": 10},
    "2L+": {"offerId": "OFF-520", "apr": 11.0, "maxIncomeMultiplier": 12},
}


def recommend_plan(request: PlanRecommendationRequest) -> dict[str, object]:
    key = (request.ageBand.value, request.bmiBand.value, request.riskBucket.value)
    result = PLAN_CATALOG.get(key)
    if result is not None:
        return result.copy()
    plan_id = {"LOW": "PLN-101", "MEDIUM": "PLN-204", "HIGH": "PLN-309"}[request.riskBucket.value]
    return {
        "planId": plan_id,
        "content": [f"risk-{request.riskBucket.value.lower()}", "personalized-wellness"],
    }


def match_loan_offers(request: LoanOfferRequest) -> dict[str, object]:
    if not request.eligible or request.dtiBand.value in {"ELEVATED", "HIGH"}:
        return {"offerIds": [], "terms": []}
    offer = OFFER_CATALOG[request.incomeBand.value]
    return {
        "offerIds": [offer["offerId"]],
        "terms": [
            {
                "apr": offer["apr"],
                "maxIncomeMultiplier": offer["maxIncomeMultiplier"],
                "synthetic": True,
            }
        ],
    }
