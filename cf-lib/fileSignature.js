// Server-side content-type validation via magic bytes ("file signatures") using Uint8Array.

function hasPrefix(bytes, expected, offset = 0) {
  if (!bytes || bytes.length < offset + expected.length) return false;
  for (let i = 0; i < expected.length; i++) {
    if (bytes[offset + i] !== expected[i]) return false;
  }
  return true;
}

function matchesAscii(bytes, str, offset = 0) {
  return hasPrefix(bytes, Array.from(str, c => c.charCodeAt(0)), offset);
}

const CHECKS = {
  'image/jpeg': (b) => hasPrefix(b, [0xFF, 0xD8, 0xFF]),
  'image/png':  (b) => hasPrefix(b, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
  'image/gif':  (b) => matchesAscii(b, 'GIF87a') || matchesAscii(b, 'GIF89a'),
  'image/webp': (b) => matchesAscii(b, 'RIFF') && matchesAscii(b, 'WEBP', 8),

  'audio/webm': (b) => hasPrefix(b, [0x1A, 0x45, 0xDF, 0xA3]),
  'audio/ogg':  (b) => matchesAscii(b, 'OggS'),
  'audio/wav':  (b) => matchesAscii(b, 'RIFF') && matchesAscii(b, 'WAVE', 8),
  'audio/mp4':  (b) => matchesAscii(b, 'ftyp', 4),
  'audio/aac':  (b) => hasPrefix(b, [0xFF, 0xF1]) || hasPrefix(b, [0xFF, 0xF9]) || matchesAscii(b, 'ADIF') || matchesAscii(b, 'ftyp', 4),
  'audio/flac': (b) => matchesAscii(b, 'fLaC'),
  'audio/mpeg': (b) =>
    matchesAscii(b, 'ID3') ||
    hasPrefix(b, [0xFF, 0xFB]) || hasPrefix(b, [0xFF, 0xF3]) ||
    hasPrefix(b, [0xFF, 0xF2]) || hasPrefix(b, [0xFF, 0xFA]),

  'video/webm':      (b) => hasPrefix(b, [0x1A, 0x45, 0xDF, 0xA3]),
  'video/ogg':       (b) => matchesAscii(b, 'OggS'),
  'video/mp4':       (b) => ['ftyp', 'moov', 'free', 'mdat', 'wide', 'skip'].some(box => matchesAscii(b, box, 4)),
  'video/quicktime': (b) => ['ftyp', 'moov', 'free', 'mdat', 'wide', 'skip'].some(box => matchesAscii(b, box, 4)),
};

const MIME_ALIASES = {
  'audio/mp3':    'audio/mpeg',
  'audio/x-mpeg': 'audio/mpeg',
  'audio/x-wav':  'audio/wav',
  'audio/wave':   'audio/wav',
  'audio/x-m4a':  'audio/mp4',
  'audio/m4a':    'audio/mp4',
  'audio/x-aac':  'audio/aac',
  'audio/x-flac': 'audio/flac',
  'audio/opus':   'audio/ogg',
  'image/jpg':    'image/jpeg',
};

export function normalizeMediaContentType(contentType) {
  const base = String(contentType || '').split(';')[0].trim().toLowerCase();
  return MIME_ALIASES[base] || base;
}

export function verifyFileSignature(bytes, contentType) {
  const normalized = normalizeMediaContentType(contentType);
  const check = CHECKS[normalized];
  if (!check) return true;
  try {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    return check(view);
  } catch {
    return false;
  }
}
