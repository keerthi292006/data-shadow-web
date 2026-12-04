from __future__ import annotations

import base64
import binascii
import re
from collections.abc import Mapping, Sequence
from urllib.parse import unquote

PAN_PATTERN = re.compile(r"\b[A-Z]{5}[0-9]{4}[A-Z]\b", re.IGNORECASE)
AADHAAR_PATTERN = re.compile(r"(?<!\d)([2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4})(?![\s-]?\d)")
CARD_PATTERN = re.compile(r"(?<!\d)(?:\d[\s-]?){13,19}(?!\d)")
EMAIL_PATTERN = re.compile(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", re.IGNORECASE)
PHONE_PATTERN = re.compile(r"(?<![\dA-Za-z])(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?!\d)")
DATE_PATTERN = re.compile(
    r"\b(?:"
    r"(?:19|20)\d{2}[-/](?:0[1-9]|1[0-2])[-/](?:0[1-9]|[12]\d|3[01])"
    r"|(?:0[1-9]|[12]\d|3[01])[-/](?:0[1-9]|1[0-2])[-/](?:19|20)\d{2}"
    r")\b"
)
COORDINATE_PATTERN = re.compile(
    r"\b[-+]?(?:[1-8]?\d(?:\.\d+)?|90(?:\.0+)?)\s*,\s*"
    r"[-+]?(?:1[0-7]\d(?:\.\d+)?|180(?:\.0+)?|[1-9]?\d(?:\.\d+)?)\b"
)
BASE64_TOKEN_PATTERN = re.compile(
    r"(?<![A-Za-z0-9+/=_-])[A-Za-z0-9+/_-]{12,}={0,2}(?![A-Za-z0-9+/=_-])"
)
HEX_TOKEN_PATTERN = re.compile(r"\b(?:[0-9a-fA-F]{2}){8,}\b")
RAW_KEYS = {
    "name",
    "fullname",
    "dob",
    "dateofbirth",
    "birthdate",
    "pan",
    "aadhaar",
    "aadhar",
    "card",
    "creditcard",
    "salary",
    "monthlyincome",
    "income",
    "phone",
    "phonenumber",
    "email",
    "address",
    "gps",
    "latitude",
    "longitude",
    "coordinates",
    "weightkg",
    "heightcm",
    "bloodpressure",
    "bp",
    "conditions",
    "healthdata",
    "medicalhistory",
    "bankstatement",
}

_VERHOEFF_D = (
    (0, 1, 2, 3, 4, 5, 6, 7, 8, 9),
    (1, 2, 3, 4, 0, 6, 7, 8, 9, 5),
    (2, 3, 4, 0, 1, 7, 8, 9, 5, 6),
    (3, 4, 0, 1, 2, 8, 9, 5, 6, 7),
    (4, 0, 1, 2, 3, 9, 5, 6, 7, 8),
    (5, 9, 8, 7, 6, 0, 4, 3, 2, 1),
    (6, 5, 9, 8, 7, 1, 0, 4, 3, 2),
    (7, 6, 5, 9, 8, 2, 1, 0, 4, 3),
    (8, 7, 6, 5, 9, 3, 2, 1, 0, 4),
    (9, 8, 7, 6, 5, 4, 3, 2, 1, 0),
)
_VERHOEFF_P = (
    (0, 1, 2, 3, 4, 5, 6, 7, 8, 9),
    (1, 5, 7, 6, 2, 8, 3, 0, 9, 4),
    (5, 8, 0, 3, 7, 9, 6, 1, 4, 2),
    (8, 9, 1, 6, 0, 4, 3, 5, 2, 7),
    (9, 4, 5, 3, 1, 2, 6, 8, 7, 0),
    (4, 2, 8, 6, 5, 7, 3, 9, 0, 1),
    (2, 7, 9, 3, 8, 0, 6, 4, 1, 5),
    (7, 0, 4, 6, 9, 1, 3, 2, 5, 8),
)


def _is_valid_verhoeff(digits: str) -> bool:
    checksum = 0
    for index, character in enumerate(reversed(digits)):
        checksum = _VERHOEFF_D[checksum][_VERHOEFF_P[index % 8][int(character)]]
    return checksum == 0


def _is_valid_luhn(digits: str) -> bool:
    if not 13 <= len(digits) <= 19 or len(set(digits)) == 1:
        return False
    total = 0
    for index, character in enumerate(reversed(digits)):
        digit = int(character)
        if index % 2:
            digit *= 2
            if digit > 9:
                digit -= 9
        total += digit
    return total % 10 == 0


def _decoded_variants(value: str) -> set[str]:
    variants = {value}
    pending = [value]
    while pending:
        current = pending.pop()
        decoded = current
        for _ in range(3):
            next_value = unquote(decoded)
            if next_value == decoded:
                break
            decoded = next_value
            if decoded not in variants:
                variants.add(decoded)
                pending.append(decoded)
        encoded_values = [match.group(0) for match in BASE64_TOKEN_PATTERN.finditer(current)]
        encoded_values.extend(
            segment
            for encoded in encoded_values.copy()
            for segment in re.split(r"[-_]", encoded)
            if len(segment) >= 12
        )
        encoded_values.extend(match.group(0) for match in HEX_TOKEN_PATTERN.finditer(current))
        for encoded in encoded_values:
            try:
                if HEX_TOKEN_PATTERN.fullmatch(encoded):
                    decoded_value = bytes.fromhex(encoded).decode("utf-8")
                else:
                    padded = encoded + "=" * (-len(encoded) % 4)
                    decoded_value = base64.b64decode(padded, altchars=b"-_", validate=True).decode(
                        "utf-8"
                    )
            except (binascii.Error, UnicodeDecodeError, ValueError):
                continue
            if decoded_value not in variants:
                variants.add(decoded_value)
                pending.append(decoded_value)
    return variants


def contains_sensitive_text(value: str) -> bool:
    for candidate in _decoded_variants(value):
        if (
            PAN_PATTERN.search(candidate)
            or EMAIL_PATTERN.search(candidate)
            or PHONE_PATTERN.search(candidate)
            or DATE_PATTERN.search(candidate)
            or COORDINATE_PATTERN.search(candidate)
        ):
            return True
        if any(
            _is_valid_verhoeff(match.group(1).replace(" ", "").replace("-", ""))
            for match in AADHAAR_PATTERN.finditer(candidate)
        ):
            return True
        if any(
            _is_valid_luhn(match.group(0).replace(" ", "").replace("-", ""))
            for match in CARD_PATTERN.finditer(candidate)
        ):
            return True
    return False


def contains_sensitive_payload(value: object, *, key_name: bool = True) -> bool:
    pending = [value]
    while pending:
        current = pending.pop()
        if isinstance(current, Mapping):
            for key, nested in current.items():
                normalized_key = re.sub(r"[^a-z0-9]", "", str(key).lower())
                if key_name and normalized_key in RAW_KEYS:
                    return True
                if contains_sensitive_text(str(key)):
                    return True
                pending.append(nested)
        elif isinstance(current, Sequence) and not isinstance(current, (str, bytes, bytearray)):
            pending.extend(current)
        elif isinstance(current, str) and contains_sensitive_text(current):
            return True
    return False
