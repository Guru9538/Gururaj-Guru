import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { assembleEdgeAgentZip, renderEdgeAgentConfigYaml } from './edgeAgentPackage';
import { Student } from '../types';

test('renderEdgeAgentConfigYaml escapes RTSP credentials and injects pre-filled camera settings', () => {
  const yaml = renderEdgeAgentConfigYaml({
    apiBase: 'https://trishul-attendance.example.com/',
    cameraId: 'CAM_10A',
    deviceKey: 'abc123key',
    rtspUrl: 'rtsp://admin:P@ss"word@192.168.1.245:554/cam/realmonitor?channel=1&subtype=0',
    direction: 'ENTRY',
    liveViewIntervalSeconds: 3,
  });

  assert.match(yaml, /api_base: "https:\/\/trishul-attendance\.example\.com"/);
  assert.match(yaml, /camera_id: "CAM_10A"/);
  assert.match(yaml, /device_key: "abc123key"/);
  assert.match(yaml, /P@ss\\"word@192\.168\.1\.245/);
  assert.match(yaml, /present_confidence: 0\.70/);
  assert.match(yaml, /interval_seconds: 3/);
});

test('assembleEdgeAgentZip packages all template files, config.yaml, and enrolled face photos', async () => {
  const templateFiles = {
    'trishul_edge_agent.py': 'print("agent")',
    'agent_config.py': 'AGENT_VERSION="1.5.3"',
    'start.bat': '@echo off',
    'enroll.bat': '@echo off',
  };

  const students: Student[] = [
    {
      id: '119244173',
      name: 'Ashwini.R',
      className: '10',
      section: 'B',
      classLabel: '10B',
      parentPhone: '7760365039',
      photoUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      biometricEnrolled: true,
      parentalConsent: true,
    },
    {
      id: '999999415',
      name: 'Aadhya.N',
      className: 'PG',
      section: 'A',
      classLabel: 'PGA',
      parentPhone: '7975794104',
      photoUrl: 'data:image/svg+xml;utf8,<svg></svg>',
      biometricEnrolled: false,
      parentalConsent: true,
    },
  ];

  const { blob, bundledPhotoCount, fileCount } = await assembleEdgeAgentZip({
    templateFiles,
    configYaml: 'api_base: "http://localhost:3000"\n',
    students,
  });

  assert.equal(bundledPhotoCount, 1);
  assert.equal(fileCount, 5);

  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  assert.ok(zip.file('trishul-edge-agent/trishul_edge_agent.py'));
  assert.ok(zip.file('trishul-edge-agent/config.yaml'));
  assert.ok(zip.file('trishul-edge-agent/faces/119244173.jpg'));
  assert.equal(zip.file('trishul-edge-agent/faces/999999415.jpg'), null);
});
