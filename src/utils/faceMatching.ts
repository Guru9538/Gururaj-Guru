import { Student } from '../types';

export interface DescriptorProfile {
  student: Student;
  descriptor: ArrayLike<number>;
}

export interface FaceDescriptorMatch {
  student: Student;
  confidence: number;
  distance: number;
}

/**
 * Calibrated Euclidean distance -> confidence % mapping for 128-D face embeddings.
 * Strict threshold: same-person crisp/webcam descriptors are 0.15–0.40;
 * different students in similar uniforms can sit at 0.42–0.58 and must not false-match.
 */
export function distanceToConfidence(distance: number): number {
  let conf: number;
  if (distance <= 0.42) {
    conf = 99.5 - distance * 22.6;
  } else {
    conf = 90.0 - (distance - 0.42) * 140;
  }
  return Number(Math.max(0, Math.min(99.5, conf)).toFixed(1));
}

export function euclideanDistanceVec(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return Infinity;
  let sum = 0;
  for (let i = 0; i < len; i++) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

/**
 * Performs strict 1-to-1 biometric matching using calibrated 128-D distance thresholds
 * and an ambiguity margin guard so uncertain or missing-photo faces stay Unidentified
 * rather than tagging the wrong student.
 */
export function matchFaceDescriptorsOneToOne(
  faceDescriptors: Array<ArrayLike<number> | null>,
  studentProfiles: DescriptorProfile[],
  thresholdPercent: number
): Map<number, FaceDescriptorMatch> {
  const assignedStudentIds = new Set<string>();
  const assignedFaceMap = new Map<number, FaceDescriptorMatch>();

  if (faceDescriptors.length === 0 || studentProfiles.length === 0) {
    return assignedFaceMap;
  }

  const maxAllowedDistance = 0.44;
  const allCandidates: Array<{
    faceIdx: number;
    student: Student;
    distance: number;
    confidence: number;
  }> = [];

  for (let fi = 0; fi < faceDescriptors.length; fi++) {
    const fDesc = faceDescriptors[fi];
    if (!fDesc) continue;

    // Rank all enrolled student distances for this face to detect ambiguous ties
    const rankedForFace: Array<{
      student: Student;
      distance: number;
      confidence: number;
    }> = [];

    for (const profile of studentProfiles) {
      const dist = euclideanDistanceVec(fDesc, profile.descriptor);
      const conf = distanceToConfidence(dist);
      if (dist <= maxAllowedDistance && conf >= thresholdPercent) {
        rankedForFace.push({
          student: profile.student,
          distance: dist,
          confidence: conf,
        });
      }
    }

    if (rankedForFace.length === 0) continue;
    rankedForFace.sort((a, b) => a.distance - b.distance);

    const best = rankedForFace[0];
    const second = rankedForFace[1];

    // If best match is borderline (> 0.34) and nearly tied with another student (< 0.035 gap),
    // skip auto-tagging to avoid false student identification.
    if (second && best.distance > 0.34 && second.distance - best.distance < 0.035) {
      continue;
    }

    for (const item of rankedForFace) {
      allCandidates.push({
        faceIdx: fi,
        student: item.student,
        distance: item.distance,
        confidence: item.confidence,
      });
    }
  }

  allCandidates.sort((a, b) => a.distance - b.distance);

  for (const cand of allCandidates) {
    if (assignedFaceMap.has(cand.faceIdx)) continue;
    if (assignedStudentIds.has(cand.student.id)) continue;
    assignedFaceMap.set(cand.faceIdx, {
      student: cand.student,
      confidence: cand.confidence,
      distance: cand.distance,
    });
    assignedStudentIds.add(cand.student.id);
  }

  return assignedFaceMap;
}
