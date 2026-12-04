import base64
import json
import os
from pathlib import Path
from urllib.parse import unquote

from mitmproxy import http

CANARIES = {
    "pan": b"DATASHADOW_TEST_PAN_ABCDE1234F",
    "aadhaar": b"DATASHADOW_TEST_AADHAAR_237193995051",
    "card": b"DATASHADOW_TEST_CARD_4111111111111111",
}


def _decoded_request(flow: http.HTTPFlow) -> bytes:
    value = b"\n".join(
        [
            flow.request.pretty_url.encode("utf-8"),
            str(flow.request.headers).encode("utf-8"),
            flow.request.raw_content or b"",
        ]
    )
    for _ in range(3):
        decoded = unquote(value.decode("utf-8", errors="ignore")).encode("utf-8")
        try:
            decoded += base64.b64decode(value, validate=False)
        except ValueError:
            pass
        if decoded == value:
            break
        value = decoded
    return value


class CanaryRecorder:
    def request(self, flow: http.HTTPFlow) -> None:
        self._record(flow, _decoded_request(flow))

    def response(self, flow: http.HTTPFlow) -> None:
        payload = b"\n".join(
            [
                str(flow.response.headers).encode("utf-8"),
                flow.response.raw_content or b"",
            ]
        )
        self._record(flow, payload)

    @staticmethod
    def _record(flow: http.HTTPFlow, payload: bytes) -> None:
        hits = [name for name, value in CANARIES.items() if value in payload]
        if not hits:
            return
        report_path = os.environ.get("DATASHADOW_CANARY_REPORT")
        if not report_path:
            return
        report = Path(report_path)
        report.parent.mkdir(parents=True, exist_ok=True)
        with report.open("a", encoding="utf-8") as output:
            route = flow.request.path.split("?", 1)[0]
            if route not in {
                "/api/v1/sessions",
                "/api/v1/policy",
                "/api/v1/plans/recommend",
                "/api/v1/loans/offers",
            }:
                route = "unrecognized-route"
            output.write(
                json.dumps(
                    {
                        "route": route,
                        "canaryTypes": hits,
                    }
                )
                + "\n"
            )


addons = [CanaryRecorder()]
