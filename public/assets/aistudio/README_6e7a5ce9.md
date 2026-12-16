# ZeroLabs Edge Agent — Local AI Face Recognition (Mode B)

Runs **inside the school** on a PC/mini-server on the same LAN as the CP PLUS
cameras. It reads RTSP streams, detects & recognizes student faces locally,
and pushes attendance metadata plus small face crops to the ZeroLabs cloud API.
When Live View is enabled, periodic camera snapshots are also uploaded; the
continuous RTSP video stream is processed locally.

```
CP PLUS Camera ──RTSP──▶ Edge Agent (this service) ──HTTPS──▶ ZeroLabs Cloud
                          • face detection (InsightFace/SCRFD)
                          • embedding + matching (ArcFace, cosine)
                          • temporal confirmation (N consistent frames)
                          • offline queue (SQLite) + retry with backoff
                          • camera heartbeats
```

## Requirements
- A PC at school (Windows/Linux). GPU optional — CPU works for 1–4 cameras.
- Python 3.10+
- Network access to the cameras (RTSP, port 554) and to the internet (HTTPS).

## Install
```bash
python -m venv venv && source venv/bin/activate   # Windows: venv\Scripts\activate
pip install -r requirements.txt
```

## Configure
1. In the school app: **Admin → AI Attendance → Cameras → Add Camera** — set the
   RTSP URL, then open **Device Key** and copy the key.
2. Copy `config.example.yaml` → `config.yaml` and fill in:
   - `api_base`: your school application's URL (no `/api` suffix)
   - each camera's `camera_id`, `device_key`, `rtsp_url`, `direction`
3. Enroll faces: put student photos in `faces/<STUDENT_ID>.jpg`
   (use the 9-digit ZeroLabs Student ID as the filename; 1–5 photos per student:
   `faces/900000010.jpg`, `faces/900000010_2.jpg`, …). Then build the index:
```bash
python zerolabs_edge_agent.py enroll
```
   Poor photos (blurry / face too small / multiple faces) are rejected with a reason.

## Run
```bash
python zerolabs_edge_agent.py run
```
Run it as a service (systemd / NSSM on Windows) so it starts on boot.

### Windows: zero-click mornings
- Double-click **`setup-autostart.bat`** once (as administrator) — the agent then
  starts automatically every time the PC starts, and `start.bat` auto-restarts
  it if it ever crashes. Undo with `remove-autostart.bat`.
- Set Windows sleep to **Never** (Settings → System → Power) and, if the PC
  boots to a lock screen, enable auto sign-in via `netplwiz`.

## How recognition works
- An RTSP reader thread reads the camera continuously and keeps only the
  **latest** frame (no queue, no stale frames). The AI worker samples it at
  `sample_fps` (default 3), detects faces with SCRFD at `face.det_size`
  (auto-benchmarked at start, falls back to 480 if detection is too slow), and
  embeds only eligible faces (≥ `min_face_px`, not yet confirmed) with ArcFace.
- Faces are tracked by position with a wall-clock TTL (auto-raised for slow
  CPUs). Lifecycle: `NEW → ACTIVE → CANDIDATE → CONFIRMED → EXPIRED`.
- A student is confirmed only when the same student **wins** `required_hits`
  of the last `window_size` attempts on that track with cosine similarity ≥
  `minimum_similarity` **and** best−second margin ≥ `minimum_margin`.
  Uncertain = `[NOT_CONFIRMED] reason=…`, never "best guess".
- On RTSP drop the capture is released, reconnected with 1→2→3→5 s backoff and
  the temporary tracker state is reset (`[RTSP_RECOVERY]`). Student embeddings
  and dedupe state are never touched. `[TRACK_HEALTH]` guards against a stuck
  tracker.
- Confirmed events POST to `/api/v1/attendance/face-recognition` with the
  device key. The **cloud rules engine** decides Present/Late/duplicate/review —
  the agent never marks attendance by itself. Pending events suppress duplicate
  queueing, but only a server acknowledgment containing an attendance record ID
  produces `[ATTENDANCE_SAVED]`. Saved dedupe is scoped to date/session/direction.
- If the internet is down, events queue in `queue.db` and sync automatically
  later (idempotent via `event_uid`, so retries can never duplicate attendance).
- Multiple photos per student (`faces/<ID>.jpg`, `faces/<ID>_left.jpg`, …) are
  all matched; the student's best embedding counts. Re-run `enroll` any time.
- `python tests/test_pipeline_sim.py` runs the tracker/confirmation/reconnect
  acceptance tests without cameras.

## Field tools — use these BEFORE changing any threshold
| Command | What it answers |
|---|---|
| `python zerolabs_edge_agent.py verify <ID>` | One enrolled student stands in front of the camera for 20 s. Prints face size, similarity to **their own** enrollment, rank, and a verdict: `ENROLLMENT_OK` / `TOO_FAR` / `WEAK_MATCH` / `LOOKS_LIKE_OTHER` / `ENROLLMENT_MISMATCH`. |
| `python zerolabs_edge_agent.py capture <ID>` | Saves the 3 best face crops of that student **from the actual camera** to `faces/<ID>_cam1..3.jpg`. Run `enroll` afterwards — camera-domain templates lift scores far more than any threshold change. |
| `enroll` | Now also prints a sanity report: different IDs with the same face (mixed-up photos) and IDs whose photos disagree with each other. |

Low similarity alone cannot distinguish an unenrolled person from blur, pose,
poor lighting or an enrollment mismatch. `verify` compares a known student with
their enrollment, but is not proof that the cloud saved attendance.

## 1.5.3 — "70 % match = present" + console slowdown fix (field log 2026-10-29 14:55)

- **School rule:** `recognition.present_confidence: 0.70`. The match % shown in the cloud is
  `0.5 + cosine / 2`, so **70 % = cosine 0.40**. This one value now sets the similarity floor
  for near, 55–99 px and back-bench faces. Margin and multi-frame checks are kept, so a
  look-alike classmate is not marked instead. Log lines now show `match=NN%`.
  **The cloud must accept it too:** set the cloud's minimum similarity to 0.40 (70 %).
  Otherwise events between 70 % and 72 % still go to Review.
- **Console no longer slows recognition:** `run` logs through a background writer. The
  window can be scrolled or clicked without freezing the agent (QuickEdit is turned off).
  `matching_ms` was 2–2.7 s in the log just from console writes.
- **Daily log file:** `logs/agent-YYYY-MM-DD.log` with timestamps. Send this file instead of
  screen recordings.
- **Quieter console:** routine `[TRACK] CREATED/EXPIRED` lines are shown only with `debug_recognition: true`.
- **Review wait no longer blocks clearly better evidence:** a student in Review is re-sent if
  the new match is ≥ 0.05 cosine stronger than the reviewed one.

## 1.5.2 — Slow / overloaded PC fixes (field log 2026-10-29)

The log showed version **1.5.0** still running (so the 1.5.1 fixes were not active) and the
PC getting slower and slower: `embed_ms` 8.7 s → 42 s per batch, AI cycle 11 s → 53 s,
`tracking_ms` 2 s. That pattern points to CPU starvation, most likely a second agent running.
- **Single-instance guard:** a second agent now prints `[AGENT_ALREADY_RUNNING]` and exits.
- **High-res pass goes idle automatically** when it finds no extra faces (`hires_added=0`, as on
  2560×1440 cameras), re-checking only every 10th cycle. That saves 1.3–5.7 s per cycle in the log.
- **Mirrored-crop averaging is off by default** (it doubled the cost of every back-bench face).
- **Back-bench confirmation is faster:** 3 samples minimum (was 5), still 3 passing
  evaluations at cosine ≥ 0.48 / margin ≥ 0.10.
- **Config migration (revision 4)** updates the old 1.5.0 far settings in `config.yaml`
  (0.45 → 0.48, 5 → 3 samples, flip off). A backup is written first.
- **`[PERF_WARNING] CPU_OVERLOADED`** is printed when a cycle exceeds 20 s, with what to check.
- **Optional GPU:** `venv\Scripts\pip install onnxruntime-directml` lets the agent use the PC's
  GPU (Intel/AMD/NVIDIA) through DirectML. It falls back to CPU automatically if that fails.

**Check after installing:** the banner must show `Agent version: 1.5.2 | Config revision: 4`
and `confirm_hits=3 flip_tta=False`. If it shows 1.5.0, the old files are still being run.

## 1.5.1 — Fixes for cloud "Pending Review" (field video 2026-10-28)

The register showed many correct names going to **Pending Review** with *"Local evidence
does not meet face-size, similarity or margin requirements"* or *"Recognition evidence is
outside the confirmation window"*, and the same students being sent again and again.
- **Evidence timestamps:** `recognition_time` is now the time of the confirming frame. Before,
  it was the time the event was queued, seconds later on a slow PC, which pushed the oldest
  sample outside the window. `evidence_window_s` always covers the samples sent (≤ 180 s).
- **Only supporting samples are sent:** the samples for the confirmed student, not the last
  5 attempts including unknown ones. `attempts_in_window` / `unknown_attempts` are reported separately.
- **Far tier meets the cloud's numbers:** the averaged face must pass 3 separate evaluations
  at cosine ≥ 0.48 and margin ≥ 0.10. 1.5.0 confirmed on 1 evaluation at 0.45.
- **No Review flooding:** a student the cloud sent to Review is not re-sent for 15 min
  (`recognition.review_cooldown_seconds`).
- **Dedupe survives restarts:** today's saved and in-review students are restored from
  `queue.db` (`[DEDUPE_RESTORED]`), so a crash or reboot no longer re-sends everyone
  ("Already Marked" rows).
- `[CLOUD_POLICY]` prints the cloud's local-AI policy once at startup. Share that line if
  events still go to Review.

**Still needs a cloud change:** if the cloud rejects faces smaller than 55 px outright, back-bench
events (`diagnostics.recognition_tier = "FAR_AGGREGATED"`) will still go to Review. See
`CLOUD_FAR_TIER.md` for the rule the cloud developer should add.

## 1.5.0 — Last-bench recognition (classroom, camera at the board)

**Symptom fixed:** faces were detected but only the front benches were ever recognised.
**Cause (two layers):**
1. A 4K frame was squeezed into an 864×480 detector input (scale 0.22), so back-bench
   faces under ~53 px were often not even detected.
2. Any face under `min_face_px` (55) was logged `FACE_TOO_SMALL` and **never compared**
   with the enrolled students. At 12–15 m (40–50 ft) faces are typically 25–50 px.

**What 1.5.0 does:**
- **High-res back-row pass** (`face.hires_pass`, `face.hires_rois`): the back-row region
  is detected again at a higher resolution in one extra forward pass, with no tile seams.
  `[CAMERA] hires_back_rows=ON` and `[FACE_STATUS] hires_added=` show its effect.
- **Far tier** (`far.*`, faces 32–54 px): sharper bicubic alignment plus a mirrored-crop
  average, and **multi-frame template aggregation**. A seated student is sampled about
  every 10–20 s, and the seat's embeddings are averaged. Confirmation needs the average
  ≥ 0.45 similarity, margin ≥ 0.10, ≥ 5 samples over ≥ 10 s, and ≥ 60 % of frames agreeing.
  It never fast-paths, and unknown faces pause after a full aggregate (`unknown_similarity`).
- Events carry `diagnostics.recognition_tier = FAR_AGGREGATED` and `aggregated_samples`.
- New field tool: `python zerolabs_edge_agent.py coverage [CAMERA_ID]`. Run it with the
  class seated. It counts faces per tier (NEAR / FAR / TOO_SMALL) and saves
  `coverage_<CAMERA>.jpg` with coloured boxes, so you can see which seats are recognisable.
- `verify <ID>` now reports the **aggregated** score for a student sitting at a far seat.

### What the camera must deliver (physics — software cannot add pixels)
Recognition needs the back-bench face to be **≥ 32 px wide (≥ 45 px recommended)**. A face
is ≈ 0.15 m wide, so at the last bench you need ≈ 300 px per metre of scene width:

| Camera at 15 m (50 ft)        | Scene width covered | Back-bench face |
|-------------------------------|--------------------:|----------------:|
| 4K (3840 px), 2.8 mm lens (~100°) | ≈ 36 m | ≈ 16 px ✗ |
| 4K, 4 mm lens (~80°)          | ≈ 25 m | ≈ 23 px ✗ |
| 4K, 6 mm lens (~55°)          | ≈ 15.5 m | ≈ 37 px ✓ (far tier) |
| 4K, 8 mm lens (~42°)          | ≈ 11.5 m | ≈ 50 px ✓ |
| 1080p (1920 px), any wide lens | —     | ≤ 12 px ✗ |

A narrow lens cuts off the front-row corners. Recommended setup: **two cameras on the same
agent**. Use one wide camera (2.8–4 mm) for the front half and one 4K varifocal/zoom
camera set to 6–8 mm for the back half. Attendance is deduplicated across cameras.
Mount both above the board at about 2.4–2.7 m with a small downward tilt. Use the **main
stream** (`subtype=0`), 8–10 fps, and enough front light so faces are not in silhouette.

### Settings for a 5-minute class scan
- `face.max_embeds_per_cycle: 16` (more students sampled per cycle).
- Set `face.hires_rois` to the back-row band only (tighter = faster).
- Typical: front benches confirm in seconds, and back benches in 1–3 minutes once each
  student has looked up a few times. Students with their head down for the whole 5 minutes
  cannot be recognised.
- CPU: the hires pass adds ~0.3–0.8 s per cycle on a mid-range CPU (measured: 4K, 2176×736
  hires input ≈ 290–450 ms). An Intel i5 (10th gen+) or better is recommended per 4K camera.

### Cloud note
The cloud validates `arcface-v3` evidence (cosine ≥ 0.45, margin ≥ 0.08, window ≤ 180 s).
FAR events satisfy those values on the aggregated score. If the cloud also enforces a
minimum face size (55 px), FAR events will land in **Review** until the cloud rules accept
`recognition_tier = FAR_AGGREGATED`.

## Existing installation: update to 1.3.0
1. Close the running agent window (including its automatic restart loop).
2. Download **Edge Agent 1.3.0** from Admin → AI Attendance → Cameras.
3. Extract the contents of `zerolabs-edge-agent` into the **existing installed
   folder**, replacing program files. Do NOT delete/replace `config.yaml`,
   `faces/`, `embeddings.pkl`, `queue.db`, or the Python environment.
4. Run `update.bat` (Windows), or `python zerolabs_edge_agent.py check-config`.
   Shipped defaults are migrated once (rev 2: face 70→55, hits 3→2, TTL 5→12;
   rev 3: fastpath_min_face_px 100→55). A timestamped config backup is saved
   first; URLs, camera keys and custom tuning remain intact.
5. Expect `version=1.3.0`, `policy=arcface-v3`, then `[CONFIG_OK]`. The
   authenticated check creates **no attendance**. `[CLOUD_UPDATE_REQUIRED]`
   means the school's cloud application also needs this release.
6. Run `start.bat`, or `python zerolabs_edge_agent.py run`.

### What 1.3.0 fixes (8 MP classroom, 40+ faces, slow CPU)
Recording 2026-09-08 showed `faces=44 insightface_ms≈5700 track_ttl_s=17.8`:
one AI cycle took ~6 s and only 10 faces were embedded per cycle, so every
student was re-evaluated only every ~18 s. 55–99 px faces needed 3 hits inside a
fixed 30 s window — impossible by construction — so matches like
`score=0.646 margin=0.391` were logged `INSUFFICIENT_HITS` forever.
- **Evidence-gated fast-path**: 55–99 px faces confirm on one frame when
  similarity ≥ 0.58 AND margin ≥ 0.22 (≥100 px unchanged at 0.52/0.16).
- **Throughput-scaled evidence window**: `window_seconds` is auto-raised to
  4× the measured per-student revisit interval (cap 180 s, cloud enforces the
  same cap). `[BUDGET]` prints `revisit_s` and `evidence_window_s` every 5 s.
- **Seat re-attachment**: a CANDIDATE track lost to detection flicker is
  restored (`status=REATTACHED`) when a face reappears at the same seat.
- **Embedding budget**: confirmed seats are re-identified every 60 s and only
  with spare budget; unconfirmed students always go first.
- **Detector shaped like the stream**: 640² budget becomes 864×480 for 16:9
  (no 44 % letterbox padding → faces 35 % larger in the detector). 4K sources
  never downgrade to 480. `[CAMERA]` prints `det_scale` and the minimum
  detectable face size.
- **HW video decode** (`rtsp.hw_decode: true`, D3D11VA on Windows) with automatic
  software fallback; `[CAMERA] decode=...` shows what is in use. If it still says
  SOFTWARE on a slow PC, set the camera main stream to 8–10 fps.

### What counts as success
- `[CONFIRMED]`: face identity passed local evidence checks; not yet attendance.
- `[ATTENDANCE_QUEUED] ... saved=false`: durable local event awaiting cloud.
- `[ATTENDANCE_SAVED] ... status=PRESENT/LATE/ALREADY_MARKED attendance_id=...`:
  the cloud acknowledged a persisted record in **AI Attendance → Register**.
- `[ATTENDANCE_REVIEW]`: not automatically marked; inspect the stated reason
  and **Review**. Old review items are NOT automatically approved by this update.
- `[OUTSIDE_WINDOW]`: current IST time is outside the configured AM/PM windows.
  The update does not change the school's attendance schedule.
- `[ATTENDANCE_REJECTED/BLOCKED/RETRY]`: not marked; the log and SQLite
  `last_response` contain the actual response. Failed HTTP requests are never
  reported as saved. Offline events retry with their original event ID/time.

### Recognition safety
The cloud validates `arcface-v3` evidence directly: minimum cosine 0.45,
margin 0.08, 2 distinct frames; 55–99px faces need cosine 0.48 and 3 frames.
Single-frame fastpath: ≥100px cosine ≥0.52 & margin ≥0.16; 55–99px cosine
≥0.58 & margin ≥0.22; never with a conflicting candidate in the window.
Native CP PLUS confidence thresholds remain unchanged. Unknown, ambiguous,
undersized, or conflicting matches are not forced into attendance.

Hardware-free regression tests do not establish recognition accuracy for every
student at a particular camera distance; validate against the real class roster.

## Calibrate before trusting
Run for a few days in parallel with teacher attendance. Watch the Review queue
and tune `match_threshold` in config.yaml (and the cloud Settings thresholds)
for your gate's lighting/angle. Do not lower thresholds to "make it work".
