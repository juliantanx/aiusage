"""Optional writer for a Hermes integration's successful API completion callback."""

import json
import math
import os


def record_success(path, *, api_request_id, session_id, api_started, api_finished, output_tokens):
    """Append one metadata record using monotonic start and finish times in seconds."""
    if not path:
        return
    if not isinstance(api_request_id, str) or not api_request_id.strip():
        return
    if not isinstance(session_id, str) or not session_id.strip():
        return
    if type(output_tokens) is not int or not 0 <= output_tokens <= 2**53 - 1:
        return
    duration = api_finished - api_started
    if not math.isfinite(duration) or duration <= 0:
        return

    line = json.dumps({
        "api_request_id": api_request_id,
        "session_id": session_id,
        "api_duration": duration,
        "usage": {"output_tokens": output_tokens},
    }, separators=(",", ":")) + "\n"
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        try:
            os.write(fd, line.encode("utf-8"))
        finally:
            os.close(fd)
    except OSError:
        # Telemetry is optional and must not interrupt a completed API call.
        return
