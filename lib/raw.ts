/*
 * RAW -> image extraction and conversion, entirely client-side.
 *
 * Nearly every camera RAW format embeds a camera-rendered JPEG preview
 * (CR2: full size in IFD0, CR3: full size in the first track, NEF/DNG/PEF:
 * usually full size in a SubIFD, RAF: full size after the header, ...).
 * We locate every embedded JPEG, pick the largest one the browser can
 * decode, apply the RAW file's orientation and re-encode it.
 */

export const RAW_EXT = [
  'cr2', 'cr3', 'crw', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'dng', 'raf',
  'orf', 'rw2', 'rwl', 'pef', 'srw', 'x3f', 'raw', '3fr', 'erf', 'kdc',
  'dcr', 'mrw', 'mos', 'iiq', 'mef'
];

export const ACCEPT = RAW_EXT.map((e) => '.' + e).join(',') + ',image/*';

export interface Candidate { blob: Blob; w: number; h: number }

export interface Source {
  raw: boolean;
  candidates: Candidate[];
  orientation: number; // EXIF 1-8, 0 = unknown (use the JPEG's own EXIF)
  make: string;
  model: string;
}

export interface EncodeOptions {
  mime: string;
  quality: number; // 0-1
  maxEdge: number; // px, 0 = original
}

export interface Decoded {
  image: CanvasImageSource;
  width: number;
  height: number;
  close?: () => void;
}

export interface RenderResult {
  blob: Blob;
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
}

function ext(name: string): string {
  const i = name.lastIndexOf('.');
  return i < 0 ? '' : name.slice(i + 1).toLowerCase();
}

export function isRaw(file: File): boolean {
  return RAW_EXT.includes(ext(file.name));
}

export function isSupported(file: File): boolean {
  return isRaw(file) || file.type.startsWith('image/');
}

/* ------------------------------------------------------------------ TIFF */

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4 };

interface TiffMeta {
  orientation: number;
  make: string;
  model: string;
  hints: { start: number; size: number }[];
}

interface Tag { type: number; count: number; off: number }

// Walks a TIFF structure starting at `base`, collecting orientation,
// make/model and offsets of embedded JPEGs.
function parseTiff(dv: DataView, base: number): TiffMeta {
  const out: TiffMeta = { orientation: 0, make: '', model: '', hints: [] };
  const len = dv.byteLength;
  if (base < 0 || base + 8 > len) return out;
  const bo = dv.getUint16(base);
  let le: boolean;
  if (bo === 0x4949) le = true;
  else if (bo === 0x4d4d) le = false;
  else return out;

  const u16 = (o: number) => dv.getUint16(o, le);
  const u32 = (o: number) => dv.getUint32(o, le);
  const visited = new Set<number>();

  const walk = (ifdOff: number, depth: number, isIfd0: boolean) => {
    let guard = 0;
    while (ifdOff && depth < 6 && guard++ < 16) {
      const abs = base + ifdOff;
      if (visited.has(abs) || abs + 2 > len) return;
      visited.add(abs);
      const n = u16(abs);
      if (n === 0 || n > 1000 || abs + 2 + n * 12 + 4 > len) return;

      const tags: Record<number, Tag> = {};
      for (let i = 0; i < n; i++) {
        const e = abs + 2 + i * 12;
        const tag = u16(e), type = u16(e + 2), count = u32(e + 4);
        const size = (TYPE_SIZE[type] || 1) * count;
        tags[tag] = { type, count, off: size <= 4 ? e + 8 : base + u32(e + 8) };
      }

      const nums = (t: number): number[] => {
        const x = tags[t];
        const r: number[] = [];
        if (!x) return r;
        const w = x.type === 3 ? 2 : 4;
        const c = Math.min(x.count, 4096);
        for (let k = 0; k < c; k++) {
          const o = x.off + k * w;
          if (o + w > len) break;
          r.push(w === 2 ? u16(o) : u32(o));
        }
        return r;
      };

      const str = (t: number): string => {
        const x = tags[t];
        let s = '';
        if (!x || x.type !== 2) return s;
        for (let k = 0; k < Math.min(x.count, 128) && x.off + k < len; k++) {
          const ch = dv.getUint8(x.off + k);
          if (!ch) break;
          s += String.fromCharCode(ch);
        }
        return s.trim();
      };

      if (isIfd0 && tags[0x0112]) out.orientation = nums(0x0112)[0] || 0;
      if (!out.make && tags[0x010f]) out.make = str(0x010f);
      if (!out.model && tags[0x0110]) out.model = str(0x0110);

      // JPEGInterchangeFormat / JPEGInterchangeFormatLength
      if (tags[0x0201] && tags[0x0202]) out.hints.push({ start: base + nums(0x0201)[0], size: nums(0x0202)[0] });
      // Single-strip images (e.g. the full-size JPEG in CR2 IFD0)
      if (tags[0x0111] && tags[0x0117]) {
        const so = nums(0x0111), sc = nums(0x0117);
        if (so.length === 1) out.hints.push({ start: base + so[0], size: sc[0] });
      }
      // SubIFDs and EXIF IFD
      if (tags[0x014a]) for (const s of nums(0x014a)) walk(s, depth + 1, false);
      if (tags[0x8769]) walk(nums(0x8769)[0], depth + 1, false);

      ifdOff = u32(abs + 2 + n * 12);
      isIfd0 = false;
    }
  };

  walk(u32(base + 4), 0, true);
  return out;
}

/* ------------------------------------------------------------------ JPEG */

interface JpegInfo { start: number; end: number; w: number; h: number; sof: number }

// Parses a JPEG starting at `start`; returns its exact extent and frame size.
function parseJpeg(u8: Uint8Array, start: number, hintSize?: number): JpegInfo | null {
  const len = u8.length;
  if (start < 0 || start + 4 > len || u8[start] !== 0xff || u8[start + 1] !== 0xd8) return null;
  let p = start + 2, w = 0, h = 0, sof = 0;

  while (p + 4 <= len) {
    if (u8[p] !== 0xff) break;
    const m = u8[p + 1];
    if (m === 0xff) { p++; continue; }
    if (m === 0xd9) return { start, end: p + 2, w, h, sof };
    if ((m >= 0xd0 && m <= 0xd7) || m === 0x01) { p += 2; continue; }

    const segLen = (u8[p + 2] << 8) | u8[p + 3];
    if (segLen < 2) break;
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc && p + 9 <= len) {
      sof = m;
      h = (u8[p + 5] << 8) | u8[p + 6];
      w = (u8[p + 7] << 8) | u8[p + 8];
    }
    p += 2 + segLen;

    if (m === 0xda) {
      // Entropy-coded data runs until the next real marker.
      while (p + 1 < len) {
        if (u8[p] === 0xff) {
          const nx = u8[p + 1];
          if (nx === 0xff) { p += 1; continue; }
          if (nx === 0x00 || (nx >= 0xd0 && nx <= 0xd7)) { p += 2; continue; }
          break;
        }
        p++;
      }
    }
  }

  // No EOI marker: trust the size the container gave us, if any.
  if (hintSize && w && h) return { start, end: Math.min(len, start + hintSize), w, h, sof };
  return null;
}

// Finds every JPEG stream in the buffer.
function scanJpegs(u8: Uint8Array): JpegInfo[] {
  const found: JpegInfo[] = [];
  let i = 0;
  const last = u8.length - 4;
  while (i < last) {
    if (u8[i] === 0xff && u8[i + 1] === 0xd8 && u8[i + 2] === 0xff && u8[i + 3] >= 0xc0) {
      const j = parseJpeg(u8, i);
      if (j && j.w && j.h) {
        found.push(j);
        i = j.end;
        continue;
      }
    }
    i++;
  }
  return found;
}

// Lossless / arithmetic JPEG (the actual sensor data in CR2 etc.) can't be decoded by browsers.
const UNDECODABLE_SOF = new Set([0xc3, 0xc7, 0xcb, 0xcf, 0xc9, 0xca]);

function indexOfAscii(u8: Uint8Array, text: string, from: number, to: number): number {
  to = Math.min(to, u8.length - text.length);
  outer: for (let i = from; i < to; i++) {
    for (let k = 0; k < text.length; k++) if (u8[i + k] !== text.charCodeAt(k)) continue outer;
    return i;
  }
  return -1;
}

/* --------------------------------------------------------------- extract */

// Returns a Source: the best embedded JPEG candidates plus metadata.
export async function extract(file: File): Promise<Source> {
  if (!isRaw(file)) {
    return { raw: false, candidates: [{ blob: file, w: 0, h: 0 }], orientation: 0, make: '', model: '' };
  }

  const buf = await file.arrayBuffer();
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);
  let meta: TiffMeta = { orientation: 0, make: '', model: '', hints: [] };

  if ((u8[0] === 0x49 && u8[1] === 0x49) || (u8[0] === 0x4d && u8[1] === 0x4d)) {
    meta = parseTiff(dv, 0); // CR2, NEF, ARW, DNG, PEF, ORF, RW2, SRW, ...
  } else if (indexOfAscii(u8, 'ftypcrx', 0, 16) !== -1) {
    // CR3: metadata lives in a TIFF inside the CMT1 box.
    const cmt = indexOfAscii(u8, 'CMT1', 0, 1 << 20);
    if (cmt !== -1) meta = parseTiff(dv, cmt + 4);
  }

  const byStart = new Map<number, JpegInfo>();
  for (const j of scanJpegs(u8)) byStart.set(j.start, j);
  for (const hnt of meta.hints) {
    if (byStart.has(hnt.start)) continue;
    const j = parseJpeg(u8, hnt.start, hnt.size);
    if (j && j.w && j.h) byStart.set(j.start, j);
  }

  const list = [...byStart.values()]
    .filter((j) => !UNDECODABLE_SOF.has(j.sof) && j.w >= 64 && j.h >= 64)
    .sort((a, b) => b.w * b.h - a.w * a.h)
    .slice(0, 3);

  if (!list.length) throw new Error('No embedded image found in this RAW file.');

  return {
    raw: true,
    candidates: list.map((j) => ({ blob: new Blob([u8.subarray(j.start, j.end)], { type: 'image/jpeg' }), w: j.w, h: j.h })),
    orientation: meta.orientation >= 1 && meta.orientation <= 8 ? meta.orientation : 0,
    make: meta.make,
    model: meta.model
  };
}

/* --------------------------------------------------------------- convert */

async function decode(blob: Blob, ignoreExif: boolean): Promise<Decoded> {
  if (typeof createImageBitmap === 'function') {
    try {
      let bmp: ImageBitmap;
      try {
        bmp = await createImageBitmap(blob, { imageOrientation: ignoreExif ? 'none' : 'from-image' });
      } catch {
        bmp = await createImageBitmap(blob);
      }
      return { image: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
    } catch {
      /* fall through to <img> */
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return { image: img, width: img.naturalWidth, height: img.naturalHeight };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function convert(source: Source, opts: EncodeOptions): Promise<RenderResult> {
  const ignoreExif = source.orientation > 0;
  for (const cand of source.candidates) {
    let img: Decoded;
    try {
      img = await decode(cand.blob, ignoreExif);
    } catch {
      continue;
    }
    source.candidates = [cand]; // remember the one that works
    try {
      return await render(img, source.orientation, opts);
    } finally {
      img.close?.();
    }
  }
  throw new Error('The browser could not decode the embedded image.');
}

// EXIF orientation -> canvas transform (for an image of w x h).
function orientTransform(o: number, w: number, h: number): [number, number, number, number, number, number] {
  switch (o) {
    case 2: return [-1, 0, 0, 1, w, 0];
    case 3: return [-1, 0, 0, -1, w, h];
    case 4: return [1, 0, 0, -1, 0, h];
    case 5: return [0, 1, 1, 0, 0, 0];
    case 6: return [0, 1, -1, 0, h, 0];
    case 7: return [0, -1, -1, 0, h, w];
    case 8: return [0, -1, 1, 0, 0, w];
    default: return [1, 0, 0, 1, 0, 0];
  }
}

function toBlob(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Encoding failed (image may be too large for this browser).'))),
      mime,
      quality
    );
  });
}

// Rotates, resizes and encodes a decoded image. orientation: EXIF 1-8 (0 = none).
export async function render(img: Decoded, orientation: number, opts: EncodeOptions): Promise<RenderResult> {
  const o = orientation || 1;
  const swap = o >= 5;
  const ow = swap ? img.height : img.width;
  const oh = swap ? img.width : img.height;
  const scale = opts.maxEdge && Math.max(ow, oh) > opts.maxEdge ? opts.maxEdge / Math.max(ow, oh) : 1;
  const cw = Math.max(1, Math.round(ow * scale));
  const ch = Math.max(1, Math.round(oh * scale));

  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is not available.');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if (opts.mime === 'image/jpeg') {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cw, ch);
  }
  ctx.setTransform(cw / ow, 0, 0, ch / oh, 0, 0);
  ctx.transform(...orientTransform(o, img.width, img.height));
  ctx.drawImage(img.image, 0, 0);

  const blob = await toBlob(canvas, opts.mime, opts.quality);
  canvas.width = canvas.height = 0; // release memory
  return { blob, width: cw, height: ch, sourceWidth: ow, sourceHeight: oh };
}
