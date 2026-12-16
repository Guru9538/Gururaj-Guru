import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CLOUD_POLICY,
  isEdgeCameraLive,
  isValidJpegBytes,
  normalizeConfidencePct,
  validateEdgeRecognitionEvent,
} from './edgeAttendanceValidation';

test('validateEdgeRecognitionEvent accepts valid NEAR event with 70% school rule', () => {
  const result = validateEdgeRecognitionEvent({
    camera_id: 'CAM_CLASS10A',
    student_id: '119244173',
    event_uid: 'CAM_CLASS10A-119244173-abc123',
    confidence: 0.72,
    direction: 'ENTRY',
    recognition_source: 'LOCAL_AI',
    diagnostics: {
      policy_version: 'arcface-v3',
      recognition_tier: 'NEAR',
      face_size_px: 84,
      best_score: 0.44,
      margin: 0.14,
      evidence_window_s: 12,
      samples: [
        { student_id: '119244173', score: 0.44, margin: 0.14, aggregated: false },
        { student_id: '119244173', score: 0.46, margin: 0.16, aggregated: false },
      ],
    },
  });

  assert.equal(result.accepted, true);
  assert.equal(result.attendanceStatus, 'PRESENT');
  assert.equal(result.confidencePct, 72);
});

test('validateEdgeRecognitionEvent accepts valid back-bench FAR_AGGREGATED evidence', () => {
  const result = validateEdgeRecognitionEvent({
    camera_id: 'CAM_CLASS10A',
    student_id: '119407141',
    event_uid: 'CAM_CLASS10A-119407141-far01',
    confidence: 0.74,
    direction: 'ENTRY',
    recognition_source: 'LOCAL_AI',
    diagnostics: {
      policy_version: 'arcface-v3',
      recognition_tier: 'FAR_AGGREGATED',
      aggregated_samples: 6,
      face_size_px: 38,
      best_score: 0.49,
      margin: 0.12,
      evidence_window_s: 45,
      samples: [
        { student_id: '119407141', score: 0.48, margin: 0.11, aggregated: true },
        { student_id: '119407141', score: 0.49, margin: 0.12, aggregated: true },
        { student_id: '119407141', score: 0.51, margin: 0.13, aggregated: true },
      ],
    },
  });

  assert.equal(result.accepted, true);
  assert.equal(result.tier, 'FAR_AGGREGATED');
  assert.equal(result.attendanceStatus, 'PRESENT');
});

test('validateEdgeRecognitionEvent routes FAR_AGGREGATED with fewer than 3 samples or conflicting IDs to PENDING_REVIEW', () => {
  const fewSamples = validateEdgeRecognitionEvent({
    camera_id: 'CAM_CLASS10A',
    student_id: '119407141',
    event_uid: 'uid-few',
    diagnostics: {
      policy_version: 'arcface-v3',
      recognition_tier: 'FAR_AGGREGATED',
      face_size_px: 40,
      evidence_window_s: 20,
      samples: [
        { student_id: '119407141', score: 0.5, margin: 0.15, aggregated: true },
        { student_id: '119407141', score: 0.51, margin: 0.15, aggregated: true },
      ],
    },
  });
  assert.equal(fewSamples.accepted, false);
  assert.equal(fewSamples.attendanceStatus, 'PENDING_REVIEW');

  const conflicting = validateEdgeRecognitionEvent({
    camera_id: 'CAM_CLASS10A',
    student_id: '119407141',
    event_uid: 'uid-conflict',
    diagnostics: {
      policy_version: 'arcface-v3',
      recognition_tier: 'FAR_AGGREGATED',
      face_size_px: 40,
      evidence_window_s: 20,
      samples: [
        { student_id: '119407141', score: 0.5, margin: 0.15, aggregated: true },
        { student_id: '999999999', score: 0.5, margin: 0.15, aggregated: true },
        { student_id: '119407141', score: 0.52, margin: 0.16, aggregated: true },
      ],
    },
  });
  assert.equal(conflicting.accepted, false);
  assert.equal(conflicting.attendanceStatus, 'PENDING_REVIEW');
});

test('validateEdgeRecognitionEvent handles EXIT_LOGGED, disabled policies, and bad requests', () => {
  const exitRes = validateEdgeRecognitionEvent({
    camera_id: 'CAM_GATE',
    student_id: '119244173',
    event_uid: 'uid-exit',
    direction: 'EXIT',
  });
  assert.equal(exitRes.attendanceStatus, 'EXIT_LOGGED');

  const disabledRes = validateEdgeRecognitionEvent(
    { camera_id: 'CAM_GATE', student_id: '119244173', event_uid: 'uid-off' },
    { ...DEFAULT_CLOUD_POLICY, ai_enabled: false }
  );
  assert.equal(disabledRes.attendanceStatus, 'AI_ATTENDANCE_DISABLED');

  const invalidRes = validateEdgeRecognitionEvent({ camera_id: '', student_id: '', event_uid: '' });
  assert.equal(invalidRes.validRequest, false);
  assert.equal(invalidRes.httpStatus, 400);
});

test('isEdgeCameraLive detects recent heartbeat or snapshot accurately', () => {
  const now = Date.UTC(2026, 11, 16, 12, 0, 0);
  assert.equal(
    isEdgeCameraLive(
      {
        enabled: true,
        rtspConnected: true,
        lastHeartbeatAt: new Date(now - 5000).toISOString(),
        lastSnapshotAt: null,
        snapshotSeq: 0,
      },
      now
    ),
    true
  );

  assert.equal(
    isEdgeCameraLive(
      {
        enabled: true,
        rtspConnected: false,
        lastHeartbeatAt: new Date(now - 90_000).toISOString(),
        lastSnapshotAt: new Date(now - 4_000).toISOString(),
        snapshotSeq: 3,
      },
      now
    ),
    true
  );

  assert.equal(
    isEdgeCameraLive(
      {
        enabled: true,
        rtspConnected: true,
        lastHeartbeatAt: new Date(now - 120_000).toISOString(),
        lastSnapshotAt: new Date(now - 120_000).toISOString(),
        snapshotSeq: 1,
      },
      now
    ),
    false
  );
});

test('isValidJpegBytes and normalizeConfidencePct behave safely', () => {
  assert.equal(isValidJpegBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), true);
  assert.equal(isValidJpegBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47])), false);
  assert.equal(normalizeConfidencePct(0.865), 86.5);
  assert.equal(normalizeConfidencePct(undefined, 0.5), 75);
});
