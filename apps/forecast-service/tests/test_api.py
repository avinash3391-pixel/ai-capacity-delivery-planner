from fastapi.testclient import TestClient

from forecast_service.main import app

client = TestClient(app)
RATIOS = [1.1, 0.89, 1.15, 0.94, 1.29, 1.16, 0.9, 1.09]


def test_health() -> None:
    assert client.get("/healthz").json() == {"status": "ok"}


def test_quantiles_are_seeded_and_ordered() -> None:
    body = {"ratios": RATIOS, "remainingHours": [64, 112, 61, 40], "runs": 500, "seed": 7}
    first = client.post("/v1/effort-quantiles", json=body).json()
    second = client.post("/v1/effort-quantiles", json=body).json()

    assert first == second
    assert first["calibration"] == "UNCALIBRATED"
    assert first["quantiles"]["0.5"] <= first["quantiles"]["0.85"]
    assert 0.89 * 277 <= first["quantiles"]["0.5"] <= 1.29 * 277


def test_rejects_insufficient_history() -> None:
    response = client.post("/v1/effort-quantiles", json={"ratios": [1.0, 1.1], "remainingHours": [10]})

    assert response.status_code == 422
