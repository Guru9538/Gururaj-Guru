import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  CheckCircle2,
  ImagePlus,
  Info,
  Play,
  Radio,
  RefreshCw,
  ScanFace,
  ShieldCheck,
  Sparkles,
  UserCheck,
  UserX,
  Video,
  X,
} from 'lucide-react';
import {
  AppSettings,
  AttendanceByDate,
  DetectedFaceBox,
  DetectionMethod,
  EdgeCameraInfo,
  EdgeRecognitionEventRecord,
  Student,
} from '../types';
import {
  detectAndMatchImage,
  detectAndMatchVideoFrame,
  drawFaceOverlay,
  isRealFacePhoto,
  preloadFaceModels,
  preloadStudentDescriptors,
} from '../utils/faceEngine';
import { sortClassLabels } from '../utils/attendanceLogic';
import { StudentAvatar } from '../components/StudentAvatar';
import { EdgeAgentPanel } from '../components/EdgeAgentPanel';

interface LiveMonitorPageProps {
  students: Student[];
  attendanceByDate: AttendanceByDate;
  todayIso: string;
  settings: AppSettings;
  authToken: string;
  onScanMatchedStudents: (
    matches: Array<{ student: Student; confidence: number }>,
    method: DetectionMethod
  ) => number;
}

export const LiveMonitorPage: React.FC<LiveMonitorPageProps> = ({
  students,
  attendanceByDate,
  todayIso,
  settings,
  authToken,
  onScanMatchedStudents,
}) => {
  const [selectedClass, setSelectedClass] = useState<string>('ALL');
  const [rtspUrl, setRtspUrl] = useState<string>('');
  const [liveStreamUrl, setLiveStreamUrl] = useState<string | null>(null);
  const [streamStatusMsg, setStreamStatusMsg] = useState<string>('');
  const [cameraStatus, setCameraStatus] = useState<'starting' | 'active' | 'blocked'>('starting');
  const [cameraError, setCameraError] = useState<string>('');
  const [cameraFacing, setCameraFacing] = useState<'user' | 'environment'>('environment');
  const [videoDevices, setVideoDevices] = useState<Array<{ deviceId: string; label: string }>>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [autoScan, setAutoScan] = useState<boolean>(true);
  const [isScanning, setIsScanning] = useState<boolean>(false);
  const [scanNotice, setScanNotice] = useState<string>('');
  const [lastDetections, setLastDetections] = useState<DetectedFaceBox[]>([]);
  const [lastScanStamp, setLastScanStamp] = useState<string>('Waiting for first scan');
  const [simulatedStudents, setSimulatedStudents] = useState<Student[]>([]);
  const [uploadedImage, setUploadedImage] = useState<{ name: string; dataUrl: string } | null>(null);
  const [edgeCameras, setEdgeCameras] = useState<EdgeCameraInfo[]>([]);
  const [activeEdgeCameraId, setActiveEdgeCameraId] = useState<string | null>(null);
  const [dismissedEdgeCamera, setDismissedEdgeCamera] = useState<boolean>(false);
  const [hasEdgeFrame, setHasEdgeFrame] = useState<boolean>(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const simBgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const seenEdgeEventUidsRef = useRef<Set<string>>(new Set());
  const lastFetchedSnapSeqRef = useRef<string>('');
  const studentsRef = useRef<Student[]>(students);
  studentsRef.current = students;
  const onScanMatchedStudentsRef = useRef(onScanMatchedStudents);
  onScanMatchedStudentsRef.current = onScanMatchedStudents;

  const scopedStudents = useMemo(() => {
    return students.filter((s) => selectedClass === 'ALL' || s.classLabel === selectedClass);
  }, [students, selectedClass]);

  const todayRecords = attendanceByDate[todayIso] ?? {};

  const { presentCount, absentCount, realPhotoCount } = useMemo(() => {
    let present = 0;
    let realPhotos = 0;
    for (const s of scopedStudents) {
      if (todayRecords[s.id]?.status === 'Present') present++;
      if (isRealFacePhoto(s.photoUrl)) realPhotos++;
    }
    return {
      presentCount: present,
      absentCount: Math.max(0, scopedStudents.length - present),
      realPhotoCount: realPhotos,
    };
  }, [scopedStudents, todayRecords]);

  const classOptions = useMemo(() => {
    const set = new Set(students.map((s) => s.classLabel));
    return sortClassLabels(Array.from(set));
  }, [students]);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  }, []);

  const refreshVideoDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cams = devices
        .filter((d) => d.kind === 'videoinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `Camera ${idx + 1}`,
        }));
      setVideoDevices(cams);
    } catch {
      // Ignore enumerateDevices permission issues
    }
  }, []);

  const startCamera = useCallback(
    async (overrideDeviceId?: string, overrideFacing?: 'user' | 'environment') => {
      stopCamera();
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraStatus('blocked');
        setCameraError(
          'Browser camera API is unavailable in this environment. Connect an HTTP camera snapshot URL or upload a classroom picture.'
        );
        return;
      }

      setCameraStatus('starting');
      setCameraError('');
      setScanNotice('');

      const targetDevice = overrideDeviceId !== undefined ? overrideDeviceId : selectedDeviceId;
      const targetFacing = overrideFacing !== undefined ? overrideFacing : cameraFacing;

      const videoConstraints: MediaTrackConstraints = targetDevice
        ? { deviceId: { exact: targetDevice }, width: { ideal: 1280 }, height: { ideal: 720 } }
        : { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: targetFacing };

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setCameraStatus('active');
        void refreshVideoDevices();
      } catch {
        // Fallback to basic constraints if requested facingMode/resolution is unavailable
        try {
          const fallbackStream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          });
          streamRef.current = fallbackStream;
          if (videoRef.current) {
            videoRef.current.srcObject = fallbackStream;
            await videoRef.current.play().catch(() => {});
          }
          setCameraStatus('active');
          void refreshVideoDevices();
        } catch {
          setCameraStatus('blocked');
          setCameraError(
            'Camera permission was denied or no webcam was detected. Click Retry Camera, connect an HTTP snapshot camera URL, or upload a classroom photo.'
          );
        }
      }
    },
    [stopCamera, selectedDeviceId, cameraFacing, refreshVideoDevices]
  );

  const activeEdgeCamera = useMemo(() => {
    if (!activeEdgeCameraId) return null;
    return edgeCameras.find((c) => c.cameraId === activeEdgeCameraId) ?? null;
  }, [edgeCameras, activeEdgeCameraId]);

  const isEdgeLive = Boolean(activeEdgeCamera?.isLive && !uploadedImage && !dismissedEdgeCamera);

  const refreshEdgeState = useCallback(async () => {
    if (!authToken) return;
    try {
      const resp = await fetch('/api/v1/attendance/edge-events', {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (!resp.ok) return;
      const data = (await resp.json().catch(() => null)) as {
        cameras?: EdgeCameraInfo[];
        events?: EdgeRecognitionEventRecord[];
      } | null;
      if (!data) return;

      const cams = Array.isArray(data.cameras) ? data.cameras : [];
      setEdgeCameras(cams);

      // Auto-turn on Live Camera View whenever an Edge Agent camera starts streaming
      const liveCam = cams.find((c) => c.isLive);
      if (liveCam && !uploadedImage && !dismissedEdgeCamera) {
        setActiveEdgeCameraId((prev) => {
          const prevStillLive = prev ? cams.some((c) => c.cameraId === prev && c.isLive) : false;
          return prevStillLive ? prev : liveCam.cameraId;
        });
      } else if (!liveCam) {
        setHasEdgeFrame(false);
      }

      // Ingest new PRESENT / LATE events pushed by the Edge Agent
      const events = Array.isArray(data.events) ? data.events : [];
      const newMatches: Array<{ student: Student; confidence: number }> = [];
      const newDetectionBoxes: DetectedFaceBox[] = [];

      for (const ev of [...events].reverse()) {
        const key = ev.eventUid || `${ev.cameraId}:${ev.studentId}:${ev.recognitionTime}`;
        if (seenEdgeEventUidsRef.current.has(key)) continue;
        seenEdgeEventUidsRef.current.add(key);

        if (ev.attendanceStatus !== 'PRESENT' && ev.attendanceStatus !== 'LATE') continue;

        const student = studentsRef.current.find((s) => s.id === ev.studentId);
        if (student) {
          newMatches.push({ student, confidence: ev.confidencePct });
        }
        newDetectionBoxes.unshift({
          x: 0,
          y: 0,
          width: 0,
          height: 0,
          studentId: student?.id ?? ev.studentId,
          studentName: student?.name ?? `Student ${ev.studentId}`,
          confidence: ev.confidencePct,
          matched: true,
        });
      }

      if (newDetectionBoxes.length > 0) {
        setLastDetections((prev) => {
          const merged = [...newDetectionBoxes, ...prev];
          const seenIds = new Set<string>();
          return merged.filter((box) => {
            const idKey = box.studentId || box.studentName;
            if (seenIds.has(idKey)) return false;
            seenIds.add(idKey);
            return true;
          }).slice(0, 30);
        });
        setLastScanStamp(
          new Date().toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          })
        );
      }

      if (newMatches.length > 0) {
        onScanMatchedStudentsRef.current(newMatches, 'Edge Agent AI');
      }
    } catch {
      // Ignore transient poll errors
    }
  }, [authToken, uploadedImage, dismissedEdgeCamera]);

  useEffect(() => {
    void refreshEdgeState();
    const timer = window.setInterval(() => {
      void refreshEdgeState();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [refreshEdgeState]);

  // Draw live Edge Agent JPEG snapshot onto the main canvas whenever snapshotSeq advances
  useEffect(() => {
    if (!isEdgeLive || !activeEdgeCamera || activeEdgeCamera.snapshotSeq <= 0 || !authToken) {
      return;
    }

    const snapToken = `${activeEdgeCamera.cameraId}:${activeEdgeCamera.snapshotSeq}`;
    if (lastFetchedSnapSeqRef.current === snapToken) return;

    let cancelled = false;
    (async () => {
      try {
        const resp = await fetch(
          `/api/v1/attendance/camera-snapshot/${encodeURIComponent(activeEdgeCamera.cameraId)}?seq=${activeEdgeCamera.snapshotSeq}`,
          { headers: { Authorization: `Bearer ${authToken}` } }
        );
        if (!resp.ok || cancelled) return;
        const blob = await resp.blob();
        if (cancelled) return;
        const objectUrl = URL.createObjectURL(blob);
        const img = new Image();
        img.onload = () => {
          URL.revokeObjectURL(objectUrl);
          if (cancelled) return;
          const bgCanvas = simBgCanvasRef.current;
          const overlay = overlayCanvasRef.current;
          if (!bgCanvas) return;
          const w = 960;
          const h = 540;
          bgCanvas.width = w;
          bgCanvas.height = h;
          const ctx = bgCanvas.getContext('2d');
          if (!ctx) return;

          const natW = img.naturalWidth || w;
          const natH = img.naturalHeight || h;
          const fitScale = Math.min(w / natW, h / natH);
          const fitW = natW * fitScale;
          const fitH = natH * fitScale;
          const fitX = (w - fitW) / 2;
          const fitY = (h - fitH) / 2;

          ctx.fillStyle = '#0F172A';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, fitX, fitY, fitW, fitH);
          if (overlay) {
            drawFaceOverlay(overlay, w, h, []);
          }
          lastFetchedSnapSeqRef.current = snapToken;
          setHasEdgeFrame(true);
        };
        img.onerror = () => {
          URL.revokeObjectURL(objectUrl);
        };
        img.src = objectUrl;
      } catch {
        // Ignore transient snapshot fetch errors
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isEdgeLive, activeEdgeCamera, authToken]);

  useEffect(() => {
    preloadFaceModels()
      .then(() => preloadStudentDescriptors(students))
      .catch(() => {});
  }, [students]);

  useEffect(() => {
    if (isEdgeLive) {
      stopCamera();
      return;
    }
    startCamera();
    return () => {
      stopCamera();
    };
  }, [isEdgeLive, startCamera, stopCamera]);

  const renderSimulatedScene = useCallback(
    (chosen: Student[], boxes: DetectedFaceBox[]) => {
      const bgCanvas = simBgCanvasRef.current;
      const overlay = overlayCanvasRef.current;
      if (!bgCanvas || !overlay) return;

      const w = 960;
      const h = 540;
      bgCanvas.width = w;
      bgCanvas.height = h;
      const ctx = bgCanvas.getContext('2d');
      if (!ctx) return;

      // Clean classroom backdrop
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, '#0F172A');
      grad.addColorStop(1, '#1E293B');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      // Subtle classroom grid lines
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
      ctx.lineWidth = 1;
      for (let gx = 80; gx < w; gx += 80) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, h);
        ctx.stroke();
      }
      for (let gy = 80; gy < h; gy += 80) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(w, gy);
        ctx.stroke();
      }

      // Draw student frames inside the simulated feed
      chosen.forEach((student, idx) => {
        const box = boxes[idx];
        if (!box) return;
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          ctx.save();
          ctx.beginPath();
          ctx.roundRect(box.x, box.y, box.width, box.height, 8);
          ctx.clip();
          ctx.drawImage(img, box.x, box.y, box.width, box.height);
          ctx.restore();
          drawFaceOverlay(overlay, w, h, boxes);
        };
        img.src = student.photoUrl;
      });

      drawFaceOverlay(overlay, w, h, boxes);
    },
    []
  );

  const runSimulateScan = useCallback(() => {
    const enrolled = scopedStudents.filter((s) => s.biometricEnrolled);
    if (enrolled.length === 0) return;

    // Prefer picking absent enrolled students first so the demo visibly marks new students Present
    const absentEnrolled = enrolled.filter((s) => todayRecords[s.id]?.status !== 'Present');
    const pool = absentEnrolled.length > 0 ? absentEnrolled : enrolled;
    const pickCount = Math.min(pool.length, absentEnrolled.length > 0 ? Math.min(3, pool.length) : 2);

    const shuffled = [...pool].sort(() => Math.random() - 0.5);
    const picked = shuffled.slice(0, pickCount);

    const w = 960;
    const h = 540;
    const slotW = w / (picked.length + 1);

    const boxes: DetectedFaceBox[] = picked.map((student, idx) => {
      const boxW = 185;
      const boxH = 215;
      const centerX = slotW * (idx + 1);
      const centerY = h * 0.5;
      const minConf = Math.max(settings.confidenceThreshold, 91);
      const confidence = Number(
        Math.min(99.4, minConf + Math.random() * (98.8 - minConf)).toFixed(1)
      );

      return {
        x: Math.round(centerX - boxW / 2),
        y: Math.round(centerY - boxH / 2),
        width: boxW,
        height: boxH,
        studentId: student.id,
        studentName: student.name,
        confidence,
        matched: confidence >= settings.confidenceThreshold,
      };
    });

    setSimulatedStudents(picked);
    setLastDetections(boxes);
    setLastScanStamp(
      new Date().toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    );
    renderSimulatedScene(picked, boxes);

    const matchedPayload = boxes
      .filter((b) => b.matched && b.studentId)
      .map((b) => ({
        student: picked.find((s) => s.id === b.studentId)!,
        confidence: b.confidence,
      }))
      .filter((item) => Boolean(item.student));

    if (matchedPayload.length > 0) {
      onScanMatchedStudents(matchedPayload, 'Simulated Scan');
    }
  }, [
    scopedStudents,
    todayRecords,
    settings.confidenceThreshold,
    renderSimulatedScene,
    onScanMatchedStudents,
  ]);

  const scanUploadedPhoto = useCallback(
    async (dataUrl: string): Promise<boolean> => {
      const bgCanvas = simBgCanvasRef.current;
      const overlay = overlayCanvasRef.current;
      if (!bgCanvas || !overlay) return false;

      const w = 960;
      const h = 540;
      bgCanvas.width = w;
      bgCanvas.height = h;
      const bgCtx = bgCanvas.getContext('2d');
      if (!bgCtx) return false;

      const img = new Image();
      img.crossOrigin = 'anonymous';
      const loaded = await new Promise<boolean>((resolve) => {
        img.onload = () => resolve(Boolean(img.naturalWidth));
        img.onerror = () => resolve(false);
        img.src = dataUrl;
      });

      if (!loaded || !img.naturalWidth) return false;

      const natW = img.naturalWidth || w;
      const natH = img.naturalHeight || h;
      const fitScale = Math.min(w / natW, h / natH);
      const fitW = natW * fitScale;
      const fitH = natH * fitScale;
      const fitX = (w - fitW) / 2;
      const fitY = (h - fitH) / 2;

      bgCtx.fillStyle = '#0F172A';
      bgCtx.fillRect(0, 0, w, h);
      bgCtx.drawImage(img, fitX, fitY, fitW, fitH);
      drawFaceOverlay(overlay, w, h, []);

      const { boxes, drawRect } = await detectAndMatchImage(
        img,
        w,
        h,
        scopedStudents,
        settings.confidenceThreshold
      );

      bgCtx.fillStyle = '#0F172A';
      bgCtx.fillRect(0, 0, w, h);
      bgCtx.drawImage(img, drawRect.dx, drawRect.dy, drawRect.dw, drawRect.dh);
      drawFaceOverlay(overlay, w, h, boxes);

      setLastDetections(boxes);
      setLastScanStamp(
        new Date().toLocaleTimeString('en-US', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        })
      );

      const matches = boxes
        .filter((b) => b.matched && b.studentId)
        .map((b) => ({
          student: scopedStudents.find((s) => s.id === b.studentId)!,
          confidence: b.confidence,
        }))
        .filter((m) => Boolean(m.student));

      if (matches.length > 0) {
        onScanMatchedStudents(matches, 'AI Face Scan');
      }
      return true;
    },
    [scopedStudents, settings.confidenceThreshold, onScanMatchedStudents]
  );

  const scanLiveHttpFrame = useCallback(
    async (streamUrl: string) => {
      const separator = streamUrl.includes('?') ? '&' : '?';
      const bustUrl = `${streamUrl}${separator}_t=${Date.now()}`;
      const ok = await scanUploadedPhoto(bustUrl);
      if (!ok) {
        throw new Error('Could not load live HTTP snapshot');
      }
    },
    [scanUploadedPhoto]
  );

  const handleImageFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setScanNotice('');
    setLiveStreamUrl(null);
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = String(reader.result ?? '');
      if (!dataUrl) return;
      setSimulatedStudents([]);
      setUploadedImage({ name: file.name, dataUrl });
      setIsScanning(true);
      try {
        await scanUploadedPhoto(dataUrl);
      } finally {
        setIsScanning(false);
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const clearUploadedImage = () => {
    setUploadedImage(null);
    setLiveStreamUrl(null);
    setScanNotice('');
    setLastDetections([]);
    if (isEdgeLive) {
      setDismissedEdgeCamera(true);
      setActiveEdgeCameraId(null);
      setHasEdgeFrame(false);
      lastFetchedSnapSeqRef.current = '';
    }
    if (overlayCanvasRef.current) {
      const ctx = overlayCanvasRef.current.getContext('2d');
      ctx?.clearRect(0, 0, overlayCanvasRef.current.width, overlayCanvasRef.current.height);
    }
  };

  const handleConnectCameraStream = async () => {
    const trimmed = rtspUrl.trim();
    if (!trimmed) {
      setStreamStatusMsg('Enter a camera URL (e.g. http://192.168.1.45:8080/shot.jpg or rtsp://...).');
      return;
    }

    if (/^rtsp:\/\//i.test(trimmed)) {
      setLiveStreamUrl(null);
      setStreamStatusMsg(
        'Browsers cannot play raw RTSP directly. Point your CCTV NVR/MediaMTX gateway to an HTTP snapshot URL (http://.../shot.jpg) or attach a USB/capture camera.'
      );
      return;
    }

    if (!/^https?:\/\//i.test(trimmed)) {
      setStreamStatusMsg('Enter a valid http://, https:// snapshot URL or rtsp:// stream URL.');
      return;
    }

    setUploadedImage(null);
    setSimulatedStudents([]);
    setScanNotice('');
    setStreamStatusMsg('Connecting live HTTP camera feed...');
    setLiveStreamUrl(trimmed);
    setIsScanning(true);
    try {
      await scanLiveHttpFrame(trimmed);
      setStreamStatusMsg('Live HTTP camera feed connected and scanning.');
    } catch {
      setLiveStreamUrl(null);
      setStreamStatusMsg(
        'Could not read image pixels from this camera URL (check network reachability or CORS headers).'
      );
    } finally {
      setIsScanning(false);
    }
  };

  const runLiveScan = useCallback(async () => {
    if (isScanning) return;
    setScanNotice('');
    setIsScanning(true);

    try {
      if (uploadedImage) {
        await scanUploadedPhoto(uploadedImage.dataUrl);
      } else if (liveStreamUrl) {
        await scanLiveHttpFrame(liveStreamUrl);
      } else if (cameraStatus === 'active' && videoRef.current && overlayCanvasRef.current) {
        const video = videoRef.current;
        if (video.readyState < 2 || video.videoWidth === 0) {
          return;
        }
        const boxes = await detectAndMatchVideoFrame(
          video,
          scopedStudents,
          settings.confidenceThreshold
        );
        drawFaceOverlay(
          overlayCanvasRef.current,
          video.videoWidth || 960,
          video.videoHeight || 540,
          boxes
        );
        setLastDetections(boxes);
        setLastScanStamp(
          new Date().toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          })
        );

        const matches = boxes
          .filter((b) => b.matched && b.studentId)
          .map((b) => ({
            student: scopedStudents.find((s) => s.id === b.studentId)!,
            confidence: b.confidence,
          }))
          .filter((m) => Boolean(m.student));

        if (matches.length > 0) {
          onScanMatchedStudents(matches, 'AI Face Scan');
        }
      } else if (settings.demoMode) {
        runSimulateScan();
      } else {
        setScanNotice(
          'No live camera feed or classroom picture is active. Start your camera, connect an HTTP camera URL, or click Upload Classroom Pic.'
        );
      }
    } finally {
      setIsScanning(false);
    }
  }, [
    isScanning,
    uploadedImage,
    liveStreamUrl,
    scanUploadedPhoto,
    scanLiveHttpFrame,
    cameraStatus,
    scopedStudents,
    settings.confidenceThreshold,
    settings.demoMode,
    onScanMatchedStudents,
    runSimulateScan,
  ]);

  // Auto-scan interval (runs automatically on active live webcam or HTTP snapshot feed)
  useEffect(() => {
    if (!autoScan) return;
    if (cameraStatus !== 'active' && !liveStreamUrl) return;

    const intervalMs = Math.max(2, settings.scanIntervalSeconds) * 1000;
    const timer = window.setInterval(() => {
      runLiveScan();
    }, intervalMs);

    return () => window.clearInterval(timer);
  }, [autoScan, cameraStatus, liveStreamUrl, settings.scanIntervalSeconds, runLiveScan]);

  return (
    <div className="space-y-6">
      {/* Top Controls & Counters */}
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-col gap-3.5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label htmlFor="monitor-class-select" className="mb-1 block text-xs font-semibold text-slate-600">
                  Classroom &amp; Section
                </label>
                <select
                  id="monitor-class-select"
                  value={selectedClass}
                  onChange={(e) => setSelectedClass(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
                >
                  <option value="ALL">All Classes ({classOptions.length})</option>
                  {classOptions.map((cls) => (
                    <option key={cls} value={cls}>
                      Class {cls}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 pb-0.5">
                <div className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 tabular-nums whitespace-nowrap">
                  <UserCheck className="h-4 w-4" aria-hidden="true" />
                  <span data-testid="live-present-count">Present: {presentCount}</span>
                </div>
                <div className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 tabular-nums whitespace-nowrap">
                  <UserX className="h-4 w-4" aria-hidden="true" />
                  <span data-testid="live-absent-count">Absent: {absentCount}</span>
                </div>
                <div
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold tabular-nums whitespace-nowrap ${
                    realPhotoCount > 0
                      ? 'border-blue-200 bg-blue-50 text-[#1E3A8A]'
                      : 'border-amber-200 bg-amber-50 text-amber-800'
                  }`}
                >
                  <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    Face Photos Ready: {realPhotoCount} / {scopedStudents.length}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {scopedStudents.length > 0 && realPhotoCount === 0 && (
            <div
              role="status"
              className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
            >
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
              <span>
                <strong>No real student photos uploaded for this class yet.</strong> Faces detected in
                classroom photos or webcam will show as <strong>Unidentified</strong> instead of
                guessing wrong names. Upload your <span className="font-mono">Faces</span> folder in{' '}
                <strong>Import &amp; Enroll</strong> and select the matching classroom before scanning.
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2.5">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={autoScan}
                onChange={(e) => setAutoScan(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-[#1E3A8A] focus:ring-[#1E3A8A]"
              />
              <span className="tabular-nums">Auto-Scan ({settings.scanIntervalSeconds}s)</span>
            </label>

            <button
              type="button"
              onClick={runLiveScan}
              disabled={isScanning}
              className="inline-flex items-center gap-2 rounded-lg bg-[#1E3A8A] px-4 py-2 text-xs font-semibold text-white hover:bg-[#172E6E] disabled:opacity-60 transition-colors whitespace-nowrap"
            >
              <ScanFace className="h-4 w-4" aria-hidden="true" />
              <span>{isScanning ? 'Scanning...' : 'Scan Classroom Now'}</span>
            </button>

            {settings.demoMode && (
              <button
                type="button"
                onClick={() => {
                  setUploadedImage(null);
                  setLiveStreamUrl(null);
                  setScanNotice('');
                  runSimulateScan();
                }}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 transition-colors whitespace-nowrap"
              >
                <Sparkles className="h-4 w-4 text-[#1E3A8A]" aria-hidden="true" />
                <span>Simulate Scan</span>
              </button>
            )}

            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 transition-colors whitespace-nowrap">
              <ImagePlus className="h-4 w-4 text-[#1E3A8A]" aria-hidden="true" />
              <span>Upload Classroom Pic</span>
              <input
                ref={imageInputRef}
                type="file"
                accept="image/*"
                onChange={handleImageFileSelected}
                aria-label="Upload classroom or student image"
                className="sr-only"
              />
            </label>

            {videoDevices.length > 1 ? (
              <select
                aria-label="Select camera device"
                value={selectedDeviceId}
                onChange={(e) => {
                  const id = e.target.value;
                  setSelectedDeviceId(id);
                  void startCamera(id, cameraFacing);
                }}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 focus:border-[#1E3A8A] focus:outline-none"
              >
                <option value="">Default Camera</option>
                {videoDevices.map((cam) => (
                  <option key={cam.deviceId} value={cam.deviceId}>
                    {cam.label}
                  </option>
                ))}
              </select>
            ) : (
              <button
                type="button"
                onClick={() => {
                  const nextFacing = cameraFacing === 'environment' ? 'user' : 'environment';
                  setCameraFacing(nextFacing);
                  void startCamera(selectedDeviceId, nextFacing);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap"
              >
                <RefreshCw className="h-3.5 w-3.5 text-[#1E3A8A]" aria-hidden="true" />
                <span>{cameraStatus === 'active' ? 'Switch Camera' : 'Start Camera'}</span>
              </button>
            )}
          </div>

          {scanNotice && (
            <div
              role="status"
              className="flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-medium text-[#1E3A8A]"
            >
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{scanNotice}</span>
            </div>
          )}
        </div>
      </section>

      {/* Main Feed + Detection Results Split */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        {/* Video & Canvas Overlay */}
        <div className="xl:col-span-2 space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap">
              <div className="flex min-w-0 items-center gap-2">
                {uploadedImage ? (
                  <ImagePlus className="h-4 w-4 shrink-0 text-[#1E3A8A]" aria-hidden="true" />
                ) : isEdgeLive || cameraStatus === 'active' || liveStreamUrl ? (
                  <Radio className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
                ) : (
                  <CameraOff className="h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
                )}
                <h2
                  className="truncate text-sm font-semibold text-slate-900"
                  title={uploadedImage ? `Uploaded Image Scan (${uploadedImage.name})` : undefined}
                >
                  {uploadedImage
                    ? `Uploaded Image Scan (${uploadedImage.name})`
                    : isEdgeLive && activeEdgeCamera
                    ? `Live Edge Agent Camera (${activeEdgeCamera.name} · ${activeEdgeCamera.fps.toFixed(1)} FPS)`
                    : liveStreamUrl
                    ? 'Live IP Camera Feed'
                    : cameraStatus === 'active'
                    ? 'Live Classroom Camera Feed'
                    : 'Live Classroom Camera (Standby)'}
                </h2>
                {isEdgeLive && (
                  <span
                    data-testid="edge-live-badge"
                    className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-0.5 text-[11px] font-semibold text-white whitespace-nowrap"
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse" />
                    <span>LIVE AGENT</span>
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                {(uploadedImage || liveStreamUrl || isEdgeLive) && (
                  <button
                    type="button"
                    onClick={clearUploadedImage}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                    <span>{liveStreamUrl || isEdgeLive ? 'Disconnect Feed' : 'Clear Image'}</span>
                  </button>
                )}
                <span className="text-xs text-slate-500 tabular-nums">
                  Threshold: {settings.confidenceThreshold}% · Last scan: {lastScanStamp}
                </span>
              </div>
            </div>

            <div className="relative min-h-[260px] sm:min-h-0 aspect-video w-full overflow-hidden rounded-lg border border-slate-200 bg-slate-900">
              {/* Live webcam video */}
              <video
                ref={videoRef}
                muted
                playsInline
                className={`h-full w-full object-cover ${
                  !isEdgeLive && cameraStatus === 'active' && !uploadedImage && !liveStreamUrl
                    ? 'block'
                    : 'hidden'
                }`}
              />

              {/* Live Edge Agent snapshot, HTTP snapshot, uploaded classroom pic, or simulation canvas */}
              <canvas
                ref={simBgCanvasRef}
                data-testid="edge-snapshot-canvas"
                className={`h-full w-full object-contain ${
                  uploadedImage ||
                  liveStreamUrl ||
                  (isEdgeLive && hasEdgeFrame) ||
                  (!isEdgeLive && cameraStatus !== 'active' && simulatedStudents.length > 0)
                    ? 'block'
                    : 'hidden'
                }`}
              />

              {/* Active waiting overlay when Edge Agent is connected before first JPEG snapshot arrives */}
              {isEdgeLive && !hasEdgeFrame && activeEdgeCamera && (
                <div className="absolute inset-0 flex flex-col items-center justify-center px-4 py-4 text-center text-white">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400">
                    <Radio className="h-6 w-6 animate-pulse" aria-hidden="true" />
                  </div>
                  <p className="mt-2.5 text-sm font-semibold">
                    Edge Agent Connected ({activeEdgeCamera.name})
                  </p>
                  <p className="mt-1 max-w-md text-xs text-slate-300">
                    Receiving live camera heartbeat ({activeEdgeCamera.fps.toFixed(1)} FPS). Waiting for first JPEG snapshot frame...
                  </p>
                </div>
              )}

              {/* Empty state when camera blocked and no live feed/image loaded yet */}
              {!isEdgeLive &&
                !uploadedImage &&
                !liveStreamUrl &&
                cameraStatus !== 'active' &&
                simulatedStudents.length === 0 && (
                <div className="absolute inset-0 flex flex-col items-center justify-center px-4 py-4 text-center text-white">
                  <div className="flex h-10 w-10 sm:h-12 sm:w-12 shrink-0 items-center justify-center rounded-full bg-slate-800 text-slate-300">
                    <Camera className="h-5 w-5 sm:h-6 sm:w-6" aria-hidden="true" />
                  </div>
                  <p className="mt-2.5 text-sm font-semibold">
                    {cameraStatus === 'starting' ? 'Initializing classroom camera...' : 'Camera Standby'}
                  </p>
                  <p className="mt-1 max-w-md text-xs text-slate-300 leading-relaxed">
                    {cameraError ||
                      'Allow browser camera access, connect an HTTP camera snapshot URL below, or upload a classroom picture to begin live attendance scanning.'}
                  </p>
                  <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => void startCamera()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#1E3A8A] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#172E6E]"
                    >
                      <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Start Camera</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => imageInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
                    >
                      <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Upload Classroom Pic</span>
                    </button>
                    {settings.demoMode && (
                      <button
                        type="button"
                        onClick={runSimulateScan}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
                      >
                        <Play className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Simulate Scan</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Bounding box overlay canvas */}
              <canvas
                ref={overlayCanvasRef}
                data-testid="face-overlay-canvas"
                className="pointer-events-none absolute inset-0 h-full w-full object-contain"
              />

              {isScanning && (
                <div className="pointer-events-none absolute right-3 top-3 inline-flex items-center gap-2 rounded-lg bg-slate-900/85 px-3 py-1.5 text-xs font-medium text-white">
                  <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                  <span>Detecting classroom faces...</span>
                </div>
              )}
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
              <div className="flex items-center gap-1.5">
                <ShieldCheck className="h-4 w-4 text-[#1E3A8A]" aria-hidden="true" />
                <span>Face data is used only for attendance.</span>
              </div>
              <span>Duplicate detections on the same day are automatically ignored.</span>
            </div>
          </div>

          {/* Unified Trishul Edge Agent Panel */}
          <EdgeAgentPanel
            authToken={authToken}
            students={students}
            cameras={edgeCameras}
            activeEdgeCameraId={activeEdgeCameraId}
            onSelectEdgeCamera={(camId) => {
              setDismissedEdgeCamera(false);
              setUploadedImage(null);
              setLiveStreamUrl(null);
              setActiveEdgeCameraId(camId);
            }}
            onCamerasChanged={() => {
              void refreshEdgeState();
            }}
          />

          {/* Manual HTTP IP Camera Snapshot URL */}
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <label htmlFor="rtsp-url-input" className="mb-1.5 block text-xs font-semibold text-slate-700">
              Direct HTTP IP Camera Snapshot URL (Optional Browser Relay)
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="relative flex-1">
                <Video
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  id="rtsp-url-input"
                  type="text"
                  value={rtspUrl}
                  onChange={(e) => setRtspUrl(e.target.value)}
                  placeholder="http://192.168.1.45:8080/shot.jpg or rtsp://..."
                  className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 font-mono text-xs text-slate-800 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
                />
              </div>
              <button
                type="button"
                onClick={handleConnectCameraStream}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                Connect Camera
              </button>
            </div>
            <p className="mt-2 flex items-start gap-1.5 text-xs text-slate-500">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
              <span>
                {streamStatusMsg ||
                  'For CCTV RTSP cameras, use the Unified Trishul Edge Agent above. Use this field only for direct CORS-enabled HTTP /shot.jpg URLs.'}
              </span>
            </p>
          </div>
        </div>

        {/* Right Side: Live Detections & Quick Roster Status */}
        <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col">
          <div className="mb-3 flex items-center justify-between border-b border-slate-200 pb-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Recent Face Detections</h2>
              <p className="text-xs text-slate-500">
                Strict biometric matches above {settings.confidenceThreshold}%
              </p>
            </div>
            <span className="text-xs font-semibold text-slate-600 tabular-nums">
              {lastDetections.filter((d) => d.matched).length} matched · {lastDetections.length} boxes
            </span>
          </div>

          {lastDetections.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center py-10 text-center">
              <ScanFace className="h-9 w-9 text-slate-300" aria-hidden="true" />
              <p className="mt-3 text-sm font-semibold text-slate-800">No faces scanned yet</p>
              <p className="mt-1 max-w-xs text-xs text-slate-500">
                Start your live camera, connect an HTTP camera URL, or upload a classroom picture to detect faces and mark attendance.
              </p>
            </div>
          ) : (
            <ul className="max-h-[460px] space-y-2.5 overflow-y-auto pr-1">
              {lastDetections.map((det, idx) => {
                const student = det.studentId
                  ? students.find((s) => s.id === det.studentId)
                  : undefined;
                return (
                  <li
                    key={`${det.studentId ?? 'unknown'}-${idx}`}
                    className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <StudentAvatar
                        src={student?.photoUrl ?? ''}
                        name={det.studentName}
                        size="sm"
                      />
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-slate-900">
                          {det.studentName}
                        </p>
                        <p className="font-mono text-[11px] text-slate-500 tabular-nums">
                          {det.studentId ?? 'Unenrolled'}
                        </p>
                      </div>
                    </div>

                    <span
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-semibold tabular-nums whitespace-nowrap ${
                        det.matched
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                          : 'border-amber-200 bg-amber-50 text-amber-800'
                      }`}
                    >
                      {det.matched && <CheckCircle2 className="h-3 w-3" aria-hidden="true" />}
                      <span>{det.confidence.toFixed(1)}%</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
};
