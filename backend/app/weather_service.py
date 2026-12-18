"""Real-time Cold-Wave Telemetry via Open-Meteo API + Wind-Chill Urgency Scoring."""

from __future__ import annotations

import math
import time
from datetime import datetime, timezone
from typing import Any

import httpx

from app.aws_clients import aws_runtime
from app.models import ShelterWeather


def compute_wind_chill_c(temp_c: float, wind_kmh: float) -> float:
    """Standard North American / IMD cold-wave wind-chill index (Celsius)."""
    if temp_c <= 10.0 and wind_kmh >= 4.8:
        v_pow = math.pow(wind_kmh, 0.16)
        wc = 13.12 + 0.6215 * temp_c - 11.37 * v_pow + 0.3965 * temp_c * v_pow
        return round(wc, 1)
    return round(temp_c - (0.08 * wind_kmh), 1)


def compute_urgency_score(
    deficit: int,
    occupancy: int,
    capacity: int,
    wind_chill_c: float,
    surge_active: bool = False,
) -> tuple[float, str]:
    """Composite 0-100 Cold-Wave Urgency Score prioritizing freezing shelters with high deficit."""
    occ_ratio = min(1.2, occupancy / max(capacity, 1))
    # Cold severity ramps rapidly below 8°C wind-chill
    cold_factor = max(0.0, min(42.0, (12.0 - wind_chill_c) * 4.2))
    deficit_factor = min(40.0, max(0, deficit) * 0.85)
    crowd_factor = occ_ratio * 15.0
    surge_bonus = 12.0 if surge_active else 0.0
    score = round(min(100.0, cold_factor + deficit_factor + crowd_factor + surge_bonus), 1)

    if score >= 75.0 or (wind_chill_c <= 3.5 and deficit >= 20):
        level = "CRITICAL"
    elif score >= 55.0:
        level = "HIGH"
    elif score >= 35.0:
        level = "MODERATE"
    else:
        level = "STABLE"
    return score, level


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in kilometers between two Delhi-NCR coordinates."""
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return round(2 * r * math.asin(math.sqrt(a)), 2)


class WeatherService:
    """Fetches real live weather from Open-Meteo with a 10-minute cache & winter fallback."""

    def __init__(self, ttl_seconds: int = 600) -> None:
        self._ttl = ttl_seconds
        self._cache: dict[str, tuple[float, ShelterWeather]] = {}
        self._surge_overrides: dict[str, ShelterWeather] = {}
        self._offline_until: float = 0.0

    def set_surge_weather(self, shelter_id: str, temp_c: float, wind_kmh: float = 16.5) -> ShelterWeather:
        wc = compute_wind_chill_c(temp_c, wind_kmh)
        w = ShelterWeather(
            temperature_c=round(temp_c, 1),
            wind_speed_kmh=round(wind_kmh, 1),
            wind_chill_c=wc,
            humidity_pct=88,
            source="cold-wave-surge-sim",
            observed_at=datetime.now(timezone.utc).isoformat(),
        )
        self._surge_overrides[shelter_id] = w
        return w

    def clear_overrides(self) -> None:
        self._surge_overrides.clear()

    def get_weather(
        self,
        shelter_id: str,
        lat: float,
        lon: float,
        baseline_temp_c: float,
        baseline_wind_kmh: float,
    ) -> ShelterWeather:
        if shelter_id in self._surge_overrides:
            return self._surge_overrides[shelter_id]

        now_mono = time.monotonic()
        cached = self._cache.get(shelter_id)
        if cached and (now_mono - cached[0]) < self._ttl:
            return cached[1]

        if now_mono < self._offline_until:
            weather = ShelterWeather(
                temperature_c=round(baseline_temp_c, 1),
                wind_speed_kmh=round(baseline_wind_kmh, 1),
                wind_chill_c=compute_wind_chill_c(baseline_temp_c, baseline_wind_kmh),
                humidity_pct=82,
                source="winter-baseline",
                observed_at=datetime.now(timezone.utc).isoformat(),
            )
            self._cache[shelter_id] = (now_mono, weather)
            return weather

        t0 = time.perf_counter()
        try:
            resp = httpx.get(
                "https://api.open-meteo.com/v1/forecast",
                params={
                    "latitude": lat,
                    "longitude": lon,
                    "current": "temperature_2m,relative_humidity_2m,wind_speed_10m",
                    "timezone": "Asia/Kolkata",
                },
                timeout=1.8,
            )
            resp.raise_for_status()
            cur: dict[str, Any] = resp.json().get("current", {})
            temp = float(cur.get("temperature_2m", baseline_temp_c))
            wind = float(cur.get("wind_speed_10m", baseline_wind_kmh))
            hum = int(cur.get("relative_humidity_2m", 78))
            weather = ShelterWeather(
                temperature_c=round(temp, 1),
                wind_speed_kmh=round(wind, 1),
                wind_chill_c=compute_wind_chill_c(temp, wind),
                humidity_pct=hum,
                source="open-meteo-live",
                observed_at=datetime.now(timezone.utc).isoformat(),
            )
            self._cache[shelter_id] = (now_mono, weather)
            aws_runtime.telemetry.record(
                service="Open-Meteo",
                operation="FetchCurrentColdWave",
                status="SUCCESS",
                latency_ms=(time.perf_counter() - t0) * 1000,
                summary=f"Live telemetry for {shelter_id}: {weather.temperature_c}°C (feels {weather.wind_chill_c}°C)",
                details={"shelter_id": shelter_id, "wind_kmh": weather.wind_speed_kmh},
            )
            return weather
        except Exception:
            self._offline_until = now_mono + 60.0
            weather = ShelterWeather(
                temperature_c=round(baseline_temp_c, 1),
                wind_speed_kmh=round(baseline_wind_kmh, 1),
                wind_chill_c=compute_wind_chill_c(baseline_temp_c, baseline_wind_kmh),
                humidity_pct=82,
                source="winter-baseline",
                observed_at=datetime.now(timezone.utc).isoformat(),
            )
            self._cache[shelter_id] = (now_mono, weather)
            return weather


weather_service = WeatherService()
