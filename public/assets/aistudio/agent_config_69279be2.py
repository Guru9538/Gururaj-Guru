"""Versioned, non-destructive upgrades for installed edge-agent configurations."""
import os
import shutil
import tempfile
from datetime import datetime, timezone

import yaml

AGENT_VERSION = "1.5.3"
CONFIG_REVISION = 4

# Exact shipped defaults that later revisions changed; custom tuning is never touched.
MIGRATIONS = {
    2: (
        (("face", "recognition"), ("min_face_px",), 70, 55),
        (("recognition",), ("required_hits", "required_confirmations", "confirm_frames"), 3, 2),
        (("tracking",), ("ttl_seconds",), 5, 12),
    ),
    3: (
        (("recognition",), ("fastpath_min_face_px",), 100, 55),
    ),
    # 1.5.2: 1.5.0 back-bench defaults were too weak for the cloud and too slow for classroom CPUs.
    4: (
        (("far",), ("minimum_similarity",), 0.45, 0.48),
        (("far",), ("min_samples",), 5, 3),
        (("far",), ("flip_tta",), True, False),
    ),
}


def load_config(path):
    try:
        with open(path, encoding="utf-8") as stream:
            config = yaml.safe_load(stream) or {}
    except yaml.YAMLError as exc:
        # Translate the raw PyYAML traceback into one actionable message —
        # operators editing config.yaml on-site hit this when they add a
        # camera and misindent, or paste a line with a tab. The old traceback
        # hid WHAT to fix behind 15 frames of yaml internals.
        where = ""
        mark = getattr(exc, "problem_mark", None) or getattr(exc, "context_mark", None)
        if mark is not None:
            where = f" at line {mark.line + 1}, column {mark.column + 1}"
        hint = (
            "\n  Common causes:\n"
            "    - A tab character in indentation (YAML wants spaces only, 2 per level).\n"
            "    - An extra camera entry with wrong indent under `cameras:`.\n"
            "    - A value on its own line with no key, or a key with no value.\n"
            f"\n  Fix: open {path} in Notepad (or VS Code), check the line above, save as UTF-8.\n"
            "  Or restore from a .backup-YYYYMMDD... file next to it; or copy\n"
            "  config.example.yaml -> config.yaml and re-fill api_base + cameras."
        )
        raise ValueError(f"config.yaml is not valid YAML{where}.{hint}") from exc
    if not isinstance(config, dict):
        raise ValueError(
            "config.yaml must start with key/value pairs (e.g. `api_base: ...`), not a list."
        )
    if not config.get("api_base"):
        raise ValueError("Set api_base in config.yaml to your school application's URL.")
    changes = []
    current = int(config.get("config_revision", 0))
    if current < CONFIG_REVISION:
        for revision in range(current + 1, CONFIG_REVISION + 1):
            for sections, keys, old, new in MIGRATIONS.get(revision, ()):
                for section in sections:
                    values = config.get(section) or {}
                    for key in keys:
                        if values.get(key) == old:
                            values[key] = new
                            changes.append(f"{section}.{key}: {old} -> {new}")
        config["config_revision"] = CONFIG_REVISION
        backup = path + ".backup-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
        shutil.copy2(path, backup)
        fd, temporary = tempfile.mkstemp(dir=os.path.dirname(path), suffix=".yaml.tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as stream:
                yaml.safe_dump(config, stream, sort_keys=False, allow_unicode=True)
            os.replace(temporary, path)
        finally:
            if os.path.exists(temporary):
                os.remove(temporary)
        print(f"[CONFIG_UPGRADED] revision={CONFIG_REVISION} backup={backup}")
        for change in changes:
            print(f"[CONFIG_UPGRADED] {change}")
    config["api_base"] = config["api_base"].rstrip("/")
    return config
