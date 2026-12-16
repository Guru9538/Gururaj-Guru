import test from 'node:test';
import assert from 'node:assert/strict';
import {
  distanceToConfidence,
  matchFaceDescriptorsOneToOne,
} from './faceMatching';
import { Student } from '../types';

function makeStudent(id: string, name: string): Student {
  return {
    id,
    name,
    className: '10',
    section: 'B',
    classLabel: '10B',
    parentPhone: '9999999999',
    photoUrl: 'data:image/jpeg;base64,/9j/test',
    biometricEnrolled: true,
    parentalConsent: true,
  };
}

function makeVec(v0: number, v1 = 0, v2 = 0): number[] {
  const arr = new Array(128).fill(0);
  arr[0] = v0;
  arr[1] = v1;
  arr[2] = v2;
  return arr;
}

test('distanceToConfidence rejects distant unrelated faces below 90% default threshold', () => {
  assert.ok(distanceToConfidence(0.28) >= 93);
  assert.ok(distanceToConfidence(0.4) >= 90);
  assert.equal(distanceToConfidence(0.42), 90);
  assert.ok(distanceToConfidence(0.46) < 90);
  assert.ok(distanceToConfidence(0.55) < 80);
});

test('matchFaceDescriptorsOneToOne matches true biometrics 1-to-1 and leaves unmatched faces unidentified', () => {
  const s1 = makeStudent('119216936', 'Vaishnavi. R. Angadi');
  const s2 = makeStudent('119446381', 'Jeevan. R');

  const profiles = [
    { student: s1, descriptor: makeVec(0, 0) },
    { student: s2, descriptor: makeVec(1, 0) },
  ];

  // Face 0 closely matches s2 (dist 0.20), Face 1 has unrelated embedding (dist > 0.6)
  const matches = matchFaceDescriptorsOneToOne(
    [makeVec(0.8, 0), makeVec(0, 0.7)],
    profiles,
    90
  );

  assert.equal(matches.size, 1);
  assert.equal(matches.get(0)?.student.id, '119446381');
  assert.equal(matches.has(1), false);
});

test('matchFaceDescriptorsOneToOne rejects borderline ambiguous ties instead of guessing a wrong student', () => {
  const s1 = makeStudent('119216936', 'Vaishnavi. R. Angadi');
  const s2 = makeStudent('119446381', 'Jeevan. R');

  // Face is borderline dist 0.42 to s1 and 0.43 to s2 (gap 0.01 < 0.025)
  const profiles = [
    { student: s1, descriptor: makeVec(-0.42, 0) },
    { student: s2, descriptor: makeVec(0.43, 0) },
  ];

  const matches = matchFaceDescriptorsOneToOne([makeVec(0, 0)], profiles, 85);
  assert.equal(matches.size, 0);
});
