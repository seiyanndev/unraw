/*
 * Full RAW decoding with LibRaw (WebAssembly, runs in a Web Worker).
 * The engine (~1.4 MB) lives in /public/vendor/libraw and is loaded at
 * runtime, outside the bundler, the first time it's needed.
 */

export interface FullRawOptions {
  wb: 'camera' | 'auto' | 'daylight';
  exposure: number; // EV, -2..+2
  highlight: number; // LibRaw highlight mode: 0 clip, 1 unclip, 2 blend, 5 rebuild
}

interface LibRawImage {
  width: number;
  height: number;
  colors: number;
  bits: number;
  data: Uint8Array | Uint16Array;
}

interface LibRawInstance {
  open(data: Uint8Array, settings: Record<string, unknown>): Promise<unknown>;
  imageData(): Promise<LibRawImage | undefined>;
  dispose(): void;
}

type LibRawCtor = new () => LibRawInstance;

const ENGINE_URL = '/vendor/libraw/index.js';

// Plain dynamic import that the bundler won't try to resolve or bundle.
const runtimeImport = new Function('url', 'return import(url)') as (url: string) => Promise<{ default: LibRawCtor }>;

let modulePromise: Promise<LibRawCtor> | null = null;
let instance: LibRawInstance | null = null;

export function loadEngine(): Promise<LibRawCtor> {
  if (!modulePromise) {
    modulePromise = runtimeImport(new URL(ENGINE_URL, location.href).href)
      .then((m) => m.default)
      .catch((e: Error) => {
        modulePromise = null;
        throw new Error(`Could not load the RAW engine (${e.message}).`);
      });
  }
  return modulePromise;
}

export function isEngineReady(): boolean {
  return instance !== null;
}

function reset() {
  if (instance) {
    try { instance.dispose(); } catch { /* ignore */ }
    instance = null;
  }
}

function librawSettings(o: FullRawOptions): Record<string, unknown> {
  const s: Record<string, unknown> = {
    outputBps: 8,
    outputColor: 1, // sRGB
    userQual: 3, // AHD demosaic
    useCameraWb: o.wb === 'camera',
    useAutoWb: o.wb === 'auto',
    highlight: o.highlight || 0
  };
  if (o.exposure) {
    s.expCorrec = true;
    s.expShift = Math.pow(2, o.exposure);
    s.expPreser = o.exposure > 0 ? 0.8 : 0;
  }
  return s;
}

export function settingsKey(o: FullRawOptions): string {
  return [o.wb, o.exposure || 0, o.highlight || 0].join('|');
}

// Decodes a RAW file into an ImageBitmap (already rotated by LibRaw).
export async function decodeFull(file: File, o: FullRawOptions): Promise<ImageBitmap> {
  try {
    const [LibRaw, buf] = await Promise.all([loadEngine(), file.arrayBuffer()]);
    if (!instance) instance = new LibRaw();
    await instance.open(new Uint8Array(buf), librawSettings(o));
    const img = await instance.imageData();
    if (!img || !img.width || !img.data) throw new Error('LibRaw could not decode this file.');

    const { width: w, height: h, data: src } = img;
    const c = img.colors || 3;
    const sh = src instanceof Uint16Array ? 8 : 0;
    const g = c > 1 ? 1 : 0, b = c > 2 ? 2 : 0;
    const out = new ImageData(w, h);
    const d = out.data;
    for (let i = 0, j = 0, k = 0, n = w * h; i < n; i++, j += c, k += 4) {
      d[k] = src[j] >> sh;
      d[k + 1] = src[j + g] >> sh;
      d[k + 2] = src[j + b] >> sh;
      d[k + 3] = 255;
    }
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d')!.putImageData(out, 0, 0);
    const bmp = await createImageBitmap(canvas);
    canvas.width = canvas.height = 0;
    return bmp;
  } catch (e) {
    reset(); // start from a clean worker next time
    throw e;
  }
}
