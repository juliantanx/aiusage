'''Hermes plugin: local per-request output-token and model-duration capture.

Only the four documented post_api_request kwargs are read. Message bodies,
responses, tool output and credentials are never read, logged or written.
'''

from __future__ import annotations

import json
import logging
import math
import os
from pathlib import Path

__all__ = ['register']

_PLUGIN = 'aiusage-hermes-tps'

# AIUsage owns ~/.aiusage; this plugin must not create any other home tree.
_TARGET = Path.home() / '.aiusage' / 'hermes-tps.ndjson'

# Largest integer a JSON consumer holds without precision loss.
_MAX_OUTPUT_TOKENS = 2**53 - 1

_log = logging.getLogger(__name__)


def _valid_id(value):
    return isinstance(value, str) and value.strip() != ''


def _valid_duration(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    if isinstance(value, int):
        return value > 0
    return math.isfinite(value) and value > 0


def _valid_tokens(value):
    if isinstance(value, bool) or not isinstance(value, int):
        return False
    return 0 <= value <= _MAX_OUTPUT_TOKENS


def _build_record(api_request_id, session_id, api_duration, usage):
    '''Return the exact NDJSON record, or None when an input is missing or invalid.'''
    if not _valid_id(api_request_id) or not _valid_id(session_id):
        return None
    if not _valid_duration(api_duration):
        return None
    if not isinstance(usage, dict):
        return None
    output_tokens = usage.get('output_tokens')
    if not _valid_tokens(output_tokens):
        return None
    return {
        'api_request_id': api_request_id,
        'session_id': session_id,
        'api_duration': api_duration,
        'usage': {'output_tokens': output_tokens},
    }


def _append(record, path):
    '''Append one UTF-8 JSON line; mode 0600 applies when the file is created.'''
    line = json.dumps(record, ensure_ascii=False, separators=(',', ':')) + '\n'
    data = line.encode('utf-8')
    flags = os.O_WRONLY | os.O_CREAT | os.O_APPEND | getattr(os, 'O_BINARY', 0)
    fd = os.open(path, flags, 0o600)
    try:
        view = memoryview(data)
        while view:
            written = os.write(fd, view)
            if written <= 0:
                raise OSError('short write')
            view = view[written:]
    finally:
        os.close(fd)


def _on_post_api_request(api_request_id=None, session_id=None, api_duration=None, usage=None, **_):
    record = _build_record(api_request_id, session_id, api_duration, usage)
    if record is None:
        return
    try:
        _append(record, _TARGET)
    except OSError as exc:
        _log.warning('%s: sample not written (%s)', _PLUGIN, type(exc).__name__)
    except (TypeError, ValueError) as exc:
        _log.warning('%s: sample not encoded (%s)', _PLUGIN, type(exc).__name__)


def register(ctx):
    ctx.register_hook('post_api_request', _on_post_api_request)
