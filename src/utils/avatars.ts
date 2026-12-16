export const GENERATED_STUDENT_PHOTOS: Record<string, string> = {};

const SKIN_TONES = ['#E5B89B', '#D4A07B', '#C28A62', '#EECEB3', '#B47952'];
const HAIR_COLORS = ['#1E1B18', '#2C221E', '#111827', '#3B2F2F'];
const BG_COLORS = ['#E2E8F0', '#E0E7FF', '#DBEAFE', '#F1F5F9', '#E5E7EB'];

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

/**
 * Creates a crisp, deterministic school-uniform SVG portrait data URL
 * so every student has an offline-safe, zero-broken-image portrait.
 */
export function createStudentAvatarDataUrl(studentId: string, name: string, isFemaleHint = false): string {
  const seed = hashString(`${studentId}:${name}`);
  const skin = SKIN_TONES[seed % SKIN_TONES.length];
  const hair = HAIR_COLORS[(seed >> 3) % HAIR_COLORS.length];
  const bg = BG_COLORS[(seed >> 5) % BG_COLORS.length];
  const hasGlasses = seed % 4 === 0;
  const hairStyle = seed % 3;
  const tieColor = '#1E3A8A';

  const hairBack = isFemaleHint
    ? `<path d="M52 68 C50 112 54 134 62 142 L138 142 C146 134 150 112 148 68 Z" fill="${hair}" />`
    : '';

  const hairTop =
    hairStyle === 0
      ? `<path d="M58 76 C58 40 142 40 142 76 C134 58 66 58 58 76 Z" fill="${hair}" />`
      : hairStyle === 1
      ? `<path d="M56 80 C56 36 144 36 144 80 C130 62 104 54 56 80 Z" fill="${hair}" />`
      : `<path d="M58 78 C60 38 140 38 142 78 C126 60 80 62 58 78 Z" fill="${hair}" />`;

  const glassesSvg = hasGlasses
    ? `<g stroke="#334155" stroke-width="2.4" fill="none">
         <rect x="70" y="81" width="23" height="16" rx="4" />
         <rect x="107" y="81" width="23" height="16" rx="4" />
         <line x1="93" y1="88" x2="107" y2="88" />
       </g>`
    : '';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="200" height="200"><rect width="200" height="200" fill="${bg}"/>${hairBack}<path d="M36 200 C40 156 66 144 100 144 C134 144 160 156 164 200 Z" fill="#FFF"/><path d="M84 144 L100 176 L116 144" fill="#F8FAFC" stroke="#CBD5E1" stroke-width="2"/><polygon points="95,152 105,152 108,200 92,200" fill="${tieColor}"/><polygon points="92,146 108,146 104,156 96,156" fill="#172554"/><rect x="88" y="120" width="24" height="30" rx="10" fill="${skin}"/><ellipse cx="60" cy="94" rx="7" ry="11" fill="${skin}"/><ellipse cx="140" cy="94" rx="7" ry="11" fill="${skin}"/><ellipse cx="100" cy="92" rx="38" ry="44" fill="${skin}"/>${hairTop}<circle cx="82" cy="89" r="3.6" fill="#1E293B"/><circle cx="118" cy="89" r="3.6" fill="#1E293B"/><path d="M74 79 Q82 75 90 78" stroke="#1E1B18" stroke-width="2.6" fill="none" stroke-linecap="round"/><path d="M110 78 Q118 75 126 79" stroke="#1E1B18" stroke-width="2.6" fill="none" stroke-linecap="round"/><path d="M97 96 Q100 104 104 102" stroke="#9A6B4C" stroke-width="2.2" fill="none" stroke-linecap="round"/><path d="M88 113 Q100 122 112 113" stroke="#7C3F2C" stroke-width="2.6" fill="none" stroke-linecap="round"/>${glassesSvg}</svg>`;

  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Resizes an uploaded student face image to a crisp <=240px JPEG data URL
 * so 68-point facial landmarks remain accurate while staying compact in storage.
 */
export async function compressStudentPhotoBlob(blob: Blob, maxSize = 240): Promise<string> {
  if (typeof document === 'undefined') {
    return readBlobAsDataUrl(blob);
  }

  let objectUrl = '';
  try {
    objectUrl = URL.createObjectURL(blob);
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Invalid image'));
      el.src = objectUrl;
    });

    const natW = img.naturalWidth || maxSize;
    const natH = img.naturalHeight || maxSize;
    const scale = Math.min(1, maxSize / Math.max(natW, natH));
    const width = Math.max(64, Math.round(natW * scale));
    const height = Math.max(64, Math.round(natH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return readBlobAsDataUrl(blob);
    }

    ctx.drawImage(img, 0, 0, width, height);
    return canvas.toDataURL('image/jpeg', 0.86);
  } catch {
    return readBlobAsDataUrl(blob);
  } finally {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
  }
}
