# Trishul Edge Agent — Local AI Face Recognition (Mode B)

Runs **inside Trishul High School** on a PC/mini-server on the same LAN as the CCTV/CP PLUS
cameras (or directly attached USB camera). It reads RTSP streams, detects & recognizes student
faces locally using InsightFace (SCRFD + ArcFace `arcface-v3`), and pushes attendance metadata
plus live snapshots directly to your Trishul Attendance web application.

When running (`start.bat` / `python trishul_edge_agent.py run`), **Live Monitor** in the web app
automatically turns on the live camera feed (`Live View`) and marks recognized students Present.

## Quick Start (Windows)
1. Double-click **`install.bat`** (one-time Python dependency setup).
2. Ensure student photos are inside **`faces/<STUDENT_ID>.jpg`** (already pre-bundled if downloaded from Live Monitor after uploading photos!).
3. Double-click **`enroll.bat`** to build `embeddings.pkl` and verify no duplicate faces exist across IDs.
4. Double-click **`diagnose.bat`** to verify network connectivity, RTSP stream, and device key auth.
5. Double-click **`start.bat`** — Live Monitor in the web console immediately activates and streams the live camera feed!

## Commands
- `python trishul_edge_agent.py enroll` — build `embeddings.pkl` from `faces/<STUDENT_ID>.jpg`
- `python trishul_edge_agent.py run` — start live RTSP capture, snapshot upload, heartbeat, and AI recognition
- `python trishul_edge_agent.py diagnose` — check `/api/health`, RTSP socket, `X-Device-Key`, and sample frame
- `python trishul_edge_agent.py check-config` — validate `config.yaml` and cloud `arcface-v3` compatibility
- `python trishul_edge_agent.py verify <STUDENT_ID>` — verify a single student's enrollment against live camera
- `python trishul_edge_agent.py capture <STUDENT_ID>` — capture camera-domain templates to `faces/<ID>_cam1..3.jpg`
- `python trishul_edge_agent.py coverage [CAMERA_ID]` — audit NEAR / FAR / TOO_SMALL classroom seat coverage

## Windows Auto-Start
- Right-click **`setup-autostart.bat`** -> Run as administrator to launch automatically on Windows boot.
- Double-click **`remove-autostart.bat`** to disable auto-start.
