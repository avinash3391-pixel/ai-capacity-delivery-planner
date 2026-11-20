"""Effort-quantile service. Mirrors the TypeScript bootstrap in @planner/planning, which remains the fallback."""

import random

from fastapi import FastAPI
from pydantic import BaseModel, Field, field_validator

MIN_HISTORY_RATIOS = 6

app = FastAPI(title="Capacity Planner Forecast Service", version="1.0.0")


class EffortQuantilesRequest(BaseModel):
    ratios: list[float] = Field(min_length=MIN_HISTORY_RATIOS, description="Historical actual/estimate ratios.")
    remainingHours: list[float] = Field(min_length=1, max_length=5000)
    runs: int = Field(default=2000, ge=100, le=20000)
    seed: int = 20261120
    quantiles: list[float] = Field(default=[0.5, 0.85], min_length=1, max_length=9)

    @field_validator("ratios")
    @classmethod
    def positive_ratios(cls, values: list[float]) -> list[float]:
        if any(value <= 0 for value in values):
            raise ValueError("ratios must be positive")
        return values

    @field_validator("remainingHours")
    @classmethod
    def non_negative_hours(cls, values: list[float]) -> list[float]:
        if any(value < 0 for value in values):
            raise ValueError("remainingHours must not be negative")
        return values

    @field_validator("quantiles")
    @classmethod
    def unit_quantiles(cls, values: list[float]) -> list[float]:
        if any(not 0 < value < 1 for value in values):
            raise ValueError("quantiles must be between 0 and 1")
        return values


class EffortQuantilesResponse(BaseModel):
    runs: int
    quantiles: dict[str, float]
    calibration: str = "UNCALIBRATED"


def quantile(sorted_values: list[float], q: float) -> float:
    position = (len(sorted_values) - 1) * q
    lower = int(position)
    upper = min(lower + 1, len(sorted_values) - 1)
    return sorted_values[lower] + (sorted_values[upper] - sorted_values[lower]) * (position - lower)


@app.get("/healthz")
def healthz() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/v1/effort-quantiles", response_model=EffortQuantilesResponse)
def effort_quantiles(request: EffortQuantilesRequest) -> EffortQuantilesResponse:
    rng = random.Random(request.seed)
    totals = sorted(
        sum(hours * rng.choice(request.ratios) for hours in request.remainingHours) for _ in range(request.runs)
    )
    return EffortQuantilesResponse(
        runs=request.runs,
        quantiles={str(q): round(quantile(totals, q), 1) for q in request.quantiles},
    )
