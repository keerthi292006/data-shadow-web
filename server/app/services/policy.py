from __future__ import annotations

import base64
import hashlib
import json
import os
from functools import lru_cache
from pathlib import Path
from typing import Any

from cryptography.exceptions import UnsupportedAlgorithm
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

POLICY_PATH = Path(__file__).resolve().parents[2] / "policy" / "policy.json"
MANIFEST_PATH = Path(__file__).resolve().parents[2] / "manifests" / "features.json"


class PolicySigningUnavailable(Exception):
    pass


def _normalize_integral_floats(value: Any) -> Any:
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, list):
        return [_normalize_integral_floats(item) for item in value]
    if isinstance(value, dict):
        return {key: _normalize_integral_floats(item) for key, item in value.items()}
    return value


@lru_cache(maxsize=1)
def _signing_key() -> ec.EllipticCurvePrivateKey:
    configured_key = os.getenv("DATASHADOW_POLICY_SIGNING_PRIVATE_KEY")
    if configured_key:
        try:
            loaded_key = serialization.load_pem_private_key(
                configured_key.replace("\\n", "\n").encode("utf-8"),
                password=None,
            )
        except (ValueError, TypeError, UnsupportedAlgorithm):
            raise PolicySigningUnavailable from None
        if not isinstance(loaded_key, ec.EllipticCurvePrivateKey) or not isinstance(
            loaded_key.curve, ec.SECP256R1
        ):
            raise PolicySigningUnavailable
        return loaded_key
    if os.getenv("APP_ENV", "development").lower() == "production":
        raise PolicySigningUnavailable
    return ec.generate_private_key(ec.SECP256R1())


def _validate_configured_public_key(
    signing_key: ec.EllipticCurvePrivateKey,
) -> None:
    configured_public_key = os.getenv("DATASHADOW_POLICY_SIGNING_PUBLIC_KEY")
    production = os.getenv("APP_ENV", "development").lower() == "production"
    if not configured_public_key:
        if production:
            raise PolicySigningUnavailable
        return
    try:
        loaded_public_key = serialization.load_pem_public_key(
            configured_public_key.replace("\\n", "\n").encode("utf-8")
        )
    except (ValueError, TypeError, UnsupportedAlgorithm):
        raise PolicySigningUnavailable from None
    if not isinstance(loaded_public_key, ec.EllipticCurvePublicKey) or not isinstance(
        loaded_public_key.curve, ec.SECP256R1
    ):
        raise PolicySigningUnavailable
    if loaded_public_key.public_numbers() != signing_key.public_key().public_numbers():
        raise PolicySigningUnavailable


def signed_policy() -> dict[str, Any]:
    try:
        policy = _normalize_integral_floats(json.loads(POLICY_PATH.read_text(encoding="utf-8")))
        manifest = _normalize_integral_floats(json.loads(MANIFEST_PATH.read_text(encoding="utf-8")))
        key = _signing_key()
    except (OSError, json.JSONDecodeError):
        raise PolicySigningUnavailable from None
    if not isinstance(policy, dict) or not isinstance(manifest, dict):
        raise PolicySigningUnavailable

    canonical_manifest = json.dumps(
        manifest, sort_keys=True, separators=(",", ":"), ensure_ascii=False
    ).encode("utf-8")
    policy["featureManifestSha256"] = hashlib.sha256(canonical_manifest).hexdigest()
    _validate_configured_public_key(key)
    canonical_payload = json.dumps(
        policy, sort_keys=True, separators=(",", ":"), ensure_ascii=False
    ).encode("utf-8")
    der_signature = key.sign(canonical_payload, ec.ECDSA(hashes.SHA256()))
    r_value, s_value = decode_dss_signature(der_signature)
    signature = r_value.to_bytes(32, "big") + s_value.to_bytes(32, "big")
    public_key = key.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
    return {
        "policy": policy,
        "algorithm": "ECDSA-P256-SHA256",
        "signature": base64.b64encode(signature).decode("ascii"),
        "publicKey": base64.b64encode(public_key).decode("ascii"),
    }
