"""Opt-in export-only names shared by the matrix and DBC exporters."""
from __future__ import annotations

from .model import Frame


def frame_export_name(name: str, frame: Frame, enabled: bool = False) -> str:
    """Keep the original name unless explicitly requested; never mutate the model."""
    if not enabled:
        return name
    if frame.cycle_ms is not None:
        suffix = f"_{frame.cycle_ms}ms"
        if frame.trigger == "event":
            suffix += "_Event"
    elif frame.trigger == "event":
        suffix = "_Event"
    elif frame.trigger == "on_request":
        suffix = "_OnRequest"
    else:
        return name
    return name if name.endswith(suffix) else name + suffix
