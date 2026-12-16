import * as faceapi from '@vladmandic/face-api';
import { DetectedFaceBox, Student } from '../types';
import { matchFaceDescriptorsOneToOne } from './faceMatching';

interface RawFaceDetection {
  x: number;
  y: number;
  width: number;
  height: number;
  score: number;
  descriptor?: Float32Array;
}

const MODEL_URI = '/models';
let modelsLoadPromise: Promise<void> | null = null;
let modelsLoaded = false;

const studentDescriptorCache = new Map<string, Float32Array | null>();
const studentDescriptorInFlight = new Map<string, Promise<Float32Array | null>>();

export function isRealFacePhoto(photoUrl: string | undefined): boolean {
  return Boolean(photoUrl && !photoUrl.startsWith('data:image/svg+xml'));
}

export async function preloadFaceModels(): Promise<void> {
  if (modelsLoaded) return;
  if (!modelsLoadPromise) {
    modelsLoadPromise = (async () => {
      await Promise.all([
        faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_URI),
        faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URI),
        faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URI),
        faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URI),
      ]);
      modelsLoaded = true;
    })().catch((err) => {
      modelsLoadPromise = null;
      throw err;
    });
  }
  return modelsLoadPromise;
}

export async function preloadStudentDescriptors(students: Student[]): Promise<void> {
  try {
    await preloadFaceModels();
    const photoStudents = students.filter(
      (s) => s.biometricEnrolled && isRealFacePhoto(s.photoUrl)
    );
    for (const student of photoStudents) {
      await getStudentFaceDescriptor(student);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  } catch {
    // Best-effort background warmup
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

function boxIou(a: RawFaceDetection, b: RawFaceDetection): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  if (inter <= 0) return 0;
  const areaA = a.width * a.height;
  const areaB = b.width * b.height;
  return inter / Math.max(1, areaA + areaB - inter);
}

function boxContainment(inner: RawFaceDetection, outer: RawFaceDetection): number {
  const x1 = Math.max(inner.x, outer.x);
  const y1 = Math.max(inner.y, outer.y);
  const x2 = Math.min(inner.x + inner.width, outer.x + outer.width);
  const y2 = Math.min(inner.y + inner.height, outer.y + outer.height);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / Math.max(1, inner.width * inner.height);
}

function isSameHead(a: RawFaceDetection, b: RawFaceDetection): boolean {
  if (boxIou(a, b) > 0.28) return true;
  if (boxContainment(a, b) > 0.62 || boxContainment(b, a) > 0.62) return true;

  const cxA = a.x + a.width * 0.5;
  const cyA = a.y + a.height * 0.5;
  const cxB = b.x + b.width * 0.5;
  const cyB = b.y + b.height * 0.5;
  const dist = Math.hypot(cxA - cxB, cyA - cyB);
  const minWidth = Math.min(a.width, b.width);
  return dist < minWidth * 0.55;
}

function filterAndSuppressBoxes(
  raw: RawFaceDetection[],
  imgW: number,
  imgH: number
): RawFaceDetection[] {
  const sane = raw.filter((b) => {
    if (b.score < 0.4) return false;
    if (b.width < 16 || b.height < 16) return false;
    const aspect = b.width / Math.max(1, b.height);
    if (aspect < 0.52 || aspect > 1.55) return false;
    // Reject impossible oversized false detections in multi-person classroom scenes
    if (b.width * b.height > imgW * imgH * 0.38 && raw.length > 1) return false;
    return true;
  });

  // Prefer detections with landmark-aligned descriptors and higher detector confidence
  const sorted = [...sane].sort((a, b) => {
    if (Boolean(a.descriptor) !== Boolean(b.descriptor)) {
      return a.descriptor ? -1 : 1;
    }
    return b.score - a.score;
  });

  const kept: RawFaceDetection[] = [];
  for (const candidate of sorted) {
    const duplicate = kept.some((existing) => isSameHead(candidate, existing));
    if (!duplicate) {
      kept.push(candidate);
    }
  }

  return kept.slice(0, 32);
}

/**
 * Extracts a landmark-aligned 128-D face descriptor from a student's real ID photo.
 * Deduplicates in-flight extractions so preload and live scan share work.
 */
async function getStudentFaceDescriptor(student: Student): Promise<Float32Array | null> {
  const key = `${student.id}:${student.photoUrl}`;
  if (studentDescriptorCache.has(key)) {
    return studentDescriptorCache.get(key)!;
  }

  if (!isRealFacePhoto(student.photoUrl)) {
    studentDescriptorCache.set(key, null);
    return null;
  }

  const pending = studentDescriptorInFlight.get(key);
  if (pending) return pending;

  const task = (async (): Promise<Float32Array | null> => {
    try {
      await preloadFaceModels();
      const img = await loadImage(student.photoUrl);
      const w = img.naturalWidth || 240;
      const h = img.naturalHeight || 240;

      const tryExtract = async (
        scaleCap: number,
        padRatio: number,
        bgHex: string,
        detector: 'ssd' | 'tiny',
        minScore: number
      ): Promise<Float32Array | null> => {
        const s = Math.min(1, scaleCap / Math.max(w, h));
        const dw = Math.max(48, Math.round(w * s));
        const dh = Math.max(48, Math.round(h * s));
        const padX = Math.round(dw * padRatio);
        const padY = Math.round(dh * padRatio);
        const canvas = document.createElement('canvas');
        canvas.width = dw + padX * 2;
        canvas.height = dh + padY * 2;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;

        ctx.fillStyle = bgHex;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, padX, padY, dw, dh);

        const opts =
          detector === 'ssd'
            ? new faceapi.SsdMobilenetv1Options({ minConfidence: minScore })
            : new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: minScore });

        const detections = await faceapi
          .detectAllFaces(canvas, opts)
          .withFaceLandmarks()
          .withFaceDescriptors();

        if (detections.length === 0) return null;

        const best = detections.reduce((acc, cur) => {
          const areaAcc = acc.detection.box.width * acc.detection.box.height;
          const areaCur = cur.detection.box.width * cur.detection.box.height;
          return areaCur > areaAcc ? cur : acc;
        });
        return best?.descriptor ?? null;
      };

      const descriptor =
        (await tryExtract(240, 0.2, '#FFFFFF', 'ssd', 0.35)) ??
        (await tryExtract(240, 0, '#FFFFFF', 'ssd', 0.35)) ??
        (await tryExtract(140, 0.45, '#E2E8F0', 'ssd', 0.35));

      studentDescriptorCache.set(key, descriptor);
      return descriptor;
    } catch {
      studentDescriptorCache.set(key, null);
      return null;
    } finally {
      studentDescriptorInFlight.delete(key);
    }
  })();

  studentDescriptorInFlight.set(key, task);
  return task;
}

async function computeAlignedCropDescriptor(
  sourceCanvas: HTMLCanvasElement,
  box: RawFaceDetection
): Promise<Float32Array | null> {
  if (box.descriptor) return box.descriptor;

  const padX = box.width * 0.4;
  const padY = box.height * 0.4;
  const sx = Math.max(0, box.x - padX);
  const sy = Math.max(0, box.y - padY);
  const ex = Math.min(sourceCanvas.width, box.x + box.width + padX);
  const ey = Math.min(sourceCanvas.height, box.y + box.height + padY);
  const sw = Math.max(24, ex - sx);
  const sh = Math.max(24, ey - sy);

  // Cap upscaling to avoid blurring distant faces beyond recognition
  const scale = Math.min(2.2, 180 / Math.max(sw, sh));
  const cw = Math.max(48, Math.round(sw * scale));
  const ch = Math.max(48, Math.round(sh * scale));

  const crop = document.createElement('canvas');
  crop.width = cw;
  crop.height = ch;
  const ctx = crop.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, cw, ch);

  const targetCx = (box.x + box.width * 0.5 - sx) * scale;
  const targetCy = (box.y + box.height * 0.5 - sy) * scale;

  const pickClosest = <T extends { detection: { box: { x: number; y: number; width: number; height: number } }; descriptor: Float32Array }>(
    dets: T[]
  ): Float32Array | null => {
    if (dets.length === 0) return null;
    const closest = dets.reduce((acc, cur) => {
      const dAcc = Math.hypot(
        acc.detection.box.x + acc.detection.box.width * 0.5 - targetCx,
        acc.detection.box.y + acc.detection.box.height * 0.5 - targetCy
      );
      const dCur = Math.hypot(
        cur.detection.box.x + cur.detection.box.width * 0.5 - targetCx,
        cur.detection.box.y + cur.detection.box.height * 0.5 - targetCy
      );
      return dCur < dAcc ? cur : acc;
    });
    return closest?.descriptor ?? null;
  };

  try {
    const ssdDets = await faceapi
      .detectAllFaces(crop, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.3 }))
      .withFaceLandmarks()
      .withFaceDescriptors();
    return pickClosest(ssdDets);
  } catch {
    // Ignore crop errors
  }
  return null;
}

/**
 * Runs fast multi-scale landmark-aligned neural face detection:
 * 1) Full-scene SSD MobileNet v1 (+ 68 landmarks & 128-D descriptors when student photos exist).
 * 2) Overlapping 2x2 tiles (SSD only) to spot distant faces, deduplicating before descriptor extraction.
 */
async function detectAllFacesMultiScale(
  sourceCanvas: HTMLCanvasElement,
  useTiling: boolean,
  needDescriptors: boolean
): Promise<RawFaceDetection[]> {
  await preloadFaceModels();

  const imgW = sourceCanvas.width;
  const imgH = sourceCanvas.height;
  const allDetections: RawFaceDetection[] = [];

  if (needDescriptors) {
    const fullWithDescriptors = await faceapi
      .detectAllFaces(
        sourceCanvas,
        new faceapi.SsdMobilenetv1Options({ minConfidence: 0.4, maxResults: 50 })
      )
      .withFaceLandmarks()
      .withFaceDescriptors();

    for (const d of fullWithDescriptors) {
      allDetections.push({
        x: d.detection.box.x,
        y: d.detection.box.y,
        width: d.detection.box.width,
        height: d.detection.box.height,
        score: d.detection.score,
        descriptor: d.descriptor,
      });
    }
  } else {
    const fullDetections = await faceapi.detectAllFaces(
      sourceCanvas,
      new faceapi.SsdMobilenetv1Options({ minConfidence: 0.4, maxResults: 50 })
    );

    for (const d of fullDetections) {
      allDetections.push({
        x: d.box.x,
        y: d.box.y,
        width: d.box.width,
        height: d.box.height,
        score: d.score,
      });
    }
  }

  const isCloseUpPortrait =
    allDetections.length === 1 && allDetections[0].width > imgW * 0.24;

  if (useTiling && !isCloseUpPortrait && imgW >= 420 && imgH >= 260) {
    const tiles: Array<{ sx: number; sy: number; sw: number; sh: number }> = [];
    const cols = 2;
    const rows = 2;
    const overlap = 0.22;
    const tileW = imgW / (cols - (cols - 1) * overlap);
    const tileH = imgH / (rows - (rows - 1) * overlap);
    const stepX = tileW * (1 - overlap);
    const stepY = tileH * (1 - overlap);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const sx = Math.min(imgW - tileW, Math.round(c * stepX));
        const sy = Math.min(imgH - tileH, Math.round(r * stepY));
        const sw = Math.min(imgW - sx, Math.round(tileW));
        const sh = Math.min(imgH - sy, Math.round(tileH));
        tiles.push({ sx, sy, sw, sh });
      }
    }

    const tileCanvas = document.createElement('canvas');
    const tCtx = tileCanvas.getContext('2d');

    if (tCtx) {
      for (const tile of tiles) {
        const scale = 384 / Math.max(1, tile.sw);
        tileCanvas.width = Math.round(tile.sw * scale);
        tileCanvas.height = Math.round(tile.sh * scale);
        tCtx.clearRect(0, 0, tileCanvas.width, tileCanvas.height);
        tCtx.drawImage(
          sourceCanvas,
          tile.sx,
          tile.sy,
          tile.sw,
          tile.sh,
          0,
          0,
          tileCanvas.width,
          tileCanvas.height
        );

        const tileRes = await faceapi.detectAllFaces(
          tileCanvas,
          new faceapi.SsdMobilenetv1Options({ minConfidence: 0.42, maxResults: 30 })
        );

        for (const d of tileRes) {
          allDetections.push({
            x: tile.sx + d.box.x / scale,
            y: tile.sy + d.box.y / scale,
            width: d.box.width / scale,
            height: d.box.height / scale,
            score: d.score,
          });
        }
      }
    }
  }

  return filterAndSuppressBoxes(allDetections, imgW, imgH);
}

const MIN_BIOMETRIC_FACE_WIDTH = 28;
const MIN_BIOMETRIC_FACE_HEIGHT = 34;

async function matchDetectedFacesStrict(
  sourceCanvas: HTMLCanvasElement,
  boxes: RawFaceDetection[],
  enrolledStudents: Student[],
  thresholdPercent: number
): Promise<DetectedFaceBox[]> {
  if (boxes.length === 0) return [];

  // Only compare against students who have REAL uploaded face photos (never SVG placeholders)
  const photoStudents = enrolledStudents.filter(
    (s) => s.biometricEnrolled && isRealFacePhoto(s.photoUrl)
  );

  // Require sufficient face pixel detail (>= 28x34 px) before attempting 128-D ID matching;
  // distant tiny heads stay Unidentified rather than colliding on blurred average vectors.
  const [faceDescriptors, studentDescriptors] =
    photoStudents.length > 0
      ? await Promise.all([
          Promise.all(
            boxes.map((b) =>
              b.width >= MIN_BIOMETRIC_FACE_WIDTH && b.height >= MIN_BIOMETRIC_FACE_HEIGHT
                ? computeAlignedCropDescriptor(sourceCanvas, b)
                : Promise.resolve(null)
            )
          ),
          Promise.all(
            photoStudents.map(async (student) => ({
              student,
              descriptor: await getStudentFaceDescriptor(student),
            }))
          ),
        ])
      : [boxes.map(() => null), []];

  const validProfiles = studentDescriptors
    .filter((p): p is { student: Student; descriptor: Float32Array } => Boolean(p.descriptor))
    .map((p) => ({ student: p.student, descriptor: p.descriptor }));

  const assignedFaceMap = matchFaceDescriptorsOneToOne(
    faceDescriptors,
    validProfiles,
    thresholdPercent
  );

  const results: DetectedFaceBox[] = boxes.map((box, fi) => {
    const hit = assignedFaceMap.get(fi);
    return {
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      studentId: hit ? hit.student.id : null,
      studentName: hit ? hit.student.name : 'Unidentified Face',
      confidence: hit ? hit.confidence : Number((box.score * 100).toFixed(1)),
      matched: Boolean(hit),
    };
  });

  return results.sort((a, b) => (Math.abs(a.y - b.y) > 45 ? a.y - b.y : a.x - b.x));
}

export async function detectAndMatchVideoFrame(
  video: HTMLVideoElement,
  enrolledStudents: Student[],
  thresholdPercent: number
): Promise<DetectedFaceBox[]> {
  if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return [];
  }

  const snapCanvas = document.createElement('canvas');
  snapCanvas.width = video.videoWidth;
  snapCanvas.height = video.videoHeight;
  const ctx = snapCanvas.getContext('2d');
  if (!ctx) return [];
  ctx.drawImage(video, 0, 0, snapCanvas.width, snapCanvas.height);

  const hasRealPhotos = enrolledStudents.some(
    (s) => s.biometricEnrolled && isRealFacePhoto(s.photoUrl)
  );
  const rawBoxes = await detectAllFacesMultiScale(snapCanvas, false, hasRealPhotos);
  return matchDetectedFacesStrict(snapCanvas, rawBoxes, enrolledStudents, thresholdPercent);
}

export async function detectAndMatchImage(
  img: HTMLImageElement,
  canvasWidth: number,
  canvasHeight: number,
  enrolledStudents: Student[],
  thresholdPercent: number
): Promise<{
  boxes: DetectedFaceBox[];
  drawRect: { dx: number; dy: number; dw: number; dh: number };
}> {
  const natW = img.naturalWidth || canvasWidth;
  const natH = img.naturalHeight || canvasHeight;

  const displayScale = Math.min(canvasWidth / natW, canvasHeight / natH);
  const dw = natW * displayScale;
  const dh = natH * displayScale;
  const dx = (canvasWidth - dw) / 2;
  const dy = (canvasHeight - dh) / 2;

  const maxWorkW = 960;
  const workScale = natW > maxWorkW ? maxWorkW / natW : 1;
  const workCanvas = document.createElement('canvas');
  workCanvas.width = Math.max(1, Math.round(natW * workScale));
  workCanvas.height = Math.max(1, Math.round(natH * workScale));
  const wCtx = workCanvas.getContext('2d');
  if (!wCtx) {
    return { boxes: [], drawRect: { dx, dy, dw, dh } };
  }
  wCtx.drawImage(img, 0, 0, workCanvas.width, workCanvas.height);

  const hasRealPhotos = enrolledStudents.some(
    (s) => s.biometricEnrolled && isRealFacePhoto(s.photoUrl)
  );
  const rawBoxes = await detectAllFacesMultiScale(workCanvas, true, hasRealPhotos);
  const matchedWorkBoxes = await matchDetectedFacesStrict(
    workCanvas,
    rawBoxes,
    enrolledStudents,
    thresholdPercent
  );

  const workToDisplay = displayScale / workScale;
  const mappedBoxes: DetectedFaceBox[] = matchedWorkBoxes.map((b) => ({
    ...b,
    x: dx + b.x * workToDisplay,
    y: dy + b.y * workToDisplay,
    width: b.width * workToDisplay,
    height: b.height * workToDisplay,
  }));

  return { boxes: mappedBoxes, drawRect: { dx, dy, dw, dh } };
}

export function drawFaceOverlay(
  canvas: HTMLCanvasElement,
  sourceWidth: number,
  sourceHeight: number,
  boxes: DetectedFaceBox[]
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  canvas.width = sourceWidth;
  canvas.height = sourceHeight;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const denseScene = boxes.length > 4;
  const placedTags: Array<{ x: number; y: number; w: number; h: number }> = [];

  for (const box of boxes) {
    const strokeColor = box.matched ? '#16A34A' : '#D97706';
    const bgFill = box.matched ? 'rgba(21, 128, 61, 0.92)' : 'rgba(180, 83, 9, 0.92)';
    const isSmall = box.width < 68;

    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = isSmall ? 2 : 3;
    ctx.strokeRect(box.x, box.y, box.width, box.height);

    const corner = Math.min(16, Math.max(6, box.width * 0.22));
    ctx.lineWidth = isSmall ? 3 : 4.5;
    ctx.beginPath();
    ctx.moveTo(box.x, box.y + corner);
    ctx.lineTo(box.x, box.y);
    ctx.lineTo(box.x + corner, box.y);

    ctx.moveTo(box.x + box.width - corner, box.y);
    ctx.lineTo(box.x + box.width, box.y);
    ctx.lineTo(box.x + box.width, box.y + corner);

    ctx.moveTo(box.x, box.y + box.height - corner);
    ctx.lineTo(box.x, box.y + box.height);
    ctx.lineTo(box.x + corner, box.y + box.height);

    ctx.moveTo(box.x + box.width - corner, box.y + box.height);
    ctx.lineTo(box.x + box.width, box.y + box.height);
    ctx.lineTo(box.x + box.width, box.y + box.height - corner);
    ctx.stroke();

    const labelText = box.matched
      ? denseScene
        ? `${box.studentName} · ${box.confidence.toFixed(0)}%`
        : `${box.studentName} · ${box.studentId} · ${box.confidence.toFixed(1)}%`
      : `Unidentified · ${box.confidence.toFixed(0)}%`;

    ctx.font = denseScene ? '600 11px "DM Sans", sans-serif' : '600 13px "DM Sans", sans-serif';
    const textWidth = ctx.measureText(labelText).width;
    const tagW = textWidth + (denseScene ? 12 : 16);
    const tagH = denseScene ? 20 : 26;
    const tagX = Math.max(4, Math.min(canvas.width - tagW - 4, box.x));
    let tagY = box.y > tagH + 4 ? box.y - tagH - 3 : box.y + box.height + 3;

    for (let attempt = 0; attempt < 4; attempt++) {
      const collides = placedTags.some(
        (t) =>
          tagX < t.x + t.w + 2 &&
          tagX + tagW + 2 > t.x &&
          tagY < t.y + t.h + 2 &&
          tagY + tagH + 2 > t.y
      );
      if (!collides) break;
      const altBelow = box.y + box.height + 3 + attempt * (tagH + 2);
      const altAbove = box.y - tagH - 3 - attempt * (tagH + 2);
      if (attempt === 0 && box.y + box.height + tagH + 4 < canvas.height) {
        tagY = box.y + box.height + 3;
      } else if (altAbove >= 4) {
        tagY = altAbove;
      } else if (altBelow + tagH <= canvas.height - 4) {
        tagY = altBelow;
      }
    }

    placedTags.push({ x: tagX, y: tagY, w: tagW, h: tagH });

    ctx.fillStyle = bgFill;
    ctx.beginPath();
    ctx.roundRect(tagX, tagY, tagW, tagH, 5);
    ctx.fill();

    ctx.fillStyle = '#FFFFFF';
    ctx.textBaseline = 'middle';
    ctx.fillText(labelText, tagX + (denseScene ? 6 : 8), tagY + tagH / 2);
  }
}
