from enum import StrEnum

from pydantic import BaseModel, ConfigDict, Field, StrictBool


class StrictRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class AgeBand(StrEnum):
    AGE_18_29 = "18-29"
    AGE_30_39 = "30-39"
    AGE_40_49 = "40-49"
    AGE_50_59 = "50-59"
    AGE_60_PLUS = "60+"


class BmiBand(StrEnum):
    UNDERWEIGHT = "<18.5"
    NORMAL = "18.5-24.9"
    OVERWEIGHT = "25-29.9"
    OBESE = "30+"


class RiskBucket(StrEnum):
    LOW = "LOW"
    MEDIUM = "MEDIUM"
    HIGH = "HIGH"


class IncomeBand(StrEnum):
    UNDER_25K = "<25K"
    FROM_25K_TO_50K = "25K-50K"
    FROM_50K_TO_1L = "50K-1L"
    FROM_1L_TO_2L = "1L-2L"
    OVER_2L = "2L+"


class DtiBand(StrEnum):
    LOW = "LOW"
    MODERATE = "MODERATE"
    ELEVATED = "ELEVATED"
    HIGH = "HIGH"


class PlanRecommendationRequest(StrictRequest):
    ageBand: AgeBand = Field(strict=False)
    bmiBand: BmiBand = Field(strict=False)
    riskBucket: RiskBucket = Field(strict=False)


class LoanOfferRequest(StrictRequest):
    incomeBand: IncomeBand = Field(strict=False)
    dtiBand: DtiBand = Field(strict=False)
    eligible: StrictBool
