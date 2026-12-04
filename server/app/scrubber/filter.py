from __future__ import annotations

import logging
import re
from urllib.parse import unquote

from app.validators.pii import contains_sensitive_text

_REDACTION_PATTERNS = (
    re.compile(r"\b[A-Z]{5}[0-9]{4}[A-Z]\b", re.IGNORECASE),
    re.compile(r"(?<!\d)[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}(?!\d)"),
    re.compile(r"(?<!\d)(?:\d[\s-]?){13,19}(?!\d)"),
    re.compile(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", re.IGNORECASE),
    re.compile(r"(?<![\dA-Za-z])(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?!\d)"),
    re.compile(
        r"\b(?:"
        r"(?:19|20)\d{2}[-/](?:0[1-9]|1[0-2])[-/](?:0[1-9]|[12]\d|3[01])"
        r"|(?:0[1-9]|[12]\d|3[01])[-/](?:0[1-9]|1[0-2])[-/](?:19|20)\d{2}"
        r")\b"
    ),
)
_OPAQUE_TOKEN_PATTERN = re.compile(r"\b[A-Za-z0-9+/=_-]{12,}\b")


def redact_sensitive_text(value: str) -> str:
    decoded = value
    for _ in range(3):
        next_value = unquote(decoded)
        if next_value == decoded:
            break
        decoded = next_value
    redacted = decoded
    for pattern in _REDACTION_PATTERNS:
        redacted = pattern.sub("[REDACTED]", redacted)
    return _OPAQUE_TOKEN_PATTERN.sub(
        lambda match: "[REDACTED]" if contains_sensitive_text(match.group(0)) else match.group(0),
        redacted,
    )


class PIIScrubbingFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        message = redact_sensitive_text(record.getMessage())
        record.msg = message
        record.args = ()
        record.exc_info = None
        record.exc_text = None
        return True


def configure_log_scrubber() -> None:
    scrubber = PIIScrubbingFilter()
    root_logger = logging.getLogger()
    if not any(isinstance(item, PIIScrubbingFilter) for item in root_logger.filters):
        root_logger.addFilter(scrubber)
    for handler in root_logger.handlers:
        if not any(isinstance(item, PIIScrubbingFilter) for item in handler.filters):
            handler.addFilter(scrubber)
    logging.getLogger("uvicorn.access").disabled = True
    for logger_name in ("uvicorn", "uvicorn.access", "uvicorn.error", "datashadow.api"):
        target_logger = logging.getLogger(logger_name)
        if not any(isinstance(item, PIIScrubbingFilter) for item in target_logger.filters):
            target_logger.addFilter(scrubber)
        for handler in target_logger.handlers:
            if not any(isinstance(item, PIIScrubbingFilter) for item in handler.filters):
                handler.addFilter(scrubber)
