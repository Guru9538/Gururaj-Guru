#!/usr/bin/env python3
"""Trishul High School Edge Agent — local AI face recognition for school attendance.

Usage:
  python trishul_edge_agent.py enroll   # build embeddings from faces/<ID>*.jpg
  python trishul_edge_agent.py run      # process cameras and push check-ins

Pipeline (per camera):
  RTSP reader thread → latest-frame buffer → AI worker
  detect → track → recognise → multi-frame confirm → attendance queue → dedupe

The agent only pushes recognition METADATA to the cloud; the Trishul Attendance rules
engine decides attendance. Offline events queue in SQLite and sync later
(idempotent via event_uid)."""
from __future__ import annotations

import base64
import glob
import json
import os
import pickle
import queue
import re
import sqlite3
import statistics
import sys
import threading
import time
import uuid
import warnings
from datetime import datetime, timedelta, timezone

warnings.filterwarnings("ignore", category=FutureWarning)  # skimage/insightface deprecation noise

import cv2
import numpy as np
import requests
import yaml

IST = timezone(timedelta(hours=5, minutes=30))
BASE = os.path.dirname(os.path.abspath(__file__))


# ── Non-blocking log (1.5.3) ──────────────────────────────────────────
# A Windows console write blocks while the terminal is busy, scrolled or has a
# selection — field log showed matching_ms 2.7 s that was really print().
# Every line goes to a queue; one thread writes the console + logs/agent-<date>.log.
_LOG_Q: "queue.Queue[str]" = queue.Queue(maxsize=20000)
_LOG_DROPPED = 0
_LOG_ASYNC = False          # switched on by run(); CLI tools print synchronously
_builtin_print = print


def print(*args, **_kwargs):  # noqa: A001 — module-wide replacement
    global _LOG_DROPPED
    if not _LOG_ASYNC:
        _builtin_print(*args, flush=True)
        return
    try:
        _LOG_Q.put_nowait(" ".join(str(a) for a in args))
    except queue.Full:
        _LOG_DROPPED += 1


def _log_write(line, fh):
    try:
        sys.stdout.write(line + "\n")
    except UnicodeEncodeError:
        sys.stdout.write(line.encode("ascii", "replace").decode() + "\n")
    except Exception:  # noqa: BLE001
        pass
    if fh:
        try:
            fh.write(datetime.now(IST).strftime("%H:%M:%S ") + line + "\n")
        except Exception:  # noqa: BLE001
            pass


def _log_worker():
    global _LOG_DROPPED
    fh, day = None, None
    while True:
        line = _LOG_Q.get()
        today = datetime.now(IST).strftime("%Y-%m-%d")
        if today != day:
            try:
                if fh:
                    fh.close()
                os.makedirs(os.path.join(BASE, "logs"), exist_ok=True)
                fh = open(os.path.join(BASE, "logs", f"agent-{today}.log"), "a", encoding="utf-8", buffering=1)
            except Exception:  # noqa: BLE001
                fh = None
            day = today
        if _LOG_DROPPED:
            n, _LOG_DROPPED = _LOG_DROPPED, 0
            _log_write(f"[LOG] {n} lines dropped (console too slow)", fh)
        _log_write(line, fh)
        if _LOG_Q.empty():
            try:
                sys.stdout.flush()
            except Exception:  # noqa: BLE001
                pass


def _log_drain():
    while not _LOG_Q.empty():
        try:
            _log_write(_LOG_Q.get_nowait(), None)
        except queue.Empty:
            break
    try:
        sys.stdout.flush()
    except Exception:  # noqa: BLE001
        pass


def _start_async_log():
    global _LOG_ASYNC
    if not _LOG_ASYNC:
        threading.Thread(target=_log_worker, daemon=True, name="log").start()
        import atexit
        atexit.register(_log_drain)
        _LOG_ASYNC = True


def _disable_quickedit():
    """Clicking in a classic Windows console (QuickEdit) FREEZES the program
    until a key is pressed. Turn QuickEdit off for this window."""
    if os.name != "nt":
        return
    try:
        import ctypes
        k32 = ctypes.windll.kernel32
        handle = k32.GetStdHandle(-10)            # STD_INPUT_HANDLE
        mode = ctypes.c_uint32()
        if k32.GetConsoleMode(handle, ctypes.byref(mode)):
            k32.SetConsoleMode(handle, (mode.value & ~0x0040) | 0x0080)   # -QUICK_EDIT, +EXTENDED_FLAGS
    except Exception:  # noqa: BLE001
        pass
sys.path.insert(0, BASE)
from agent_config import AGENT_VERSION, load_config

CFG = load_config(os.path.join(BASE, "config.yaml"))
EMB_FILE = os.path.join(BASE, "embeddings.pkl")
QUEUE_DB = os.path.join(BASE, "queue.db")
QUEUE_SCHEMA_LOCK = threading.Lock()
POLICY_VERSION = "arcface-v3"


# ------------------------------------------------------------------ config
def _sect(name):
    return CFG.get(name) or {}


def _opt(sections, keys, default):
    """First non-null value across config sections/aliases (backward compatible)."""
    for s in sections:
        d = _sect(s)
        for k in keys:
            if d.get(k) is not None:
                return d[k]
    return default


DET_SIZE_CFG   = int(_opt(["face", "recognition"], ["det_size"], 640))
DET_FALLBACK   = int(_opt(["face"], ["det_size_fallback"], 480))
MAX_DETECT_MS  = float(_opt(["face"], ["max_detect_ms", "max_inference_ms"], 900))
MIN_FACE_PX    = int(_opt(["face", "recognition"], ["min_face_px"], 55))
MAX_EMBEDS     = int(_opt(["face", "recognition"], ["max_embeds_per_cycle"], 10))
DET_THRESH     = float(_opt(["face"], ["det_thresh"], 0.5))

# ── Long-range (last-bench) recognition, 1.5.0 ───────────────────────
# A 4K frame squeezed into an 864x480 detector input has det_scale≈0.22, so any
# face under ~53 px was never even detected, and everything under MIN_FACE_PX
# was never embedded. Back benches at 12-15 m are 25-50 px wide.
# 1) High-res pass: the back-row region (top of the image when the camera is at
#    the board) is detected again at a scale where FAR_MIN_FACE_PX faces are
#    HIRES_TARGET_PX in the detector. One extra forward pass, no tile seams.
# 2) FAR tier (FAR_MIN_FACE_PX .. MIN_FACE_PX-1): no single frame decides.
#    Embeddings of the same seat are averaged over time (template aggregation)
#    and confirmed only when the AVERAGE clears similarity + margin AND the
#    per-frame winners agree. Seated students give minutes of evidence.
HIRES_ENABLED    = bool(_opt(["face"], ["hires_pass"], True))
HIRES_ROIS       = _opt(["face"], ["hires_rois"], [[0.0, 0.0, 1.0, 0.6]])   # normalised x1,y1,x2,y2
HIRES_TARGET_PX  = float(_opt(["face"], ["hires_target_px"], 18))
HIRES_MAX_PIXELS = int(_opt(["face"], ["hires_max_pixels"], 3_000_000))     # detector-input budget (CPU)
# The hires pass costs a second detection. When it keeps finding nothing the
# full-frame pass missed (e.g. 2560x1440 source, where the full pass already
# reaches ~33 px), it only re-probes every HIRES_IDLE_EVERY cycles.
HIRES_IDLE_CYCLES = int(_opt(["face"], ["hires_idle_cycles"], 5))
HIRES_IDLE_EVERY  = int(_opt(["face"], ["hires_idle_every"], 10))
PROVIDER_PREF     = str(_opt(["face"], ["provider"], "auto")).lower()       # auto | cpu | dml | cuda
INSTANCE_PORT     = int(_opt(["agent"], ["instance_port"], 47811))           # single-instance guard (localhost only)
FAR_ENABLED      = bool(_opt(["far"], ["enabled"], True))
FAR_MIN_FACE_PX  = int(_opt(["far"], ["min_face_px"], 32))
FAR_MIN_SIM      = float(_opt(["far"], ["minimum_similarity"], 0.48))   # on the AGGREGATED embedding (cloud low-detail bar)
FAR_CONFIRM_HITS = int(_opt(["far"], ["confirm_hits"], 3))             # consecutive passing aggregate evaluations (cloud: 3 frames)
FAR_MIN_MARGIN   = float(_opt(["far"], ["minimum_margin"], 0.10))
FAR_MIN_SAMPLES  = int(_opt(["far"], ["min_samples"], 3))
FAR_MAX_SAMPLES  = int(_opt(["far"], ["max_samples"], 12))
FAR_MIN_SPAN_S   = float(_opt(["far"], ["min_span_seconds"], 10))
FAR_WINDOW_S     = float(_opt(["far"], ["window_seconds"], 180))       # cloud caps evidence windows at 180 s
FAR_MIN_AGREE    = float(_opt(["far"], ["min_agreement"], 0.6))        # share of frames whose own winner = this student
FAR_UNKNOWN_SIM  = float(_opt(["far"], ["unknown_similarity"], 0.30))  # aggregated best below this → likely not enrolled
FAR_FLIP_TTA     = bool(_opt(["far"], ["flip_tta"], False))            # average with mirrored crop (doubles far embed cost — fast PCs only)
if not FAR_ENABLED:
    FAR_MIN_FACE_PX = MIN_FACE_PX

MIN_SIM        = float(_opt(["recognition"], ["minimum_similarity", "possible_match_threshold", "match_threshold"], 0.45))
STRONG_SIM     = float(_opt(["recognition"], ["strong_similarity", "strong_match_threshold"], 0.55))
MIN_MARGIN     = float(_opt(["recognition"], ["minimum_margin", "min_match_margin"], 0.08))
REQ_HITS       = int(_opt(["recognition"], ["required_hits", "required_confirmations", "confirm_frames"], 2))
WINDOW_SIZE    = int(_opt(["recognition"], ["window_size", "confirmation_window"], 5))
WINDOW_SECONDS = float(_opt(["recognition"], ["window_seconds"], 30))
LOW_DETAIL_EXTRA_HITS = int(_opt(["recognition"], ["low_detail_extra_hits"], 1))
LOW_DETAIL_SIM_BONUS  = float(_opt(["recognition"], ["low_detail_similarity_bonus"], 0.03))
# ── School rule (1.5.3): "match ≥ 70 % → present" ─────────────────────
# The match % shown in the cloud is confidence = 0.5 + cosine/2, so 70 % is
# cosine 0.40. When set, this ONE value replaces the similarity floors of every
# tier (near, 55-99 px, far). Margin and multi-frame checks stay — they are what
# stops a look-alike classmate from being marked instead.
# Set recognition.present_confidence: 0 to use the separate thresholds again.
PRESENT_CONFIDENCE = float(_opt(["recognition"], ["present_confidence"], 0.70) or 0)
if PRESENT_CONFIDENCE > 0:
    MIN_SIM = round(2 * PRESENT_CONFIDENCE - 1, 4)
    LOW_DETAIL_SIM_BONUS = 0.0
    FAR_MIN_SIM = MIN_SIM


def match_pct(cosine: float) -> int:
    """Cosine → the 'match %' the school sees (confidence = 0.5 + cosine / 2)."""
    return int(round(min(0.5 + cosine / 2, 0.99) * 100))
# ── Fast-path single-frame confirmation (for strong, unambiguous matches) ──
# Skips the multi-hit gate when a single frame is already high-confidence:
#   score ≥ FASTPATH_SIM  AND  margin ≥ FASTPATH_MARGIN  AND  face ≥ FASTPATH_MIN_PX
# Safety: margin gate ensures no similar-student confusion; large face rules out
# tiny/low-detail false positives.
FASTPATH_SIM     = float(_opt(["recognition"], ["fastpath_similarity"], 0.52))
FASTPATH_MARGIN  = float(_opt(["recognition"], ["fastpath_margin"], 0.16))
FASTPATH_MIN_PX  = int(_opt(["recognition"], ["fastpath_min_face_px"], 55))
FASTPATH_ENABLED = bool(_opt(["recognition"], ["fastpath_enabled"], True))
# 55-99px faces may fast-path too, but only on STRONGER evidence: both the
# similarity and the runner-up margin must clear an extra bonus. Confidence is
# carried by score+margin, not by a hard pixel cut-off that made the 8 MP
# upgrade useless for the back rows.
FASTPATH_LOW_DETAIL_BONUS = float(_opt(["recognition"], ["fastpath_low_detail_bonus"], 0.06))
# Evidence window auto-scales to the MEASURED per-student revisit interval
# (slow CPU + many faces → each student is re-evaluated only every ~15-20 s).
WINDOW_REVISITS       = int(_opt(["recognition"], ["window_revisits"], 4))
EVIDENCE_WINDOW_MAX_S = float(_opt(["recognition"], ["evidence_window_max_seconds"], 180))
CONFIRMED_RECHECK_S   = float(_opt(["recognition"], ["confirmed_recheck_seconds"], 60))
SAMPLE_FPS     = float(_opt(["recognition"], ["sample_fps"], 3))
COOLDOWN_S     = float(_opt(["recognition"], ["cooldown_seconds"], 60))
ONCE_PER_DAY   = bool(_opt(["recognition"], ["once_per_day"], True))
# A student whose event the cloud sent to REVIEW is not re-sent every cooldown —
# that flooded the Review queue with the same student every minute.
REVIEW_COOLDOWN_S = float(_opt(["recognition"], ["review_cooldown_seconds"], 900))
REVIEW_STRONGER_BY = float(_opt(["recognition"], ["review_resend_if_stronger_by"], 0.05))
DEBUG          = bool(_opt(["recognition"], ["debug_recognition"], os.environ.get("FACE_RECOGNITION_DEBUG") == "true"))

TRACK_TTL_S    = float(_opt(["tracking"], ["ttl_seconds"], 12.0))
IOU_MATCH      = float(_opt(["tracking"], ["iou_match"], 0.30))
CENTER_MATCH   = float(_opt(["tracking"], ["center_match_ratio"], 0.75))
HEALTH_CYCLES  = int(_opt(["tracking"], ["health_abnormal_cycles"], 3))

# ── Phase 1 / 2 speed optimisations ──────────────────────────────────
# Async attendance writer: recognition loop never blocks on SQLite writes.
DB_WRITE_QUEUE_MAX = int(_opt(["recognition"], ["db_write_queue_max"], 5000))
# Track-level embed cooldown: after N consecutive failed embeds (best < MIN_SIM)
# on the SAME track, pause embedding it for COOLDOWN_S so new faces get CPU.
# Prevents dozens of unknown/blurred/non-enrolled faces starving real students.
TRACK_EMBED_MAX_FAILS = int(_opt(["recognition"], ["track_embed_max_fails"], 3))
TRACK_EMBED_COOLDOWN_S = float(_opt(["recognition"], ["track_embed_cooldown_seconds"], 20.0))
# Batch ArcFace embeddings in ONE ONNX forward pass instead of one-per-face.
# Set to 1 to fall back to the legacy per-face path.
BATCH_EMBED_ENABLED = bool(_opt(["recognition"], ["batch_embed_enabled"], True))

RTSP_STALL_S   = float(_opt(["rtsp"], ["stall_seconds"], 8))
RTSP_STABLE_S  = float(_opt(["rtsp"], ["stable_seconds"], 10))
RTSP_BACKOFF   = [1, 2, 3, 5]
MAX_FRAME_AGE_S = float(_opt(["rtsp"], ["max_frame_age_seconds"], 2.0))
EXPECTED_MIN_W = int(_opt(["rtsp"], ["expected_min_width"], 1920))
HW_DECODE      = bool(_opt(["rtsp"], ["hw_decode"], True))
# High-resolution sources (4K/8 MP) never downgrade the detector input — that
# would throw away exactly the small-face detail the camera was bought for.
DET_KEEP_MIN_W = int(_opt(["face"], ["keep_det_size_min_width"], 2560))
DET_MIN_DETECTABLE_PX = 12   # SCRFD reliably detects faces ≥ ~12 px in detector input
STATUS_EVERY_S = 5.0


def _configure_ffmpeg_rtsp():
    """Low-latency TCP RTSP. FFmpeg <5 uses `stimeout`; >=5 renamed it `timeout`
    (and on <5 `timeout` would force LISTEN mode) — pick by the linked avformat."""
    if os.environ.get("OPENCV_FFMPEG_CAPTURE_OPTIONS"):
        return
    custom = _sect("rtsp").get("ffmpeg_options")
    if custom:
        os.environ["OPENCV_FFMPEG_CAPTURE_OPTIONS"] = str(custom); return
    major = 0
    m = re.search(r"avformat:\s+YES\s+\((\d+)\.", cv2.getBuildInformation())
    if m:
        major = int(m.group(1))
    timeout_opt = "timeout;5000000" if major >= 59 else "stimeout;5000000"
    os.environ["OPENCV_FFMPEG_CAPTURE_OPTIONS"] = (
        f"rtsp_transport;tcp|{timeout_opt}|reorder_queue_size;0|max_delay;500000|"
        f"fflags;nobuffer|flags;low_delay")


_configure_ffmpeg_rtsp()


# ------------------------------------------------------------- face engine
class FaceEngine:
    """Thin wrapper over InsightFace buffalo_l (SCRFD detection + ArcFace w600k_r50).
    Detection and recognition run separately so embeddings are only computed
    for eligible faces (saves ~60-100 ms per skipped face on CPU)."""

    def __init__(self):
        self._app = None
        self._lock = threading.Lock()
        self.det_size = DET_SIZE_CFG            # pixel BUDGET (det_size² pixels)
        self.det_input = (DET_SIZE_CFG, DET_SIZE_CFG)   # actual (w, h) fed to SCRFD
        self.source_wh: tuple[int, int] | None = None
        self.provider = "?"
        self.last_bench_ms: float | None = None
        self.hires_plan: list[tuple] = []        # (x1, y1, x2, y2, in_w, in_h) in source pixels
        self.hires_scale = 0.0
        self.last_hires_ms = 0.0
        self.last_hires_added = 0
        self.hires_idle = 0          # consecutive hires passes that added no face
        self.hires_skip = 0          # cycles skipped since the last hires pass

    @staticmethod
    def aspect_input(budget: int, w: int, h: int) -> tuple[int, int]:
        """Same pixel budget as budget², shaped like the source (multiples of 32).
        3840x2160 @640 → 864x480: no 44 % letterbox padding, faces 35 % larger."""
        if w <= 0 or h <= 0:
            return budget, budget
        r = w / h
        dw = int(round((budget * budget * r) ** 0.5 / 32.0)) * 32
        dh = int(round((budget * budget / r) ** 0.5 / 32.0)) * 32
        return max(dw, 128), max(dh, 128)

    def det_scale(self) -> float:
        if not self.source_wh:
            return 1.0
        return min(self.det_input[0] / self.source_wh[0], self.det_input[1] / self.source_wh[1])

    def min_detectable_face_px(self) -> int:
        return int(round(DET_MIN_DETECTABLE_PX / max(self.det_scale(), 1e-6)))

    def fit_source(self, w: int, h: int):
        """Match detector input to the stream aspect ratio (call once per source)."""
        self.source_wh = (w, h)
        self._prepare(self.aspect_input(self.det_size, w, h))

    def _prepare(self, det_input):
        app = self.app()
        with self._lock:
            app.prepare(ctx_id=0, det_size=tuple(det_input), det_thresh=DET_THRESH)
            self.det_input = tuple(det_input)
        self._plan_hires()

    def _plan_hires(self):
        """Back-row regions re-detected at a scale where a FAR_MIN_FACE_PX face is
        HIRES_TARGET_PX in the detector. Skipped when the full-frame pass is
        already that fine (e.g. a 720p sub-stream)."""
        self.hires_plan, self.hires_scale = [], 0.0
        if not HIRES_ENABLED or not self.source_wh:
            return
        w, h = self.source_wh
        scale = min(1.0, HIRES_TARGET_PX / max(FAR_MIN_FACE_PX, 1))
        if scale <= self.det_scale() * 1.1:
            return
        rects = []
        for roi in HIRES_ROIS or []:
            try:
                x1, y1, x2, y2 = (float(v) for v in roi)
            except (TypeError, ValueError):
                continue
            rx1, ry1 = int(max(0.0, x1) * w), int(max(0.0, y1) * h)
            rx2, ry2 = int(min(1.0, x2) * w), int(min(1.0, y2) * h)
            if rx2 - rx1 >= 64 and ry2 - ry1 >= 64:
                rects.append((rx1, ry1, rx2, ry2))
        area = sum((r[2] - r[0]) * (r[3] - r[1]) for r in rects)
        if area and area * scale * scale > HIRES_MAX_PIXELS:
            scale = (HIRES_MAX_PIXELS / area) ** 0.5
            print(f"[face] hires pass limited by hires_max_pixels → scale {scale:.2f} "
                  f"(faces < {HIRES_TARGET_PX / scale:.0f}px in the back rows may be missed)")
        if scale <= self.det_scale() * 1.1:
            return
        for rx1, ry1, rx2, ry2 in rects:
            iw = max(64, int(round((rx2 - rx1) * scale / 32.0)) * 32)
            ih = max(64, int(round((ry2 - ry1) * scale / 32.0)) * 32)
            self.hires_plan.append((rx1, ry1, rx2, ry2, iw, ih))
        self.hires_scale = scale

    def hires_min_detectable_px(self) -> int:
        return int(round(DET_MIN_DETECTABLE_PX / self.hires_scale)) if self.hires_scale else self.min_detectable_face_px()

    def app(self):
        with self._lock:
            if self._app is None:
                from insightface.app import FaceAnalysis
                import onnxruntime as ort
                available = ort.get_available_providers()
                # GPU first when present: CUDA (NVIDIA) or DirectML (any Windows GPU,
                # incl. Intel iGPU — `pip install onnxruntime-directml`). A slow
                # classroom CPU spends ~0.5-2.5 s per face embedding.
                order = {"cpu": [], "cuda": ["CUDAExecutionProvider"], "dml": ["DmlExecutionProvider"]}.get(
                    PROVIDER_PREF, ["CUDAExecutionProvider", "DmlExecutionProvider"])
                wanted = [p for p in order if p in available] + ["CPUExecutionProvider"]
                try:
                    self._app = FaceAnalysis(name="buffalo_l", providers=wanted,
                                             allowed_modules=["detection", "recognition"])
                    self._app.prepare(ctx_id=0, det_size=self.det_input, det_thresh=DET_THRESH)
                except Exception as error:  # noqa: BLE001
                    if wanted == ["CPUExecutionProvider"]:
                        raise
                    print(f"[face] {wanted[0]} failed ({error}) — falling back to CPU")
                    wanted = ["CPUExecutionProvider"]
                    self._app = FaceAnalysis(name="buffalo_l", providers=wanted,
                                             allowed_modules=["detection", "recognition"])
                    self._app.prepare(ctx_id=0, det_size=self.det_input, det_thresh=DET_THRESH)
                try:
                    self.provider = self._app.det_model.session.get_providers()[0]
                except Exception:  # noqa: BLE001
                    self.provider = wanted[0]
                print(f"[face] execution provider: {self.provider}  ·  det_input={self.det_input[0]}x{self.det_input[1]}")
                t0 = time.perf_counter()
                self._app.get(np.zeros((self.det_input[1], self.det_input[0], 3), dtype=np.uint8))
                print(f"[face] detection warm-up: {int((time.perf_counter() - t0) * 1000)} ms")
                try:  # warm the ArcFace session too so the first real face is not slow
                    from insightface.app.common import Face
                    dummy = Face(bbox=np.array([40, 40, 152, 152], dtype=np.float32), det_score=0.9,
                                 kps=np.array([[70, 80], [120, 80], [96, 105], [76, 130], [116, 130]], dtype=np.float32))
                    self._app.models["recognition"].get(np.zeros((200, 200, 3), dtype=np.uint8), dummy)
                except Exception:  # noqa: BLE001
                    pass
            return self._app

    def set_det_size(self, n: int):
        self.det_size = n
        w, h = self.source_wh or (n, n)
        self._prepare(self.aspect_input(n, w, h))

    def detect(self, img, hires=True):
        """Detection only → list of Face(bbox, kps, det_score) without embeddings.
        With a hires plan, the back-row regions are detected again at higher
        resolution; those detections replace overlapping full-frame ones."""
        app = self.app()
        from insightface.app.common import Face
        bboxes, kpss = app.det_model.detect(img, max_num=0, metric="default")
        faces = []
        for i in range(bboxes.shape[0]):
            faces.append(Face(bbox=bboxes[i, 0:4], kps=(kpss[i] if kpss is not None else None),
                              det_score=float(bboxes[i, 4])))
        if not (hires and self.hires_plan and self.source_wh
                and img.shape[1] == self.source_wh[0] and img.shape[0] == self.source_wh[1]):
            return faces
        if hires == "auto" and self.hires_idle >= HIRES_IDLE_CYCLES:
            self.hires_skip += 1
            if self.hires_skip < HIRES_IDLE_EVERY:
                self.last_hires_ms = 0.0; self.last_hires_added = 0
                return faces
        self.hires_skip = 0
        t0 = time.perf_counter()
        fine = []
        H, W = img.shape[:2]
        for x1, y1, x2, y2, iw, ih in self.hires_plan:
            crop = np.ascontiguousarray(img[y1:y2, x1:x2])
            b, k = app.det_model.detect(crop, input_size=(iw, ih), max_num=0, metric="default")
            for i in range(b.shape[0]):
                bx1, by1, bx2, by2 = b[i, 0:4]
                # A face cut by an inner ROI edge is left to the full-frame pass.
                if ((bx1 <= 2 and x1 > 0) or (by1 <= 2 and y1 > 0)
                        or (bx2 >= x2 - x1 - 3 and x2 < W) or (by2 >= y2 - y1 - 3 and y2 < H)):
                    continue
                bb = np.array([bx1 + x1, by1 + y1, bx2 + x1, by2 + y1], dtype=np.float32)
                kp = (k[i] + np.array([x1, y1], dtype=np.float32)) if k is not None else None
                fine.append(Face(bbox=bb, kps=kp, det_score=float(b[i, 4])))
        self.last_hires_added = 0
        if fine:
            merged = list(fine)
            fine_bbs = [tuple(f.bbox) for f in fine]
            for f in faces:
                if all(_iou(tuple(f.bbox), fb) < 0.3 for fb in fine_bbs):
                    merged.append(f)
            # Overlapping hires ROIs can report one face twice.
            merged.sort(key=lambda x: -x.det_score)
            kept = []
            for f in merged:
                if all(_iou(tuple(f.bbox), tuple(g.bbox)) < 0.4 for g in kept):
                    kept.append(f)
            self.last_hires_added = max(0, len(kept) - len(faces))
            faces = kept
        self.last_hires_ms = (time.perf_counter() - t0) * 1000
        if hires == "auto":
            was_idle = self.hires_idle >= HIRES_IDLE_CYCLES
            self.hires_idle = 0 if self.last_hires_added else self.hires_idle + 1
            if self.hires_idle == HIRES_IDLE_CYCLES:
                print(f"[HIRES] back-row pass found no extra faces in {HIRES_IDLE_CYCLES} cycles — "
                      f"now probing every {HIRES_IDLE_EVERY} cycles (saves ~{self.last_hires_ms:.0f} ms/cycle)")
            elif was_idle and not self.hires_idle:
                print(f"[HIRES] back-row pass found {self.last_hires_added} extra face(s) — running every cycle again")
        return faces

    def embed(self, img, face):
        """ArcFace embedding for ONE face (from the full-resolution frame via kps)."""
        app = self.app()
        app.models["recognition"].get(img, face)
        return getattr(face, "normed_embedding", None)

    def batch_embed(self, img, faces, small=None):
        """Batched ArcFace: one ONNX forward pass for many faces.

        Returns a list of L2-normalised float32 512-D vectors (or None per face
        if alignment/normalisation failed). For normal faces this is byte-exact
        equivalent of calling ``embed(img, f)`` in a loop — same alignment
        (``face_align.norm_crop``), same blob prep, same session.
        Faces flagged in ``small`` (FAR tier) are upsampled with bicubic instead
        of bilinear interpolation and, with far.flip_tta, averaged with their
        mirror image — both measurably steadier on 30-50 px faces.
        Wins ~30-50 ms per extra face on CPU by skipping Python↔C++ round-trips."""
        if not faces:
            return []
        from insightface.utils import face_align
        app = self.app()
        rec = app.models["recognition"]
        size = rec.input_size[0]
        small = small or [False] * len(faces)
        crops = []
        keep = []
        for i, f in enumerate(faces):
            kps = getattr(f, "kps", None)
            if kps is None:
                keep.append((i, None, None)); continue
            try:
                if small[i]:
                    M = face_align.estimate_norm(np.asarray(kps, dtype=np.float32), size)
                    aimg = cv2.warpAffine(img, M, (size, size), flags=cv2.INTER_CUBIC, borderValue=0.0)
                else:
                    aimg = face_align.norm_crop(img, landmark=kps, image_size=size)
            except Exception:  # noqa: BLE001
                keep.append((i, None, None)); continue
            j = len(crops); crops.append(aimg)
            jf = None
            if small[i] and FAR_FLIP_TTA:
                jf = len(crops); crops.append(cv2.flip(aimg, 1))
            keep.append((i, j, jf))
        out: list[np.ndarray | None] = [None] * len(faces)
        if not crops:
            return out
        with self._lock:
            feats = rec.get_feat(crops)
        for (i, j, jf) in keep:
            if j is None:
                continue
            v = np.asarray(feats[j], dtype=np.float32).reshape(-1)
            if jf is not None:
                v = v + np.asarray(feats[jf], dtype=np.float32).reshape(-1)
            if v.shape[0] != 512 or not np.isfinite(v).all():
                continue
            n = float(np.linalg.norm(v))
            if n == 0:
                continue
            # `normed_embedding` is a read-only @property on insightface.Face —
            # only the raw `embedding` is settable; the property computes
            # embedding / l2norm(embedding) on read.
            faces[i].embedding = v
            out[i] = v / n
        return out

    def get(self, img):
        return self.app().get(img)

    def benchmark(self, frame, runs=3):
        """REAL runtime path on a real frame → (median detect ms, median embed ms per face, faces)."""
        self.detect(frame)
        det_ts, emb_ts, n_faces = [], [], 0
        for _ in range(runs):
            t0 = time.perf_counter()
            faces = self.detect(frame, hires=False)   # full-frame cost decides the det_size fallback
            det_ts.append((time.perf_counter() - t0) * 1000)
            for f in faces[:MAX_EMBEDS]:
                t1 = time.perf_counter()
                self.embed(frame, f)
                emb_ts.append((time.perf_counter() - t1) * 1000)
            n_faces = len(faces)
        det_ms = statistics.median(det_ts)
        emb_ms = statistics.median(emb_ts) if emb_ts else 0.0
        self.last_bench_ms = det_ms + emb_ms * min(n_faces, MAX_EMBEDS)
        return det_ms, emb_ms, n_faces


ENGINE = FaceEngine()
DET_READY = threading.Event()   # set once the effective det_size is final


def face_app():
    return ENGINE.app()


_clahe = None


def preprocess(frame):
    """Optional CLAHE for backlit/overexposed feeds (recognition.clahe: true)."""
    global _clahe
    if not _sect("recognition").get("clahe"):
        return frame
    if _clahe is None:
        _clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
    lab = cv2.cvtColor(frame, cv2.COLOR_BGR2LAB)
    lab[:, :, 0] = _clahe.apply(lab[:, :, 0])
    return cv2.cvtColor(lab, cv2.COLOR_LAB2BGR)


# ------------------------------------------------------------------ enroll
def quality_check(img, faces, camera_domain: bool = False):
    if len(faces) == 0:
        return None, "No face visible"
    # Ignore small background faces: keep those at least 40% the size of the largest
    biggest = max(f.bbox[2] - f.bbox[0] for f in faces)
    main = [f for f in faces if (f.bbox[2] - f.bbox[0]) >= biggest * 0.4]
    if len(main) > 1:
        return None, "More than one clear face in the photo"
    f = main[0]
    w = f.bbox[2] - f.bbox[0]
    if w < 60:
        return None, "Face is too small — use a closer photo"
    # Sharpness measured on the FACE CROP only (background blur is fine).
    # Camera-domain crops (<ID>_cam*.jpg) are CCTV quality — relaxed threshold.
    x1, y1, x2, y2 = [max(int(v), 0) for v in f.bbox]
    crop = img[y1:y2, x1:x2]
    if crop.size and cv2.Laplacian(cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY), cv2.CV_64F).var() < (8 if camera_domain else 20):
        return None, "Face is blurred — upload a clearer photo"
    mean = img.mean()
    if mean < 35:
        return None, "Image is too dark"
    if mean > 228:
        return None, "Image is overexposed"
    return f, None


def enroll():
    """faces/<ID>.jpg, faces/<ID>_2.jpg, faces/<ID>_left.jpg … → several embeddings per student."""
    app = face_app()
    db: dict[str, list[np.ndarray]] = {}
    files = sorted(glob.glob(os.path.join(BASE, "faces", "*.*")))
    if not files:
        print("Put student photos in faces/<STUDENT_ID>.jpg first."); return
    ok = bad = 0
    for path in files:
        stem = os.path.splitext(os.path.basename(path))[0]
        sid = stem.split("_")[0]
        img = cv2.imread(path)
        if img is None:
            print(f"✗ {path}: unreadable"); bad += 1; continue
        faces = app.get(img)
        face, reason = quality_check(img, faces, camera_domain="_cam" in stem)
        if reason:
            print(f"✗ {path}: Face enrollment failed. Reason: {reason}"); bad += 1; continue
        emb = np.asarray(face.normed_embedding, dtype=np.float32)
        if not np.isfinite(emb).all() or np.linalg.norm(emb) == 0:
            print(f"✗ {path}: Face enrollment failed. Reason: invalid embedding"); bad += 1; continue
        db.setdefault(sid, []).append(emb)
        ok += 1
        print(f"✓ {sid}: enrolled ({len(db[sid])} photo(s){' · camera-domain' if '_cam' in stem else ''})")
    with open(EMB_FILE, "wb") as fh:
        pickle.dump({"version": 1, "model": "buffalo_l/arcface", "students": db}, fh)
    print(f"\nDone: {ok} photos enrolled, {bad} rejected, {len(db)} students → embeddings.pkl")
    _enroll_sanity(db)


def _enroll_sanity(db: dict):
    """Two DIFFERENT student IDs whose photos look like the same person almost
    always means a mixed-up/duplicated photo — the #1 cause of 'wrong student'
    or 'never recognised' in the field. Also flags photos of one student that
    disagree with each other (likely a wrong file under that ID)."""
    sids = list(db)
    dup = []
    for i in range(len(sids)):
        for j in range(i + 1, len(sids)):
            s = max(float(a @ b) for a in db[sids[i]] for b in db[sids[j]])
            if s >= 0.65:
                dup.append((sids[i], sids[j], s))
    for sid, embs in db.items():
        if len(embs) > 1:
            worst = min(float(a @ b) for k, a in enumerate(embs) for b in embs[k + 1:])
            if worst < 0.25:
                print(f"⚠ {sid}: its photos do not look like the same person (similarity {worst:.2f}) — check the files")
    if dup:
        print("\n⚠ POSSIBLE DUPLICATE / MIXED-UP PHOTOS (different IDs, same face):")
        for a, b, s in sorted(dup, key=lambda d: -d[2]):
            print(f"   {a}  ↔  {b}   similarity={s:.2f}")
        print("   Fix the photo files (one student per ID) and run enroll again.")
    else:
        print("✓ Sanity: no duplicate faces across student IDs")


# ------------------------------------------------------------------- queue
def q_conn():
    c = sqlite3.connect(QUEUE_DB, timeout=30)
    c.execute("""CREATE TABLE IF NOT EXISTS q (
        event_uid TEXT PRIMARY KEY, camera_id TEXT, device_key TEXT,
        payload TEXT, status TEXT DEFAULT 'PENDING', attempts INT DEFAULT 0,
        created_at TEXT)""")
    with QUEUE_SCHEMA_LOCK:
        columns = {row[1] for row in c.execute("PRAGMA table_info(q)")}
        for name, sql_type in (("next_retry_at", "REAL DEFAULT 0"), ("last_response", "TEXT DEFAULT ''")):
            if name not in columns:
                c.execute(f"ALTER TABLE q ADD COLUMN {name} {sql_type}")
        c.commit()
    return c


def q_push(camera, payload):
    c = q_conn()
    c.execute("INSERT OR IGNORE INTO q (event_uid,camera_id,device_key,payload,status,attempts,created_at) VALUES (?,?,?,?,?,0,?)",
              (payload["event_uid"], camera["camera_id"], camera["device_key"],
               json.dumps(payload), "PENDING", datetime.now(IST).isoformat()))
    c.commit(); c.close()


# ── Async attendance writer: recognition loop never blocks on SQLite ──
# Phase 1 optimisation. `q_push_async` returns immediately (drops to
# blocking `q_push` only if the in-memory buffer is full — attendance
# events must never be lost). The drainer thread persists to SQLite.
_WRITE_QUEUE: "queue.Queue[tuple[dict, dict]]" = queue.Queue(maxsize=DB_WRITE_QUEUE_MAX)
_WRITE_QUEUE_DROPPED = 0


def q_push_async(camera, payload):
    """Non-blocking enqueue for the recognition hot path. Falls back to
    synchronous write only when the drainer is far behind (queue full) so we
    never lose an attendance event."""
    try:
        _WRITE_QUEUE.put_nowait((camera, payload))
    except queue.Full:
        # Drainer is far behind — persist synchronously to guarantee delivery.
        q_push(camera, payload)


def q_write_worker():
    while True:
        try:
            cam, payload = _WRITE_QUEUE.get()
            q_push(cam, payload)
        except Exception as error:  # noqa: BLE001
            print(f"[WRITE_QUEUE_ERROR] {error}")


def write_queue_depth() -> int:
    return _WRITE_QUEUE.qsize()


def sync_worker():
    while True:
        try:
            sync_once()
        except Exception as error:
            print(f"[SYNC_ERROR] {error}")
        time.sleep(3)


def sync_once(post=None):
    """Deliver a batch without holding a SQLite write lock over network calls."""
    post = post or requests.post
    c = q_conn()
    rows = c.execute("SELECT event_uid, device_key, payload, attempts FROM q "
                     "WHERE status IN ('PENDING','RETRYING') AND COALESCE(next_retry_at,0)<=? "
                     "ORDER BY next_retry_at,created_at LIMIT 20", (time.time(),)).fetchall()
    c.close()
    for uid, key, payload, attempts in rows:
        body = json.loads(payload)
        sid, scope = body.get("student_id"), body.get("dedupe_scope", "")
        state, detail, response = "RETRYING", "", {}
        try:
            r = post(f"{CFG['api_base']}/api/v1/attendance/face-recognition",
                     json=body, headers={"X-Device-Key": key}, timeout=15)
            if r.status_code == 200:
                data = r.json()
                response = data
                status = data.get("attendance_status", "INVALID_RESPONSE")
                detail = str(data.get("detail", ""))[:300]
                if (data.get("success") is True and data.get("attendance_id")
                        and status in ("PRESENT", "LATE", "ALREADY_MARKED")):
                    state = "SYNCED"
                    DEDUPE.mark(sid, time.time(), scope)
                    print(f"[ATTENDANCE_SAVED] student={sid} status={status} attendance_id={data['attendance_id']}")
                elif status in ("PENDING_REVIEW", "LOW_CONFIDENCE", "OUTSIDE_WINDOW", "UNKNOWN", "STUDENT_INACTIVE"):
                    state = "NEEDS_REVIEW"
                    print(f"[ATTENDANCE_REVIEW] student={sid} status={status} detail={detail}")
                elif status in ("AI_ATTENDANCE_DISABLED", "CAMERA_DISABLED", "RECOGNITION_DISABLED"):
                    state = "BLOCKED"
                    print(f"[ATTENDANCE_BLOCKED] student={sid} status={status} detail={detail}")
                elif status == "EXIT_LOGGED" and data.get("success") is True:
                    state = "EXIT_LOGGED"
                    print(f"[EXIT_LOGGED] student={sid} attendance_created=false")
                elif status == "EVENT_ALREADY_PROCESSED":
                    state = "ACK_UNKNOWN"
                    print(f"[ATTENDANCE_UNVERIFIED] student={sid} detail={detail}")
                else:
                    raise RuntimeError(f"Unrecognized server acknowledgment: {status}")
            elif r.status_code in (400, 422):
                state = "REJECTED"
                response = {"http_status": r.status_code, "detail": r.text[:300]}
                print(f"[ATTENDANCE_REJECTED] student={sid} HTTP={r.status_code} detail={r.text[:300]}")
            else:
                raise RuntimeError(f"HTTP {r.status_code}: {r.text[:200]}")
        except Exception as error:
            response = {"detail": str(error)[:300]}
            print(f"[ATTENDANCE_RETRY] student={sid} event={uid} error={error}")
        c = q_conn()
        retry_at = time.time() + min(2 ** min(attempts + 1, 8), 300) if state == "RETRYING" else 0
        c.execute("UPDATE q SET status=?, attempts=attempts+1, next_retry_at=?, last_response=? WHERE event_uid=?",
                  (state, retry_at, json.dumps(response), uid))
        c.commit(); c.close()
        if state != "RETRYING":
            DEDUPE.release(sid, scope, uid, cooldown=(state != "SYNCED"), review=(state == "NEEDS_REVIEW"),
                           score=(body.get("diagnostics") or {}).get("best_score"))


def snapshot_worker():
    """Uploads each camera's latest frame to the cloud Live View panel."""
    lv = CFG.get("live_view") or {}
    if not lv.get("enabled", True):
        return
    interval = max(int(lv.get("interval_seconds", 3)), 2)
    quality = int(lv.get("jpeg_quality", 65))
    max_w = int(lv.get("max_width", 960))
    while True:
        for cam in CFG["cameras"]:
            frame = cam.get("_frame")
            if frame is None:
                continue
            try:
                h, w = frame.shape[:2]
                if w > max_w:
                    frame = cv2.resize(frame, (max_w, int(h * max_w / w)))
                ok, buf = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, quality])
                if not ok:
                    continue
                requests.post(
                    f"{CFG['api_base']}/api/v1/attendance/camera-snapshot",
                    params={"camera_id": cam["camera_id"]},
                    data=buf.tobytes(),
                    headers={"X-Device-Key": cam["device_key"], "Content-Type": "image/jpeg"},
                    timeout=10)
            except Exception:  # noqa: BLE001
                pass
        time.sleep(interval)


def heartbeat_worker():
    while True:
        for cam in CFG["cameras"]:
            try:
                check_cloud(cam)
            except Exception as error:
                print(f"[CLOUD_CHECK_FAILED] camera={cam['camera_id']} error={error}")
        time.sleep(15)


def check_cloud(cam):
    r = requests.post(f"{CFG['api_base']}/api/v1/attendance/camera-heartbeat",
                      json={"camera_id": cam["camera_id"], "fps": cam.get("_fps", 0),
                            "rtsp_connected": cam.get("_connected", False),
                            "detections": cam.pop("_det_count", 0), "agent_version": AGENT_VERSION},
                      headers={"X-Device-Key": cam["device_key"]}, timeout=10)
    r.raise_for_status()
    data = r.json()
    cam["_attendance_policy"] = data.get("attendance_policy") or {}
    # Optional class-only gallery filter (Phase 1). Cloud can send `active_students`
    # (student IDs currently expected at this camera — e.g., the ongoing class).
    # When present, the recognition worker matches only against those embeddings,
    # cutting matmul cost + look-alike collisions. Absent → global gallery.
    active = data.get("active_students")
    if isinstance(active, list):
        cam["_active_students"] = {str(s) for s in active}
    elif "active_students" in data and active is None:
        cam.pop("_active_students", None)
    lp = data.get("local_ai_policy") or {}
    if not cam.get("_policy_logged"):
        cam["_policy_logged"] = True
        print(f"[CLOUD_POLICY] camera={cam['camera_id']} local_ai_policy={json.dumps(lp, default=str)[:600]}")
    supported = POLICY_VERSION in (lp.get("supported_versions") or [lp.get("version")])
    if not supported:
        print(f"[CLOUD_UPDATE_REQUIRED] camera={cam['camera_id']} cloud does not support {POLICY_VERSION}; "
              "local confirmations may be sent to review. Update the cloud application too.")
    policy = cam["_attendance_policy"]
    if policy and (not policy.get("ai_enabled") or not policy.get("camera_enabled")):
        print(f"[ATTENDANCE_BLOCKED] camera={cam['camera_id']} AI or camera attendance is OFF in school settings")
    if policy and attendance_scope(cam).endswith(":outside:ENTRY"):
        print(f"[OUTSIDE_WINDOW] camera={cam['camera_id']} IST={datetime.now(IST).strftime('%H:%M')} "
              f"AM={policy.get('attendance_start')}-{policy.get('attendance_close')} "
              f"PM={policy.get('pm_attendance_start')}-{policy.get('pm_attendance_close')} "
              f"pm_enabled={policy.get('afternoon_enabled')} — no automatic present mark outside these windows")
    return supported


# --------------------------------------------------------------- embeddings
def load_embeddings():
    """Return (ids_flat, mat_flat, sid_index): one row per embedding (a student
    with 3 photos has 3 rows); sid_index maps sid → row indices so matching takes
    the MAX per student, then a top-2 margin between DIFFERENT students."""
    with open(EMB_FILE, "rb") as fh:
        data = pickle.load(fh)
    ids_flat, mat, sid_index, skipped = [], [], {}, 0
    for sid, embs in data["students"].items():
        for e in embs:
            v = np.asarray(e, dtype=np.float32).reshape(-1)
            n = float(np.linalg.norm(v))
            if v.shape[0] != 512 or not np.isfinite(v).all() or n == 0:
                skipped += 1; continue
            v = v / n  # L2-normalise (old pickles may not be unit length)
            sid_index.setdefault(sid, []).append(len(mat))
            ids_flat.append(sid); mat.append(v)
    print(f"[embeddings] {len(sid_index)} students · {len(mat)} embeddings loaded"
          f" (avg {len(mat) / max(1, len(sid_index)):.1f} per student)"
          + (f" · {skipped} invalid skipped" if skipped else ""))
    return ids_flat, (np.stack(mat) if mat else np.zeros((0, 512), dtype=np.float32)), sid_index


def normalize_embedding(emb):
    """L2-unit float32 vector or None if invalid (NaN/inf/zero-norm/wrong dim)."""
    if emb is None:
        return None
    v = np.asarray(emb, dtype=np.float32).reshape(-1)
    if v.shape[0] != 512 or not np.isfinite(v).all():
        return None
    n = float(np.linalg.norm(v))
    if n == 0:
        return None
    return v / n


def match_embedding(emb, mat, sid_index):
    """Cosine similarity vs every stored embedding, MAX per student (multi-photo
    support), ranked → (best_sid, best, second_sid, second, margin)."""
    sims = mat @ emb
    per_student = {sid: float(sims[rows].max()) for sid, rows in sid_index.items()}
    ranked = sorted(per_student.items(), key=lambda kv: kv[1], reverse=True)
    best_sid, best = ranked[0]
    second_sid, second = ranked[1] if len(ranked) > 1 else (None, 0.0)
    return best_sid, best, second_sid, second, best - second


def gallery_for_camera(cam, mat, sid_index):
    """Return (mat_sub, sid_index_sub) filtered to `_active_students`, or the
    unfiltered pair when the cloud has not narrowed the gallery. Cached per
    camera under `_gallery` so we don't rebuild the slice every recognition
    cycle — invalidated automatically when the active set changes."""
    active = cam.get("_active_students")
    if not active:
        return mat, sid_index
    cached = cam.get("_gallery")
    if cached and cached[0] is active:
        return cached[1], cached[2]
    matching = [(sid, rows) for sid, rows in sid_index.items() if sid in active]
    if not matching:
        return mat, sid_index   # class roster not enrolled yet → don't blind the camera
    row_ids = []
    sub_index: dict[str, list[int]] = {}
    for sid, rows in matching:
        sub_index[sid] = list(range(len(row_ids), len(row_ids) + len(rows)))
        row_ids.extend(rows)
    mat_sub = mat[row_ids]
    cam["_gallery"] = (active, mat_sub, sub_index)
    return mat_sub, sub_index


def face_quality(px: int) -> str:
    if px < 50: return "VERY_SMALL"
    if px < 70: return "SMALL"
    if px < 100: return "USABLE_LOW_DETAIL"
    if px < 150: return "GOOD"
    return "VERY_GOOD"


# -------------------------------------------------------------- RTSP reader
class RtspReader(threading.Thread):
    """Owns the ONE VideoCapture for a camera. Reads continuously so FFmpeg never
    accumulates stale frames; publishes only the latest frame. On stream loss it
    releases the capture, reconnects with 1→2→3→5 s backoff and flags a tracker
    reset that the AI worker applies on the first fresh frame."""

    def __init__(self, cam):
        super().__init__(daemon=True, name=f"rtsp-{cam['camera_id']}")
        self.cam = cam
        self.lock = threading.Lock()
        self.frame = None
        self.frame_ts = 0.0
        self.seq = 0
        self.connected = False
        self.reset_pending = False
        self.downtime_ms = 0
        self.read_ms = 0.0
        self.info = None            # (w, h, fps) from the stream header
        self.info_printed = False
        self.hw_accel = "SOFTWARE"
        self.ever_connected = False
        self._drop_at: float | None = None
        self.stop_evt = threading.Event()

    def take_latest(self, after_seq):
        with self.lock:
            if self.frame is None or self.seq <= after_seq:
                return None, 0.0, after_seq, None
            recovery = None
            if self.reset_pending:
                recovery = self.downtime_ms; self.reset_pending = False
            return self.frame, self.frame_ts, self.seq, recovery

    def peek(self):
        with self.lock:
            return self.frame

    def print_camera_info(self):
        """[CAMERA] line exactly once per camera, after the effective det_size is known."""
        with self.lock:
            if self.info_printed or not self.info:
                return
            self.info_printed = True
            w, h, fps = self.info
        if ENGINE.source_wh is None and w and h:
            ENGINE.fit_source(w, h)      # camera came up after the startup benchmark
        scale = ENGINE.det_scale()
        print(f"[CAMERA] camera={self.cam['camera_id']} resolution={w}x{h} fps={fps:.1f} "
              f"decode={self.hw_accel} det_input={ENGINE.det_input[0]}x{ENGINE.det_input[1]} "
              f"det_scale={scale:.3f} min_detectable_face≈{ENGINE.min_detectable_face_px()}px "
              f"(min_face={MIN_FACE_PX}px → {MIN_FACE_PX * scale:.1f}px in detector)")
        if ENGINE.hires_plan:
            print(f"[CAMERA] camera={self.cam['camera_id']} hires_back_rows=ON scale={ENGINE.hires_scale:.2f} "
                  f"min_detectable_face≈{ENGINE.hires_min_detectable_px()}px far_tier={FAR_MIN_FACE_PX}-{MIN_FACE_PX - 1}px "
                  f"(multi-frame aggregated)")
        floor = ENGINE.hires_min_detectable_px() if ENGINE.hires_plan else ENGINE.min_detectable_face_px()
        if floor > FAR_MIN_FACE_PX:
            print(f"[CAMERA_WARNING] DETECTOR_TOO_COARSE camera={self.cam['camera_id']} faces between "
                  f"{FAR_MIN_FACE_PX} and {floor}px will flicker in detection — "
                  f"raise face.hires_max_pixels / face.det_size (CPU cost grows with pixels)")
        if w < EXPECTED_MIN_W:
            print(f"[CAMERA_WARNING] LOW_RESOLUTION_STREAM camera={self.cam['camera_id']} "
                  f"resolution={w}x{h} expected_min_width={EXPECTED_MIN_W} "
                  f"— use the main stream (subtype=0) for small classroom faces")

    def _log(self, msg):
        print(f"[{self.cam['camera_id']}] {msg}")

    def _open(self):
        """HW-accelerated decode when available (D3D11VA/DXVA on Windows, VAAPI on
        Linux) — software-decoding a 4K/8 MP stream at 25 fps starves InsightFace
        of CPU. OpenCV falls back to software automatically. Numeric URLs like "0"
        open a local USB/webcam directly."""
        url = str(self.cam["rtsp_url"]).strip()
        if url.isdigit():
            self.hw_accel = "LOCAL_CAM"
            return cv2.VideoCapture(int(url))
        cap = None
        if HW_DECODE and hasattr(cv2, "CAP_PROP_HW_ACCELERATION"):
            try:
                cap = cv2.VideoCapture(url, cv2.CAP_FFMPEG,
                                       [cv2.CAP_PROP_HW_ACCELERATION, cv2.VIDEO_ACCELERATION_ANY])
                if cap.isOpened():
                    code = int(cap.get(cv2.CAP_PROP_HW_ACCELERATION))
                    names = {0: "SOFTWARE", 1: "HW_ANY", 2: "D3D11", 3: "VAAPI", 4: "MFX"}
                    self.hw_accel = names.get(code, f"HW_{code}")
                else:
                    cap.release(); cap = None
            except Exception:  # noqa: BLE001
                cap = None
        if cap is None:
            cap = cv2.VideoCapture(url, cv2.CAP_FFMPEG)
            self.hw_accel = "SOFTWARE"
        return cap

    def run(self):
        cam = self.cam
        attempt = 0
        retrieve_every = 1.0 / max(SAMPLE_FPS * 2, 6)
        while not self.stop_evt.is_set():
            cap = self._open()
            try: cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
            except Exception: pass
            if not cap.isOpened():
                cap.release()
                wait = RTSP_BACKOFF[min(attempt, len(RTSP_BACKOFF) - 1)]; attempt += 1
                self._log(f"RTSP connect failed — retrying in {wait}s")
                if attempt == 1:
                    self._log("  Hint: verify the URL in VLC (Media → Open Network Stream).")
                    self._log("  Hint: check firewall/NAT — the PC must reach the camera on TCP 554.")
                time.sleep(wait); continue
            try:
                self.info = (int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)),
                             float(cap.get(cv2.CAP_PROP_FPS) or 0.0))
            except Exception:  # noqa: BLE001
                self.info = None
            self._log(f"RTSP connected (TCP, decode={self.hw_accel})")
            connected_at = time.time(); got_frame = False; last_ok = time.time(); fails = 0
            last_retrieve = 0.0; frames = 0; t0 = time.time()
            while not self.stop_evt.is_set():
                t_read = time.perf_counter()
                ok = cap.grab()
                if not ok:
                    fails += 1
                    if fails >= 5 or time.time() - last_ok > RTSP_STALL_S:
                        break
                    time.sleep(0.02); continue
                fails = 0; last_ok = time.time()
                if time.time() - last_retrieve < retrieve_every:
                    continue
                ok2, frame = cap.retrieve()
                self.read_ms = (time.perf_counter() - t_read) * 1000
                if not ok2 or frame is None or frame.size == 0:
                    continue
                last_retrieve = time.time()
                now = time.time()
                if not got_frame:
                    got_frame = True
                    if self.info is None or self.info[0] == 0:
                        self.info = (frame.shape[1], frame.shape[0], self.info[2] if self.info else 0.0)
                    if DET_READY.is_set():
                        self.print_camera_info()
                with self.lock:
                    self.frame = frame; self.frame_ts = now; self.seq += 1
                    if self._drop_at is not None:
                        self.downtime_ms = int((now - self._drop_at) * 1000)
                        self.reset_pending = True
                        self._drop_at = None
                    self.connected = True; self.ever_connected = True
                cam["_frame"] = frame; cam["_connected"] = True
                frames += 1
                if now - t0 >= 5:
                    cam["_fps"] = round(frames / (now - t0), 1); frames = 0; t0 = now
            # ── stream lost: release capture, mark dropped, back off ────────
            with self.lock:
                self.connected = False
                self._drop_at = time.time()
            cam["_connected"] = False
            cap.release(); cap = None
            self._log("stream dropped — reconnecting")
            print(f"[RTSP_RECOVERY] camera={cam['camera_id']} status=DROPPED")
            stable = got_frame and (time.time() - connected_at) >= RTSP_STABLE_S
            attempt = 0 if stable else attempt + 1
            wait = RTSP_BACKOFF[min(attempt, len(RTSP_BACKOFF) - 1)]
            time.sleep(wait)


# ----------------------------------------------------------------- tracker
def _iou(a, b):
    ax1, ay1, ax2, ay2 = a; bx1, by1, bx2, by2 = b
    ix1, iy1 = max(ax1, bx1), max(ay1, by1); ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    inter = max(0, ix2 - ix1) * max(0, iy2 - iy1)
    ua = (ax2 - ax1) * (ay2 - ay1) + (bx2 - bx1) * (by2 - by1) - inter
    return inter / ua if ua > 0 else 0.0


def _center_ratio(a, b):
    """Centre distance divided by the larger face size (position continuity when
    IoU fails because the AI cycle is slow and the student moved)."""
    acx, acy = (a[0] + a[2]) / 2, (a[1] + a[3]) / 2
    bcx, bcy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
    # Floor of 40 px: a 30 px back-bench face nodding by 25 px is still the same
    # seat (neighbours sit ~3 face-widths apart, so this cannot bridge seats).
    size = max(a[2] - a[0], a[3] - a[1], b[2] - b[0], b[3] - b[1], 40)
    return ((acx - bcx) ** 2 + (acy - bcy) ** 2) ** 0.5 / size


class FaceTracker:
    """Wall-clock IoU/centre tracker. Only TEMPORARY state lives here — it is safe
    to reset() at any time; student embeddings and attendance dedupe live outside.
    Lifecycle: NEW → ACTIVE → CANDIDATE → CONFIRMED → EXPIRED."""

    def __init__(self, cam_id: str):
        self.cam_id = cam_id
        self.tracks: dict[int, dict] = {}
        self.lost: dict[int, dict] = {}       # expired CANDIDATE tracks kept for seat re-attachment
        self.next_id = 1
        self.cycle_ema: float | None = None   # seconds per AI cycle (adaptive TTL)
        self.revisit_ema: float | None = None # seconds between two evaluations of the SAME student
        self.abnormal_cycles = 0
        self.resets = 0
        self.reattached = 0

    def effective_ttl(self) -> float:
        return max(TRACK_TTL_S, 3.0 * (self.cycle_ema or 0.0))

    def evidence_window(self) -> float:
        """Confirmation window covers WINDOW_REVISITS evaluations of one student at
        the MEASURED throughput (never below the configured seconds, capped)."""
        return min(EVIDENCE_WINDOW_MAX_S, max(WINDOW_SECONDS, WINDOW_REVISITS * (self.revisit_ema or 0.0)))

    def note_cycle(self, seconds: float):
        self.cycle_ema = seconds if self.cycle_ema is None else 0.7 * self.cycle_ema + 0.3 * seconds

    def note_budget(self, eligible: int, embedded: int, seconds: float):
        revisit = seconds * max(1.0, eligible / max(embedded, 1))
        self.revisit_ema = revisit if self.revisit_ema is None else 0.7 * self.revisit_ema + 0.3 * revisit

    def reset(self, reason: str):
        for tid in list(self.tracks):
            self._expire(tid, reason)
        self.tracks = {}
        self.lost = {}
        self.abnormal_cycles = 0
        self.resets += 1

    def _expire(self, tid, reason):
        tk = self.tracks.pop(tid, None)
        if tk is not None:
            if DEBUG or reason != "TTL":
                print(f"[TRACK] camera={self.cam_id} id={tid} status=EXPIRED reason={reason} "
                      f"last_state={tk['state']}" + (f" student={tk['confirmed_sid']}" if tk["confirmed_sid"] else ""))
            if (reason == "TTL" and tk["state"] == "CANDIDATE"
                    and (any(h[1] for h in tk["history"]) or tk.get("agg"))):
                tk["lost_at"] = tk["last_seen"]
                self.lost[tid] = tk

    def expire_stale(self, now: float):
        ttl = self.effective_ttl()
        for tid in [t for t, tk in self.tracks.items() if now - tk["last_seen"] > ttl]:
            self._expire(tid, "TTL")
        keep = self.evidence_window()
        for tid in [t for t, tk in self.lost.items()
                    if now - tk["lost_at"] > (max(keep, FAR_WINDOW_S) if tk.get("agg") else keep)]:
            self.lost.pop(tid, None)

    def _reattach(self, bb, now: float):
        """A face reappearing at the seat of a recently lost CANDIDATE inherits its
        evidence instead of restarting from zero (detection flicker on small faces)."""
        best_tid, best_cr = None, CENTER_MATCH
        size = bb[2] - bb[0]
        for tid, tk in self.lost.items():
            lw = tk["bbox"][2] - tk["bbox"][0]
            if not 0.6 <= size / max(lw, 1) <= 1.6:
                continue
            cr = _center_ratio(bb, tk["bbox"])
            if cr <= best_cr:
                best_tid, best_cr = tid, cr
        if best_tid is None:
            return None
        tk = self.lost.pop(best_tid)
        tk.update(bbox=bb, last_seen=now, state="CANDIDATE")
        tk["seen"] += 1
        self.tracks[best_tid] = tk
        self.reattached += 1
        print(f"[TRACK] camera={self.cam_id} id={best_tid} status=REATTACHED gap_s={now - tk['lost_at']:.1f} "
              f"evidence={sum(1 for h in tk['history'] if h[1])} size={size}px")
        return best_tid

    def associate(self, bboxes: list[tuple], now: float) -> list[int]:
        """One-to-one greedy matching (IoU, else centre distance). Every unmatched
        face gets a NEW track — recognition never waits for a pre-existing track."""
        pairs = []
        for fi, bb in enumerate(bboxes):
            for tid, tk in self.tracks.items():
                iou = _iou(bb, tk["bbox"])
                if iou >= IOU_MATCH:
                    pairs.append((1.0 + iou, fi, tid)); continue
                cr = _center_ratio(bb, tk["bbox"])
                if cr <= CENTER_MATCH:
                    pairs.append((1.0 - cr, fi, tid))
        pairs.sort(reverse=True)
        assigned: dict[int, int] = {}; used_tracks = set()
        for _, fi, tid in pairs:
            if fi in assigned or tid in used_tracks:
                continue
            assigned[fi] = tid; used_tracks.add(tid)
        out = []
        for fi, bb in enumerate(bboxes):
            tid = assigned.get(fi)
            if tid is None:
                tid = self._reattach(bb, now)
            if tid is None:
                tid = self.next_id; self.next_id += 1
                self.tracks[tid] = {"bbox": bb, "last_seen": now, "created": now, "state": "NEW",
                                    "history": [], "confirmed_sid": None, "last_reason": None,
                                    "last_recog_log": 0.0, "last_nc_log": 0.0, "last_eval": 0.0, "seen": 1,
                                    "embed_fails": 0, "embed_cooldown_until": 0.0, "agg": []}
                if DEBUG:
                    print(f"[TRACK] camera={self.cam_id} id={tid} status=CREATED "
                          f"size={bb[2] - bb[0]}px quality={face_quality(bb[2] - bb[0])}")
            else:
                tk = self.tracks[tid]
                tk["bbox"] = bb; tk["last_seen"] = now; tk["seen"] += 1
                if tk["state"] == "NEW":
                    tk["state"] = "ACTIVE"
            out.append(tid)
        return out

    def health_check(self, faces_detected: int) -> bool:
        """faces>0 but zero tracks for HEALTH_CYCLES consecutive cycles → reset temp state."""
        if faces_detected > 0 and not self.tracks:
            self.abnormal_cycles += 1
        else:
            self.abnormal_cycles = 0
        if self.abnormal_cycles >= HEALTH_CYCLES:
            print(f"[TRACK_HEALTH] abnormal_state=true detected={faces_detected} active_tracks=0 "
                  f"consecutive_cycles={self.abnormal_cycles}")
            self.reset("HEALTH_RESET")
            print("[TRACK_HEALTH] tracker_reset=true")
            print("[TRACK_HEALTH] resumed=true")
            return True
        return False


# ----------------------------------------------------------- recognition
def attendance_scope(cam, when=None):
    when = when or datetime.now(IST)
    policy = cam.get("_attendance_policy") or {}
    hhmm = when.strftime("%H:%M")
    session = "outside" if policy else "unverified"
    if policy.get("attendance_start", "99:99") <= hhmm <= policy.get("attendance_close", ""):
        session = "morning"
    elif (policy.get("afternoon_enabled") and
          policy.get("pm_attendance_start", "99:99") <= hhmm <= policy.get("pm_attendance_close", "")):
        session = "afternoon"
    return f"{when.strftime('%Y-%m-%d')}:{session}:{cam.get('direction', 'ENTRY')}"


class AttendanceDedupe:
    """Pending deliveries are not attendance. Only a saved server record is final.
    Keys include the capture date/session/direction, not the later sync date."""

    def __init__(self):
        self.last_push: dict[str, float] = {}
        self.marked_day: dict[str, str] = {}
        self.session_confirmed: set[str] = set()
        self.pending = {}
        self.review_until: dict[tuple, float] = {}
        self.review_score: dict[tuple, float] = {}   # best cosine of the event now in review
        self.lock = threading.Lock()

    def _reason(self, sid, now, scope, best=None):
        key = (scope, sid)
        if key in self.pending:
            return "PENDING_DELIVERY"
        if ONCE_PER_DAY and key in self.marked_day and ":unverified:" not in scope and not scope.endswith(":EXIT"):
            return "SAVED_THIS_SESSION"
        # Clearly stronger evidence than the reviewed event may still go through.
        if now < self.review_until.get(key, 0.0) and not (
                best is not None and best >= self.review_score.get(key, 1.0) + REVIEW_STRONGER_BY):
            return "IN_REVIEW"
        if now - self.last_push.get(key, 0.0) < COOLDOWN_S:
            return "COOLDOWN"
        return None

    def already_marked(self, sid: str, now: float, scope="") -> str | None:
        with self.lock:
            return self._reason(sid, now, scope)

    def reserve(self, sid, now, scope, uid, best=None):
        with self.lock:
            reason = self._reason(sid, now, scope, best)
            if not reason:
                self.pending[(scope, sid)] = uid
            return reason

    def mark(self, sid: str, now: float, scope=""):
        with self.lock:
            self.last_push[(scope, sid)] = now
            self.marked_day[(scope, sid)] = True
            self.session_confirmed.add(sid)

    def release(self, sid, scope, uid, cooldown=False, review=False, score=None):
        with self.lock:
            if self.pending.get((scope, sid)) == uid:
                self.pending.pop((scope, sid), None)
            if cooldown:
                self.last_push[(scope, sid)] = time.time()
            if review:
                self.review_until[(scope, sid)] = time.time() + REVIEW_COOLDOWN_S
                if score is not None:
                    self.review_score[(scope, sid)] = float(score)

    def restore(self):
        """Rebuild dedupe state from queue.db so an agent restart (crash loop,
        PC reboot) does not re-send every student already saved or in review."""
        c = q_conn()
        today = datetime.now(IST).strftime("%Y-%m-%d")
        rows = c.execute("SELECT event_uid, payload, status, created_at FROM q "
                         "WHERE status IN ('PENDING','RETRYING') OR created_at >= ?", (today,)).fetchall()
        c.close()
        saved = review = 0
        with self.lock:
            for uid, payload, status, created in rows:
                body = json.loads(payload)
                key = (body.get("dedupe_scope", ""), body.get("student_id"))
                if status in ("PENDING", "RETRYING"):
                    self.pending[key] = uid
                elif status == "SYNCED":
                    self.marked_day[key] = True; self.session_confirmed.add(key[1]); saved += 1
                elif status == "NEEDS_REVIEW":
                    try:
                        t = datetime.fromisoformat(created).timestamp()
                    except (TypeError, ValueError):
                        t = time.time()
                    self.review_until[key] = max(self.review_until.get(key, 0.0), t + REVIEW_COOLDOWN_S); review += 1
                    sc = (body.get("diagnostics") or {}).get("best_score")
                    if sc is not None:
                        self.review_score[key] = max(self.review_score.get(key, 0.0), float(sc))
        if saved or review:
            print(f"[DEDUPE_RESTORED] saved_today={saved} in_review_today={review} pending={len(self.pending)}")


DEDUPE = AttendanceDedupe()


def evaluate_track(tk: dict, sid: str, best: float, second: float, margin: float,
                   fw: int, now: float, window_s: float | None = None) -> tuple[str, str | None, int]:
    """Multi-frame confirmation on one track → (decision, reason, hits).
    Every recognition attempt enters the window (unknown = None) so a student
    must WIN repeatedly, not just accumulate lucky frames over minutes.
    `window_s` is the throughput-scaled evidence window (FaceTracker.evidence_window)."""
    if fw < MIN_FACE_PX:
        return "NOT_CONFIRMED", "FACE_TOO_SMALL", 0
    low_detail = fw < 100
    min_sim = MIN_SIM + (LOW_DETAIL_SIM_BONUS if low_detail else 0.0)
    req_hits = REQ_HITS + (LOW_DETAIL_EXTRA_HITS if low_detail else 0)
    qualifies = best >= min_sim and margin >= MIN_MARGIN
    hist = tk["history"]
    hist.append((now, sid if qualifies else None, best, margin, fw))
    keep = WINDOW_SECONDS if window_s is None else window_s
    hist[:] = [h for h in hist if now - h[0] <= keep][-WINDOW_SIZE:]
    hits = sum(1 for h in hist if h[1] == sid)
    if not qualifies:
        return "NOT_CONFIRMED", ("LOW_SIMILARITY" if best < min_sim else "LOW_MARGIN"), hits
    conflicting = sum(1 for h in hist if h[1] is not None and h[1] != sid)
    # Fast-path: one clean, high-confidence frame is enough when there is NO
    # conflicting candidate in the recent history. Confidence = similarity AND
    # runner-up margin; low-detail (55-99px) faces must clear both bars by an
    # extra FASTPATH_LOW_DETAIL_BONUS instead of being excluded outright.
    fp_bonus = FASTPATH_LOW_DETAIL_BONUS if low_detail else 0.0
    if (FASTPATH_ENABLED
            and not conflicting
            and fw >= FASTPATH_MIN_PX
            and best >= FASTPATH_SIM + fp_bonus
            and margin >= FASTPATH_MARGIN + fp_bonus):
        print(f"[FASTPATH_CONFIRM] track_student={sid} score={best:.3f} "
              f"margin={margin:.3f} face_px={fw} bar={FASTPATH_SIM + fp_bonus:.2f}/{FASTPATH_MARGIN + fp_bonus:.2f}")
        return "CONFIRMED", None, max(hits, 1)
    if tk["state"] in ("NEW", "ACTIVE"):
        tk["state"] = "CANDIDATE"
    if conflicting:
        return "NOT_CONFIRMED", "UNSTABLE_CANDIDATE", hits
    if hits < req_hits:
        return "NOT_CONFIRMED", "INSUFFICIENT_HITS", hits
    scores = [h[2] for h in hist if h[1] == sid]
    if statistics.mean(scores) < min_sim or min(h[3] for h in hist if h[1] == sid) < MIN_MARGIN:
        return "NOT_CONFIRMED", "UNSTABLE_CANDIDATE", hits
    return "CONFIRMED", None, hits


def evaluate_far(tk: dict, emb: np.ndarray, frame_sid: str, fw: int, now: float, mat, sid_index):
    """FAR tier (FAR_MIN_FACE_PX..MIN_FACE_PX-1): template aggregation.
    One 35 px frame is too noisy to trust, but the quality-weighted MEAN of
    several embeddings of the same seated student is far steadier (noise
    averages out, identity does not). Confirmed only when the aggregate clears
    similarity + margin, enough samples span enough time, and the per-frame
    winners agree. Never fast-paths.
    → (decision, reason, hits, sid, best, second_sid, second, margin)"""
    agg = tk.setdefault("agg", [])
    agg.append((now, emb, fw, frame_sid))
    agg[:] = [a for a in agg if now - a[0] <= FAR_WINDOW_S][-FAR_MAX_SAMPLES:]
    weights = np.array([a[2] for a in agg], dtype=np.float32)
    mean = (np.stack([a[1] for a in agg]) * weights[:, None]).sum(axis=0)
    mean = mean / max(float(np.linalg.norm(mean)), 1e-6)
    sid, best, second_sid, second, margin = match_embedding(mean, mat, sid_index)
    agree = sum(1 for a in agg if a[3] == sid) / len(agg)
    qualifies = (len(agg) >= FAR_MIN_SAMPLES and now - agg[0][0] >= FAR_MIN_SPAN_S
                 and best >= FAR_MIN_SIM and margin >= FAR_MIN_MARGIN and agree >= FAR_MIN_AGREE)
    # Each evaluation is one evidence sample (score = aggregate at that moment).
    # The cloud needs 3 qualifying samples of the SAME student inside its
    # window, so one passing aggregate is not yet a confirmation.
    hist = tk["history"]
    hist.append((now, sid if qualifies else None, best, margin, fw))
    hist[:] = [h for h in hist if now - h[0] <= FAR_WINDOW_S][-WINDOW_SIZE:]
    hits = sum(1 for h in hist if h[1] == sid)
    conflicting = any(h[1] is not None and h[1] != sid for h in hist)
    if tk["state"] in ("NEW", "ACTIVE"):
        tk["state"] = "CANDIDATE"
    if len(agg) < FAR_MIN_SAMPLES or now - agg[0][0] < FAR_MIN_SPAN_S:
        reason = "FAR_COLLECTING"
    elif best < FAR_MIN_SIM:
        reason = "FAR_LOW_SIMILARITY"
    elif margin < FAR_MIN_MARGIN:
        reason = "FAR_LOW_MARGIN"
    elif agree < FAR_MIN_AGREE:
        reason = "FAR_UNSTABLE"
    elif conflicting:
        reason = "UNSTABLE_CANDIDATE"
    elif hits < FAR_CONFIRM_HITS:
        reason = "INSUFFICIENT_HITS"
    else:
        return "CONFIRMED", None, hits, sid, best, second_sid, second, margin
    return "NOT_CONFIRMED", reason, hits, sid, best, second_sid, second, margin


def _face_crop_b64(frame, bbox):
    """Face crop → tiny JPEG → base64 for the Review Queue."""
    try:
        h_, w_ = frame.shape[:2]
        x1, y1, x2, y2 = bbox
        pad = int(max(x2 - x1, y2 - y1) * 0.25)
        cx1, cy1 = max(0, x1 - pad), max(0, y1 - pad)
        cx2, cy2 = min(w_, x2 + pad), min(h_, y2 + pad)
        crop = frame[cy1:cy2, cx1:cx2]
        if not crop.size:
            return ""
        cs = max(crop.shape[:2])
        if cs > 200:
            r = 200.0 / cs
            crop = cv2.resize(crop, (int(crop.shape[1] * r), int(crop.shape[0] * r)))
        ok_j, buf_j = cv2.imencode(".jpg", crop, [cv2.IMWRITE_JPEG_QUALITY, 70])
        return base64.b64encode(buf_j.tobytes()).decode("ascii") if ok_j else ""
    except Exception as e:  # noqa: BLE001
        print(f"face-crop encode failed: {e}"); return ""


def camera_worker(cam, ids, mat, sid_index, reader: RtspReader, engine: FaceEngine = ENGINE,
                  push=q_push_async, stop_evt: threading.Event | None = None):
    """AI worker: always processes the LATEST frame at ≤ SAMPLE_FPS; owns the tracker."""
    cid = cam["camera_id"]
    tracker = FaceTracker(cid)
    sample_every = 1.0 / max(SAMPLE_FPS, 0.5)
    last_seq = 0; last_cycle = 0.0; last_status = time.time()
    perf = {"rtsp_read_ms": 0.0, "insightface_ms": 0.0, "tracking_ms": 0.0, "matching_ms": 0.0,
            "total_ms": 0.0, "faces": 0, "largest": 0, "frame_age_ms": 0.0,
            "detect_ms": 0.0, "embed_ms": 0.0, "batch_size": 0}
    stale_warned = 0.0
    if mat.size == 0:
        print(f"[{cid}] no enrolled faces — Live View mode (snapshots + heartbeats only)")

    while not (stop_evt and stop_evt.is_set()):
        wait = sample_every - (time.time() - last_cycle)
        if wait > 0:
            time.sleep(wait)
        frame, fts, seq, recovery = reader.take_latest(last_seq)
        if frame is None:
            time.sleep(0.01); continue
        last_seq = seq
        age = time.time() - fts
        if age > MAX_FRAME_AGE_S:
            if time.time() - stale_warned > STATUS_EVERY_S:
                print(f"[{cid}] [PERF] stale_frame_skipped age_ms={int(age * 1000)}"); stale_warned = time.time()
            continue
        cycle_start = time.time(); last_cycle = cycle_start
        if recovery is not None:
            tracker.reset("RTSP_RECONNECT")
            print(f"[RTSP_RECOVERY] camera={cid} status=RECONNECTED downtime_ms={recovery} "
                  f"temporary_tracks_cleared=true tracker_reinitialized=true")
        if mat.size == 0:
            continue

        # ── detect ──────────────────────────────────────────────────────
        processed = preprocess(frame)
        t0 = time.perf_counter()
        faces = engine.detect(processed, hires="auto") if isinstance(engine, FaceEngine) else engine.detect(processed)
        t_det = time.perf_counter()
        detect_ms = (t_det - t0) * 1000
        cam["_det_count"] = cam.get("_det_count", 0) + len(faces)

        # ── track ───────────────────────────────────────────────────────
        now = time.time()
        tracker.expire_stale(now)
        bboxes = [tuple(int(v) for v in f.bbox) for f in faces]
        tids = tracker.associate(bboxes, now)
        t_track = time.perf_counter()

        # ── recognise + confirm (only faces that still need identity) ───
        # Class-only gallery cuts matmul + look-alike confusion when cloud has narrowed the roster.
        cam_mat, cam_sid_index = gallery_for_camera(cam, mat, sid_index)
        pending, rechecks, cooldown_skipped, far_faces, tiny_faces = [], [], 0, 0, 0
        window_s = tracker.evidence_window()
        for f, bbox, tid in zip(faces, bboxes, tids):
            tk = tracker.tracks[tid]
            fw = bbox[2] - bbox[0]
            perf["largest"] = max(perf["largest"], fw)
            if fw < FAR_MIN_FACE_PX:
                tiny_faces += 1
                _log_not_confirmed(cid, tid, tk, "FACE_TOO_SMALL", 0.0, 0.0, now, interval=10.0,
                                   extra=f"size={fw}px quality={face_quality(fw)} min={FAR_MIN_FACE_PX}px")
                continue
            if fw < MIN_FACE_PX:
                far_faces += 1
            # Track-level embed cooldown: skip tracks that repeatedly failed to
            # match — they're likely unenrolled visitors / motion blur / hats.
            # Keeps CPU for the students actually waiting to be recognised.
            if not tk.get("confirmed_sid") and now < tk.get("embed_cooldown_until", 0.0):
                cooldown_skipped += 1
                continue
            if tk["confirmed_sid"]:
                if tk.get("scope") == attendance_scope(cam) and now - tk.get("confirmed_at", 0) < CONFIRMED_RECHECK_S:
                    continue
                rechecks.append((tk, fw, f, bbox, tid))
                continue
            pending.append((tk, fw, f, bbox, tid))
        # Oldest evaluation first: an old lucky score must not monopolise CPU
        # while other students wait forever. New tracks get a bounded head start.
        def _prio(p):
            tk, fw = p[0], p[1]
            return (tk["last_eval"] or tk["created"] - 5, -fw)
        pending.sort(key=_prio)
        rechecks.sort(key=_prio)
        batch = (pending + rechecks)[:MAX_EMBEDS]

        # ── batched embedding: one ONNX forward pass for all faces this cycle ──
        embed_ms = 0.0
        embeddings: list[np.ndarray | None]
        te = time.perf_counter()
        small = [b[1] < MIN_FACE_PX for b in batch]
        can_batch = (hasattr(engine, "batch_embed")
                     and ((BATCH_EMBED_ENABLED and len(batch) > 1) or any(small)))
        if can_batch:
            face_list = [b[2] for b in batch]
            raw = engine.batch_embed(processed, face_list, small) if any(small) else engine.batch_embed(processed, face_list)
            embeddings = [normalize_embedding(v) for v in raw]
        else:
            embeddings = []
            for tk, fw, f, bbox, tid in batch:
                embeddings.append(normalize_embedding(engine.embed(processed, f)))
        embed_ms = (time.perf_counter() - te) * 1000

        for (tk, fw, f, bbox, tid), emb in zip(batch, embeddings):
            tk["last_eval"] = now
            if tk["confirmed_sid"]:
                tk.update(confirmed_sid=None, state="ACTIVE", history=[], last_best=0, agg=[])
            if emb is None:
                _log_not_confirmed(cid, tid, tk, "INVALID_EMBEDDING", 0.0, 0.0, now)
                continue
            best_sid, best, second_sid, second, margin = match_embedding(emb, cam_mat, cam_sid_index)
            far = fw < MIN_FACE_PX
            if far:
                decision, reason, hits, best_sid, best, second_sid, second, margin = evaluate_far(
                    tk, emb, best_sid, fw, now, cam_mat, cam_sid_index)
            else:
                decision, reason, hits = evaluate_track(tk, best_sid, best, second, margin, fw, now, window_s)
            tk["last_best"] = best
            tier = f" tier=FAR samples={len(tk['agg'])}" if far else ""
            if decision == "CONFIRMED":
                tk["embed_fails"] = 0
                shown = f"[RECOGNITION] camera={cid} track={tid} face_size={fw}px quality={face_quality(fw)} "
                print(shown + f"best_student={best_sid} best_score={best:.3f} match={match_pct(best)}% second_student={second_sid} "
                              f"second_score={second:.3f} margin={margin:.3f} hits={hits} decision=CONFIRMED{tier}")
                _handle_confirmed(cam, tk, tid, best_sid, best, second, margin, hits, fw,
                                  float(getattr(f, "det_score", 0.0)), bbox, frame, now, push,
                                  window_s, tracker.revisit_ema or 0.0)
                continue
            # Track-level embed failure counter (only for tracks still hunting for identity).
            # FAR faces score low per frame by nature — only a full aggregate that
            # still looks like nobody enrolled counts as a failure.
            if far:
                if len(tk["agg"]) >= FAR_MIN_SAMPLES and best < FAR_UNKNOWN_SIM:
                    tk["embed_cooldown_until"] = now + TRACK_EMBED_COOLDOWN_S
                    tk["agg"] = []
            elif best < MIN_SIM:
                tk["embed_fails"] = int(tk.get("embed_fails", 0)) + 1
                if tk["embed_fails"] >= TRACK_EMBED_MAX_FAILS:
                    tk["embed_cooldown_until"] = now + TRACK_EMBED_COOLDOWN_S
                    tk["embed_fails"] = 0
            else:
                tk["embed_fails"] = 0
            if DEBUG or now - tk["last_recog_log"] >= 1.0:
                tk["last_recog_log"] = now
                print(f"[RECOGNITION] camera={cid} track={tid} face_size={fw}px quality={face_quality(fw)} "
                      f"best_student={best_sid} best_score={best:.3f} match={match_pct(best)}% second_student={second_sid} "
                      f"second_score={second:.3f} margin={margin:.3f} hits={hits} decision={decision}{tier}")
            _log_not_confirmed(cid, tid, tk, reason, best, margin, now)
        t_match = time.perf_counter()

        # ── health guard + perf/status ──────────────────────────────────
        tracker.health_check(len(faces))
        total = time.time() - cycle_start
        tracker.note_cycle(total)
        tracker.note_budget(len(pending), min(len(pending), MAX_EMBEDS), total)
        perf.update(rtsp_read_ms=reader.read_ms, insightface_ms=detect_ms + embed_ms,
                    tracking_ms=(t_track - t_det) * 1000, matching_ms=(t_match - t_track) * 1000 - embed_ms,
                    total_ms=total * 1000, faces=len(faces), frame_age_ms=age * 1000,
                    detect_ms=detect_ms, embed_ms=embed_ms, batch_size=len(batch))
        if time.time() - last_status >= STATUS_EVERY_S:
            last_status = time.time()
            print(f"[FACE_STATUS] camera={cid} faces={len(faces)} active_tracks={len(tracker.tracks)} "
                  f"saved_this_run={len(DEDUPE.session_confirmed)} pending_delivery={len(DEDUPE.pending)} largest_face={perf['largest']}px "
                  f"inference_ms={perf['insightface_ms']:.0f} track_ttl_s={tracker.effective_ttl():.1f} "
                  f"far_faces={far_faces} too_small={tiny_faces} hires_added={getattr(engine, 'last_hires_added', 0)} "
                  f"hires_ms={getattr(engine, 'last_hires_ms', 0.0):.0f}")
            print(f"[BUDGET] camera={cid} eligible={len(pending)} rechecks={len(rechecks)} embedded={len(batch)}/{MAX_EMBEDS} "
                  f"cooldown_skipped={cooldown_skipped} gallery={len(cam_sid_index)}/{len(sid_index)} "
                  f"cycle_s={tracker.cycle_ema or 0:.1f} revisit_s={tracker.revisit_ema or 0:.1f} "
                  f"evidence_window_s={window_s:.0f} reattached={tracker.reattached} lost_pool={len(tracker.lost)} "
                  f"decode={reader.hw_accel} det_input={engine.det_input[0]}x{engine.det_input[1]}")
            print(f"[PERF] camera={cid} rtsp_read_ms={perf['rtsp_read_ms']:.0f} frame_age_ms={perf['frame_age_ms']:.0f} "
                  f"detect_ms={perf['detect_ms']:.0f} embed_ms={perf['embed_ms']:.0f} batch={perf['batch_size']} "
                  f"insightface_ms={perf['insightface_ms']:.0f} tracking_ms={perf['tracking_ms']:.1f} "
                  f"matching_ms={max(perf['matching_ms'], 0):.1f} total_ms={perf['total_ms']:.0f} faces={perf['faces']} "
                  f"write_queue={write_queue_depth()}")
            perf["largest"] = 0
            per_face = perf["embed_ms"] / max(perf["batch_size"], 1)
            if (tracker.cycle_ema or 0) > 20 or per_face > 1200:
                print(f"[PERF_WARNING] CPU_OVERLOADED camera={cid} cycle_s={tracker.cycle_ema or 0:.1f} "
                      f"embed_ms_per_face={per_face:.0f} tracking_ms={perf['tracking_ms']:.0f} — the PC cannot keep up. "
                      f"Check Task Manager for a SECOND python/agent window and close it; set Power mode to "
                      f"'Best performance' with the charger connected; close other programs. "
                      f"Faster: pip install onnxruntime-directml (uses the PC's GPU).")


def _log_not_confirmed(cid, tid, tk, reason, score, margin, now, extra="", interval=2.0):
    if not DEBUG and reason == tk["last_reason"] and now - tk["last_nc_log"] < interval:
        return
    tk["last_reason"] = reason; tk["last_nc_log"] = now
    print(f"[NOT_CONFIRMED] camera={cid} track={tid} reason={reason} score={score:.3f} margin={margin:.3f} {extra}".rstrip())


def _handle_confirmed(cam, tk, tid, sid, best, second, margin, hits, fw, det, bbox, frame, now, push,
                      window_s=WINDOW_SECONDS, revisit_s=0.0):
    cid = cam["camera_id"]
    scope = attendance_scope(cam)
    tk.update(confirmed_sid=sid, state="CONFIRMED", confirmed_at=now, scope=scope)
    print(f"[CONFIRMED] camera={cid} track={tid} student={sid} score={best:.3f} match={match_pct(best)}% margin={margin:.3f}")
    uid = f"{cid}-{sid}-{uuid.uuid4().hex[:10]}"
    dup = DEDUPE.reserve(sid, now, scope, uid, best)
    if dup:
        print(f"[ATTENDANCE_SUPPRESSED] camera={cid} track={tid} student={sid} reason={dup}")
        return
    far = fw < MIN_FACE_PX
    # Evidence = the samples that WON for this student, inside the cloud's cap.
    # 1.5.0 sent the last 5 attempts (incl. unknown ones) and, for FAR seats, the
    # near-tier window while the samples spanned up to 180 s → cloud review with
    # "does not meet …" / "outside the confirmation window".
    window = tk["history"]
    support = [h for h in window if h[1] == sid and now - h[0] <= EVIDENCE_WINDOW_MAX_S - 2][-5:]
    span = (now - support[0][0]) if support else 0.0
    reported_window = min(EVIDENCE_WINDOW_MAX_S, max(0.0 if far else float(window_s), span + 2.0))
    payload = {
        "camera_id": cid, "student_id": sid,
        # Time of the confirming FRAME, not of queueing: on a slow CPU the cycle
        # takes seconds, which pushed the oldest sample outside the window.
        "recognition_time": datetime.fromtimestamp(now, IST).isoformat(),
        "confidence": round(min(0.5 + best / 2, 0.99), 3),
        "direction": cam.get("direction", "ENTRY"),
        "recognition_source": "LOCAL_AI",
        "event_uid": uid,
        "dedupe_scope": scope,
        "snapshot_b64": _face_crop_b64(frame, bbox),
        "diagnostics": {
            "policy_version": POLICY_VERSION, "agent_version": AGENT_VERSION,
            "best_score": float(best), "second_score": float(second),
            "margin": float(margin), "confirmations": hits,
            "face_size_px": fw, "det_score": round(det, 3),
            "evidence_window_s": round(reported_window, 1), "revisit_s": round(float(revisit_s), 1),
            "recognition_tier": "FAR_AGGREGATED" if far else "NEAR",
            "aggregated_samples": len(tk.get("agg") or []) if far else 0,
            "attempts_in_window": len(window),
            "unknown_attempts": sum(1 for h in window if h[1] is None),
            "samples": [{"student_id": h[1], "observed_at": datetime.fromtimestamp(h[0], IST).isoformat(),
                         "score": float(h[2]), "margin": float(h[3]), "face_size_px": h[4],
                         "aggregated": far}
                        for h in support],
        },
    }
    try:
        push(cam, payload)
    except Exception as error:
        DEDUPE.release(sid, scope, uid)
        tk.update(confirmed_sid=None, state="CANDIDATE")
        print(f"[ATTENDANCE_QUEUE_FAILED] camera={cid} student={sid} error={error}")
        return
    print(f"[ATTENDANCE_QUEUED] camera={cid} track={tid} student={sid} event={uid} saved=false")


# --------------------------------------------------------------- diagnose
def diagnose():
    """Plain-English connectivity check: DVR, RTSP port, cloud API, device keys."""
    import socket
    from urllib.parse import urlparse
    print("=" * 60)
    print("Trishul Edge Agent — Diagnosis")
    print("=" * 60)
    print(f"\n[1] Cloud API: {CFG['api_base']}")
    try:
        r = requests.get(f"{CFG['api_base']}/api/health", timeout=10)
        print(f"    {'OK' if r.status_code == 200 else 'FAIL'} — health endpoint HTTP {r.status_code}")
    except Exception as e:
        print(f"    FAIL — cannot reach the cloud: {e}")
        print("    Fix: check this PC's internet connection / api_base spelling.")
    hosts = {}
    for cam in CFG["cameras"]:
        u = urlparse(cam["rtsp_url"])
        hosts.setdefault((u.hostname, u.port or 554), []).append(cam["camera_id"])
    print("\n[2] DVR / camera network:")
    for (host, port), cams in hosts.items():
        s = socket.socket(); s.settimeout(4)
        try:
            s.connect((host, port))
            print(f"    OK — {host}:{port} reachable (RTSP port open) for {', '.join(cams)}")
        except Exception as e:
            print(f"    FAIL — cannot reach {host}:{port} ({e}) for {', '.join(cams)}")
            print(f"    Fix: DVR IP wrong, or this PC is on a different network.")
            print(f"         Try in browser: http://{host}  |  Command: ping {host}")
        finally:
            s.close()
    print("\n[3] Device keys (cloud authentication):")
    for cam in CFG["cameras"]:
        try:
            supported = check_cloud(cam)
            print(f"    {'OK — device accepted; cloud policy compatible' if supported else 'FAIL — cloud update required'}: {cam['camera_id']}")
        except Exception as e:
            print(f"    FAIL — {cam['camera_id']}: {e}")
    print("\n[4] RTSP video test (grabbing one frame per camera, ~10s each):")
    for cam in CFG["cameras"]:
        cap = cv2.VideoCapture(cam["rtsp_url"], cv2.CAP_FFMPEG)
        ok, fr = cap.read() if cap.isOpened() else (False, None)
        cap.release()
        res = f" {fr.shape[1]}x{fr.shape[0]}" if ok and fr is not None else ""
        print(f"    {'OK — video frame received' + res if ok else 'FAIL — no video (check channel number / username / password %40)'}: {cam['camera_id']}")
    print("\nDone. Fix any FAIL lines above, then run start.bat")


# ------------------------------------------------------------ field tools
def _tool_camera(argv_idx=3):
    """Pick the camera (optional argv camera_id) and wait for its first frame."""
    cams = CFG["cameras"]
    cam_id = sys.argv[argv_idx] if len(sys.argv) > argv_idx else cams[0]["camera_id"]
    cam = next((c for c in cams if c["camera_id"] == cam_id), None)
    if cam is None:
        print(f"Unknown camera '{cam_id}'. Configured: {[c['camera_id'] for c in cams]}"); return None, None
    face_app()
    reader = RtspReader(cam); reader.start()
    print(f"[{cam['camera_id']}] connecting…")
    if _wait_first_frame([reader], 25) is None:
        print("No video from the camera within 25 s — run diagnose."); reader.stop_evt.set(); return None, None
    DET_READY.set(); reader.print_camera_info()
    return cam, reader


def verify(sid: str, seconds: int = 20):
    """Ground-truth test: ONE enrolled student stands in front of the camera.
    Prints, per frame, how similar the live face is to THAT student's own
    enrollment, so distance/angle problems and enrollment mismatches can be
    told apart without guessing."""
    if not os.path.exists(EMB_FILE):
        print("No embeddings.pkl — run enroll first."); return
    ids, mat, sid_index = load_embeddings()
    if sid not in sid_index:
        print(f"Student {sid} is NOT enrolled. Enrolled IDs: {sorted(sid_index)[:10]}… ({len(sid_index)} total)"); return
    cam, reader = _tool_camera()
    if reader is None:
        return
    print(f"\nStudent {sid}: sit at your normal seat (e.g. the last bench) and look towards the board for {seconds} s.\n"
          f"Best done with the classroom otherwise empty — the largest face in view is measured.\n")
    rows = []; embs = []; last_seq = 0; t_end = time.time() + seconds; last_print = 0.0
    while time.time() < t_end:
        frame, _, seq, _ = reader.take_latest(last_seq)
        if frame is None:
            time.sleep(0.02); continue
        last_seq = seq
        faces = ENGINE.detect(frame)
        if not faces:
            if time.time() - last_print > 1: print("  no face in frame"); last_print = time.time()
            continue
        f = max(faces, key=lambda x: x.bbox[2] - x.bbox[0])
        fw = int(f.bbox[2] - f.bbox[0])
        emb = normalize_embedding(ENGINE.batch_embed(frame, [f], [fw < MIN_FACE_PX])[0])
        if emb is None:
            continue
        embs.append((emb, fw))
        sims = mat @ emb
        per = {s: float(sims[r].max()) for s, r in sid_index.items()}
        ranked = sorted(per.items(), key=lambda kv: kv[1], reverse=True)
        rank = next(i for i, (s, _) in enumerate(ranked) if s == sid) + 1
        other = next(((s, v) for s, v in ranked if s != sid), (None, 0.0))
        rows.append((fw, per[sid], rank, other[1], other[0]))
        if time.time() - last_print > 0.5:
            last_print = time.time()
            print(f"  face={fw:3d}px ({face_quality(fw):17s}) self_score={per[sid]:.3f} rank={rank:<3d} "
                  f"best_other={other[0]} {other[1]:.3f}")
    reader.stop_evt.set(); reader.join(3)
    if not rows:
        print("\nVERDICT: NO_FACE — the camera never saw a face. Check field of view / distance."); return
    px = statistics.median(r[0] for r in rows); own = statistics.median(r[1] for r in rows)
    oth = statistics.median(r[3] for r in rows); top = sum(1 for r in rows if r[2] == 1) / len(rows)
    rival = max({r[4] for r in rows}, key=lambda s: sum(1 for r in rows if r[4] == s))
    print(f"\n{len(rows)} frames · median face={px:.0f}px · median self_score={own:.3f} · "
          f"median best_other={oth:.3f} ({rival}) · rank#1 in {top * 100:.0f}% of frames")
    print(f"thresholds: similarity>={MIN_SIM} margin>={MIN_MARGIN} min_face={MIN_FACE_PX}px "
          f"far_tier={FAR_MIN_FACE_PX}px+ aggregated similarity>={FAR_MIN_SIM} margin>={FAR_MIN_MARGIN}")
    if px < FAR_MIN_FACE_PX:
        v = (f"TOO_FAR — face is {px:.0f}px (< {FAR_MIN_FACE_PX}px). Zoom the camera lens in / add a second "
             f"camera for the back rows. Nothing in software fixes this.")
    elif px < MIN_FACE_PX:
        w = np.array([e[1] for e in embs], dtype=np.float32)
        mean = (np.stack([e[0] for e in embs]) * w[:, None]).sum(axis=0)
        mean /= max(float(np.linalg.norm(mean)), 1e-6)
        per = {s: float((mat[r] @ mean).max()) for s, r in sid_index.items()}
        a_own = per[sid]
        a_oth_sid, a_oth = max(((s, v_) for s, v_ in per.items() if s != sid), key=lambda kv: kv[1], default=(None, 0.0))
        print(f"FAR tier: aggregated self_score={a_own:.3f} best_other={a_oth_sid} {a_oth:.3f} margin={a_own - a_oth:.3f}")
        if a_own >= FAR_MIN_SIM and a_own - a_oth >= FAR_MIN_MARGIN:
            v = (f"FAR_OK — {px:.0f}px face; recognised by multi-frame aggregation (~{FAR_MIN_SAMPLES} samples, "
                 f"≥{FAR_MIN_SPAN_S:.0f}s). Expect confirmation within 1-3 minutes in class.")
        elif a_oth >= a_own:
            v = (f"LOOKS_LIKE_OTHER — aggregated face matches {a_oth_sid} better than {sid}. Check the photos under both IDs.")
        else:
            v = (f"FAR_WEAK — {px:.0f}px face, aggregated self_score {a_own:.2f}. Add camera-domain templates "
                 f"(python trishul_edge_agent.py capture {sid} near the camera, then enroll), improve lighting, "
                 f"or zoom the lens so back-row faces are ≥ 45px.")
    elif own >= MIN_SIM and top >= 0.7 and own - oth >= MIN_MARGIN:
        v = "ENROLLMENT_OK — this student matches at this distance/angle. Attendance still requires track confirmation and cloud acceptance."
    elif top < 0.5 and oth >= own:
        v = (f"LOOKS_LIKE_OTHER — the live face matches student {rival} ({oth:.2f}) better than {sid} ({own:.2f}). "
             f"Either the wrong student is standing there, or the photos under {sid} / {rival} are swapped. Check faces/ files.")
    elif own >= 0.30:
        v = ("WEAK_MATCH — same person but camera angle/lighting differs a lot from the photo. "
             f"Run:  python trishul_edge_agent.py capture {sid}   then enroll, and/or reduce the camera's downward tilt.")
    else:
        v = ("ENROLLMENT_MISMATCH — the live face does NOT match the photo stored under this ID "
             "(wrong/old photo, mixed-up file, or extreme angle). Check faces/<ID>.jpg is this student, "
             f"then:  python trishul_edge_agent.py capture {sid}  and enroll.")
    print(f"\nVERDICT: {v}\n")


def capture(sid: str, seconds: int = 15, keep: int = 3):
    """Camera-domain enrollment: save the best face crops of ONE student seen by
    the actual camera to faces/<ID>_cam1..N.jpg, then run enroll. Templates from
    the same camera/angle lift match scores far more than any threshold change."""
    cam, reader = _tool_camera()
    if reader is None:
        return
    print(f"\nStudent {sid}: stand 1.5–2.5 m in front of the camera, look at it, turn slightly left/right for {seconds} s.\n")
    cands = []; last_seq = 0; t_end = time.time() + seconds
    while time.time() < t_end:
        frame, ts, seq, _ = reader.take_latest(last_seq)
        if frame is None:
            time.sleep(0.02); continue
        last_seq = seq
        faces = ENGINE.detect(frame)
        if not faces:
            continue
        f = max(faces, key=lambda x: x.bbox[2] - x.bbox[0])
        x1, y1, x2, y2 = [int(v) for v in f.bbox]; fw = x2 - x1
        if fw < 80:
            print(f"  face {fw}px — too small for a template, come closer"); time.sleep(0.5); continue
        pad = int(fw * 0.7)
        crop = frame[max(0, y1 - pad):min(frame.shape[0], y2 + pad), max(0, x1 - pad):min(frame.shape[1], x2 + pad)]
        sharp = cv2.Laplacian(cv2.cvtColor(frame[y1:y2, x1:x2], cv2.COLOR_BGR2GRAY), cv2.CV_64F).var()
        cands.append((fw * min(sharp, 60), ts, fw, sharp, crop))
        print(f"  candidate face={fw}px sharpness={sharp:.0f}")
        time.sleep(0.4)
    reader.stop_evt.set(); reader.join(3)
    if not cands:
        print("\nNo usable face captured (need ≥80px). Move closer and retry."); return
    cands.sort(key=lambda c: -c[0])
    chosen, used_ts = [], []
    for c in cands:  # spread the kept crops over time → slightly different poses
        if all(abs(c[1] - t) >= 1.5 for t in used_ts):
            chosen.append(c); used_ts.append(c[1])
        if len(chosen) >= keep:
            break
    os.makedirs(os.path.join(BASE, "faces"), exist_ok=True)
    existing = len(glob.glob(os.path.join(BASE, "faces", f"{sid}_cam*.jpg")))
    for n, c in enumerate(chosen, start=existing + 1):
        out = os.path.join(BASE, "faces", f"{sid}_cam{n}.jpg")
        cv2.imwrite(out, c[4], [cv2.IMWRITE_JPEG_QUALITY, 95])
        print(f"✓ saved {out} (face {c[2]}px, sharpness {c[3]:.0f})")
    print(f"\nNow run:  python trishul_edge_agent.py enroll   (or enroll.bat) to add these templates.")


def coverage(frames: int = 5):
    """Classroom coverage check (class seated, looking at the board). Detects
    faces on a few frames, buckets them by size tier and saves an annotated
    image coverage_<CAMERA>.jpg: green = NEAR (single-frame capable), yellow =
    FAR (multi-frame aggregation), red = TOO SMALL (zoom the lens / add a camera)."""
    cam, reader = _tool_camera(argv_idx=2)
    if reader is None:
        return
    frame = reader.peek()
    ENGINE.fit_source(frame.shape[1], frame.shape[0])
    best, last_seq = None, 0
    for _ in range(frames):
        fr, _, seq, _ = reader.take_latest(last_seq)
        if fr is None:
            time.sleep(0.3); continue
        last_seq = seq
        coarse = len(ENGINE.detect(fr, hires=False))
        faces = ENGINE.detect(fr)
        if best is None or len(faces) > len(best[1]):
            best = (fr, faces, coarse)
        time.sleep(0.3)
    reader.stop_evt.set(); reader.join(3)
    if best is None:
        print("No frame received."); return
    fr, faces, coarse = best
    out = fr.copy()
    tiers = {"NEAR": [], "FAR": [], "TOO_SMALL": []}
    for f in faces:
        x1, y1, x2, y2 = [int(v) for v in f.bbox]; fw = x2 - x1
        t = "NEAR" if fw >= MIN_FACE_PX else "FAR" if fw >= FAR_MIN_FACE_PX else "TOO_SMALL"
        tiers[t].append(fw)
        color = {"NEAR": (0, 200, 0), "FAR": (0, 215, 255), "TOO_SMALL": (0, 0, 255)}[t]
        cv2.rectangle(out, (x1, y1), (x2, y2), color, 2)
        cv2.putText(out, str(fw), (x1, max(12, y1 - 4)), cv2.FONT_HERSHEY_SIMPLEX, 0.5, color, 1)
    for x1, y1, x2, y2, _, _ in ENGINE.hires_plan:
        cv2.rectangle(out, (x1, y1), (x2, y2), (255, 128, 0), 1)
    path = os.path.join(BASE, f"coverage_{cam['camera_id']}.jpg")
    cv2.imwrite(path, out, [cv2.IMWRITE_JPEG_QUALITY, 85])
    print(f"\nfaces detected: {len(faces)} (full-frame pass alone: {coarse})")
    for t, label in (("NEAR", f"≥{MIN_FACE_PX}px  single-frame"), ("FAR", f"{FAR_MIN_FACE_PX}-{MIN_FACE_PX - 1}px aggregated"),
                     ("TOO_SMALL", f"<{FAR_MIN_FACE_PX}px  NOT recognisable")):
        v = tiers[t]
        print(f"  {t:9s} {label:28s} {len(v):3d}" + (f"   sizes {min(v)}-{max(v)}px" if v else ""))
    if tiers["TOO_SMALL"]:
        need = FAR_MIN_FACE_PX + 8
        smallest = statistics.median(tiers["TOO_SMALL"])
        print(f"\n⚠ {len(tiers['TOO_SMALL'])} faces are too small. Zoom the lens in ≈{need / max(smallest, 1):.1f}× for those "
              f"rows, or add a second (telephoto) camera aimed at the back benches.")
    print("Not every seated student is necessarily detected (occlusion, head down); compare with the class strength.")
    print(f"Annotated image: {path}")


def _wait_first_frame(readers, timeout=20.0):
    t_end = time.time() + timeout
    while time.time() < t_end:
        for r in readers:
            frame = r.peek()
            if frame is not None:
                return frame
        time.sleep(0.2)
    return None


def _pick_det_size(frame, real_frame=True):
    """Shape the detector input like the real camera frame (same pixel budget,
    no letterbox waste), then benchmark the REAL runtime path. Fall back to
    DET_FALLBACK only for ≤1080p sources — a 4K/8 MP stream keeps its detector
    resolution; the cure for a slow CPU there is HW decode / lower camera FPS,
    never throwing away the small-face detail."""
    h, w = frame.shape[:2]
    if real_frame:
        ENGINE.fit_source(w, h)
    det_ms, emb_ms, n = ENGINE.benchmark(frame)
    print(f"[face] runtime benchmark det_input={ENGINE.det_input[0]}x{ENGINE.det_input[1]} → detect={det_ms:.0f} ms "
          f"embed={emb_ms:.0f} ms/face faces={n} total≈{det_ms + emb_ms * min(n, MAX_EMBEDS):.0f} ms "
          f"({w}x{h} source, det_scale={ENGINE.det_scale():.3f})")
    if det_ms > MAX_DETECT_MS and ENGINE.det_size > DET_FALLBACK:
        if w >= DET_KEEP_MIN_W:
            print(f"[face] detect {det_ms:.0f} ms > max_detect_ms={MAX_DETECT_MS:.0f} on a {w}px-wide source — "
                  f"KEEPING det_input (downgrading would lose faces <{ENGINE.min_detectable_face_px() * 640 / DET_FALLBACK:.0f}px). "
                  f"Enable rtsp.hw_decode, set the camera main stream to 8-10 fps, or use a faster PC.")
        else:
            print(f"[face] detect {det_ms:.0f} ms > max_detect_ms={MAX_DETECT_MS:.0f} → falling back to det_size={DET_FALLBACK}")
            ENGINE.set_det_size(DET_FALLBACK)
            det_ms, emb_ms, n = ENGINE.benchmark(frame)
            print(f"[face] runtime benchmark det_input={ENGINE.det_input[0]}x{ENGINE.det_input[1]} → detect={det_ms:.0f} ms "
                  f"embed={emb_ms:.0f} ms/face faces={n}")
    hires_ms = 0.0
    if ENGINE.hires_plan and real_frame:
        n_full = n
        n_all = len(ENGINE.detect(frame))
        hires_ms = ENGINE.last_hires_ms
        plan = " ".join(f"{p[2] - p[0]}x{p[3] - p[1]}@({p[0]},{p[1]})→{p[4]}x{p[5]}" for p in ENGINE.hires_plan)
        print(f"[face] hires back-row pass {plan} scale={ENGINE.hires_scale:.2f} → +{hires_ms:.0f} ms, "
              f"faces {n_full} → {n_all} (min detectable ≈{ENGINE.hires_min_detectable_px()}px in that region)")
    return det_ms + hires_ms + emb_ms * min(n, MAX_EMBEDS)


def _ready_banner(readers, n_students, n_emb, infer_ms):
    backend = "NO"
    try:
        backend = "YES" if requests.get(f"{CFG['api_base']}/api/health", timeout=5).status_code == 200 else "NO"
    except Exception:  # noqa: BLE001
        pass
    cam_ok = any(r.connected or r.ever_connected for r in readers)
    info = next((r.info for r in readers if r.info and r.info[0]), None) or (0, 0, 0.0)
    failed = []
    if not cam_ok: failed.append("camera not connected")
    if n_emb == 0: failed.append("no embeddings loaded (run enroll)")
    if infer_ms is None: failed.append("InsightFace inference failed")
    title = "TRISHUL HIGH SCHOOL FACE ATTENDANCE READY" if not failed else "TRISHUL HIGH SCHOOL FACE ATTENDANCE NOT READY"
    print(f"\n========= {title} =========")
    print(f"Agent version: {AGENT_VERSION} | Config revision: {CFG.get('config_revision')} | File: {__file__}")
    print(f"Camera:\n  Connected: {'YES' if cam_ok else 'NO'}\n  Resolution: {info[0]}x{info[1]}\n  FPS: {info[2]:.1f}"
          f"\n  Decode: {next((r.hw_accel for r in readers if r.connected or r.ever_connected), 'n/a')}")
    print(f"InsightFace:\n  Provider: {ENGINE.provider}\n  Det input: {ENGINE.det_input[0]}x{ENGINE.det_input[1]} "
          f"(scale {ENGINE.det_scale():.3f}, min detectable face ≈{ENGINE.min_detectable_face_px()}px)\n  Inference time: "
          f"{'n/a' if infer_ms is None else f'{infer_ms:.0f}'} ms")
    print(f"Students:\n  Students loaded: {n_students}\n  Embeddings loaded: {n_emb}")
    print("Tracker:\n  Initialized: YES\n  Tracking enabled: YES")
    print("RTSP Recovery:\n  Enabled: YES")
    print(f"Present rule: match >= {PRESENT_CONFIDENCE:.0%} (cosine >= {MIN_SIM:.2f}) in every tier"
          if PRESENT_CONFIDENCE > 0 else "Present rule: separate per-tier thresholds")
    print("Recognition:\n  Cosine normalization: YES\n  Multi-frame confirmation: YES\n  Margin validation: YES")
    print(f"  Thresholds: similarity>={MIN_SIM} margin>={MIN_MARGIN} hits={REQ_HITS}/{WINDOW_SIZE} "
          f"min_face={MIN_FACE_PX}px ttl={TRACK_TTL_S}s (low-detail 55-99px: +{LOW_DETAIL_SIM_BONUS} sim, +{LOW_DETAIL_EXTRA_HITS} hit)")
    print(f"  Fastpath: enabled={FASTPATH_ENABLED} similarity>={FASTPATH_SIM} margin>={FASTPATH_MARGIN} face>={FASTPATH_MIN_PX}px "
          f"(55-99px: similarity>={FASTPATH_SIM + FASTPATH_LOW_DETAIL_BONUS:.2f} margin>={FASTPATH_MARGIN + FASTPATH_LOW_DETAIL_BONUS:.2f})")
    print(f"  Far tier (back benches): enabled={FAR_ENABLED} faces {FAR_MIN_FACE_PX}-{MIN_FACE_PX - 1}px, "
          f"aggregated similarity>={FAR_MIN_SIM} margin>={FAR_MIN_MARGIN} samples>={FAR_MIN_SAMPLES} "
          f"agreement>={FAR_MIN_AGREE:.0%} confirm_hits={FAR_CONFIRM_HITS} flip_tta={FAR_FLIP_TTA}; "
          f"hires back-row pass={'ON (auto-idle)' if ENGINE.hires_plan else 'OFF'}")
    print(f"  Evidence window: {WINDOW_SECONDS:.0f}s, auto-scaled to {WINDOW_REVISITS}× the measured per-student "
          f"revisit interval (max {EVIDENCE_WINDOW_MAX_S:.0f}s); lost tracks re-attach at the same seat")
    print(f"Attendance:\n  Backend reachable: {backend}\n  Duplicate protection: YES")
    if failed:
        print("FAILED: " + "; ".join(failed))
    if backend == "NO":
        print("WARNING: backend unreachable — events queue in SQLite and sync when online")
    print("==================================================\n")
    return not failed


_INSTANCE_SOCK = None


def _single_instance() -> bool:
    """Two agents on one PC halve the CPU for both and double-send every student
    (seen in the field: cycles 11 s → 53 s). Hold a localhost port as the lock."""
    global _INSTANCE_SOCK
    import socket
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        s.bind(("127.0.0.1", INSTANCE_PORT))
        s.listen(1)
    except OSError:
        s.close()
        return False
    _INSTANCE_SOCK = s
    return True


def run():
    print(f"[AGENT] version={AGENT_VERSION} file={__file__} min_face={MIN_FACE_PX}px hits={REQ_HITS} ttl={TRACK_TTL_S}s")
    _disable_quickedit()
    _start_async_log()
    if not _single_instance():
        print(f"[AGENT_ALREADY_RUNNING] another Edge Agent is already running on this PC (port {INSTANCE_PORT}). "
              f"Close the other agent window (or run remove-autostart.bat) — two agents make both slow. Exiting.")
        time.sleep(30)
        return
    DEDUPE.restore()
    for cam in CFG.get("cameras", []):
        try:
            check_cloud(cam)
        except Exception as error:
            print(f"[CLOUD_CHECK_FAILED] camera={cam['camera_id']} error={error}; attendance will queue offline")
    ids, mat, sid_index = load_embeddings() if os.path.exists(EMB_FILE) else ([], np.zeros((0, 512), dtype=np.float32), {})
    if ids:
        print(f"Loaded {len(sid_index)} students ({len(ids)} embeddings). Starting…")
    else:
        print("No enrolled faces yet — running in Live View mode (snapshots + heartbeats only).")
        print("To enable recognition later: add photos to the faces/ folder and run enroll.bat.")
    face_app()
    readers = [RtspReader(cam) for cam in CFG["cameras"]]
    for r in readers:
        r.start()
    frame = _wait_first_frame(readers)
    infer_ms = None
    try:
        real_frame = frame is not None
        if frame is None:
            print("[face] no camera frame within 20s — benchmarking on a synthetic 1440p frame")
            frame = np.full((1440, 2560, 3), 96, dtype=np.uint8)
        infer_ms = _pick_det_size(frame, real_frame)
    except Exception as e:  # noqa: BLE001
        print(f"[face] benchmark failed: {e}")
    DET_READY.set()
    for r in readers:
        r.print_camera_info()
    _ready_banner(readers, len(sid_index), len(ids), infer_ms)
    threading.Thread(target=sync_worker, daemon=True).start()
    threading.Thread(target=heartbeat_worker, daemon=True).start()
    threading.Thread(target=snapshot_worker, daemon=True).start()
    threading.Thread(target=q_write_worker, daemon=True, name="q-write").start()
    for cam, r in zip(CFG["cameras"], readers):
        threading.Thread(target=camera_worker, args=(cam, ids, mat, sid_index, r), daemon=True,
                         name=f"ai-{cam['camera_id']}").start()
    while True:
        time.sleep(60)


def check_config():
    print(f"[AGENT] version={AGENT_VERSION} file={__file__}")
    print(f"[CONFIG] revision={CFG.get('config_revision')} min_face={MIN_FACE_PX}px "
          f"hits={REQ_HITS} ttl={TRACK_TTL_S}s similarity={MIN_SIM} margin={MIN_MARGIN} "
          f"fastpath={FASTPATH_SIM}/{FASTPATH_MARGIN}/{FASTPATH_MIN_PX}px policy={POLICY_VERSION}")
    if MIN_FACE_PX != 55 or REQ_HITS != 2 or TRACK_TTL_S < 12 or FASTPATH_MIN_PX > 55:
        print("[CONFIG_WARNING] Custom recognition settings are active; the classroom profile is "
              "min_face=55 hits=2 ttl=12 fastpath_min_face_px=55.")
    if not CFG.get("cameras"):
        raise ValueError("No cameras configured in config.yaml")
    failed = False
    for cam in CFG["cameras"]:
        try:
            if not check_cloud(cam):
                failed = True
        except Exception as error:
            failed = True
            print(f"[CLOUD_CHECK_FAILED] camera={cam.get('camera_id')} error={error}")
    if failed:
        raise SystemExit(1)
    print("[CONFIG_OK] Configuration loaded; device accepted; cloud supports local evidence. No attendance was created.")


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "run"
    if cmd in ("verify", "capture"):
        if len(sys.argv) < 3:
            print(f"Usage: python trishul_edge_agent.py {cmd} <STUDENT_ID> [CAMERA_ID]"); sys.exit(1)
        (verify if cmd == "verify" else capture)(sys.argv[2])
    else:
        {"enroll": enroll, "run": run, "diagnose": diagnose, "check-config": check_config,
         "coverage": coverage}.get(cmd, run)()
