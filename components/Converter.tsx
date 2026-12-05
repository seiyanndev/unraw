'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ACCEPT, convert, extract, isRaw, isSupported, render, type RenderResult, type Source } from '@/lib/raw';
import { decodeFull, isEngineReady, loadEngine, settingsKey, type FullRawOptions } from '@/lib/fullraw';
import { makeZip } from '@/lib/zip';

/* ----------------------------------------------------------------- types */

type Format = 'jpeg' | 'png' | 'webp';
type Mode = 'fast' | 'full';
type ItemState = 'queued' | 'busy' | 'done' | 'error';

interface Settings extends FullRawOptions {
  format: Format;
  quality: number; // 40-100
  maxEdge: number;
  mode: Mode;
}

interface Item {
  id: number;
  file: File;
  state: ItemState;
  status: string;
  meta: string;
  url?: string;
  out?: { blob: Blob; name: string };
  version: number;
  pending: boolean;
  fatal: boolean;
  removed: boolean;
  source?: Source;
  full?: { key: string; bitmap: ImageBitmap };
}

const FORMATS: Record<Format, { mime: string; ext: string; label: string }> = {
  jpeg: { mime: 'image/jpeg', ext: 'jpg', label: 'JPG' },
  png: { mime: 'image/png', ext: 'png', label: 'PNG' },
  webp: { mime: 'image/webp', ext: 'webp', label: 'WebP' }
};
const MIME_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

const MODE_HINTS: Record<Mode, string> = {
  fast: 'Uses the JPEG your camera embeds in the RAW file. Instant, with the same look as an in-camera JPEG.',
  full: 'Processes the sensor data with LibRaw. Always full resolution and adjustable, but takes a few seconds per photo.'
};

const SIZES = [
  { value: 0, label: 'Original' },
  { value: 4000, label: 'Max 4000 px' },
  { value: 3000, label: 'Max 3000 px' },
  { value: 2048, label: 'Max 2048 px' },
  { value: 1600, label: 'Max 1600 px' },
  { value: 1080, label: 'Max 1080 px' }
];

// Decoded full-RAW bitmaps are big (~70 MB for 18 MP): keep only the most recent few.
const FULL_CACHE_MAX = 3;

/* --------------------------------------------------------------- helpers */

function fmtBytes(n: number): string {
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(0) + ' KB';
  return (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB';
}

function baseName(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(0, i) : name;
}

function fmtEv(ev: number): string {
  return (ev > 0 ? '+' : ev < 0 ? '−' : '') + Math.abs(ev) + ' EV';
}

/* ------------------------------------------------------------- component */

export default function Converter() {
  const [format, setFormat] = useState<Format>('jpeg');
  const [quality, setQuality] = useState(92);
  const [maxEdge, setMaxEdge] = useState(0);
  const [mode, setMode] = useState<Mode>('fast');
  const [wb, setWb] = useState<FullRawOptions['wb']>('camera');
  const [exposure, setExposure] = useState(0);
  const [highlight, setHighlight] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const [zipping, setZipping] = useState(false);
  const [, setTick] = useState(0);

  // Items are mutated by the async queue; React re-renders on `rerender()`.
  const items = useRef<Item[]>([]);
  const nextId = useRef(1);
  const running = useRef(false);
  const fullCache = useRef<Item[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  const settings: Settings = { format, quality, maxEdge, mode, wb, exposure, highlight };
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const rerender = useCallback(() => setTick((t) => t + 1), []);

  const setStatus = useCallback((item: Item, state: ItemState, status: string) => {
    item.state = state;
    item.status = status;
    rerender();
  }, [rerender]);

  /* ---------------------------------------------------- full-RAW cache */

  const dropFull = useCallback((item: Item) => {
    if (item.full) {
      item.full.bitmap.close();
      item.full = undefined;
    }
    const i = fullCache.current.indexOf(item);
    if (i !== -1) fullCache.current.splice(i, 1);
  }, []);

  const cacheFull = useCallback((item: Item, key: string, bitmap: ImageBitmap) => {
    dropFull(item);
    item.full = { key, bitmap };
    fullCache.current.push(item);
    while (fullCache.current.length > FULL_CACHE_MAX) dropFull(fullCache.current[0]);
  }, [dropFull]);

  /* ---------------------------------------------------------- process */

  const finish = useCallback((item: Item, version: number, s: Settings, res: RenderResult, src: Source | undefined, note: string) => {
    if (item.removed || item.version !== version) return; // superseded
    const f = FORMATS[s.format];
    const actualExt = MIME_EXT[res.blob.type] || f.ext;

    if (item.url) URL.revokeObjectURL(item.url);
    item.url = URL.createObjectURL(res.blob);
    item.out = { blob: res.blob, name: baseName(item.file.name) + '.' + actualExt };

    const camera = src ? [src.make, src.model].filter(Boolean).join(' ').replace(/^(\w+) \1 /i, '$1 ') : '';
    item.meta = [camera, fmtBytes(item.file.size)].filter(Boolean).join(' · ');

    let msg = `${actualExt.toUpperCase()} · ${res.width}×${res.height} · ${fmtBytes(res.blob.size)}`;
    if (actualExt !== f.ext) msg += ` (this browser can’t encode ${f.label})`;
    else if (note) msg += ' · ' + note;
    setStatus(item, 'done', msg);
  }, [setStatus]);

  const processFast = useCallback(async (item: Item, version: number, s: Settings) => {
    const f = FORMATS[s.format];
    try {
      if (!item.source) {
        setStatus(item, 'busy', 'Reading RAW…');
        item.source = await extract(item.file);
      }
      if (item.removed) return;
      setStatus(item, 'busy', `Converting to ${f.label}…`);
      const res = await convert(item.source, { mime: f.mime, quality: s.quality / 100, maxEdge: s.maxEdge });
      const small = item.source.raw && Math.max(res.sourceWidth, res.sourceHeight) < 2500;
      finish(item, version, s, res, item.source, small ? 'this camera only embeds a small preview, try Full RAW decode' : '');
    } catch (err) {
      if (item.removed) return;
      item.fatal = !item.source && !isRaw(item.file);
      setStatus(item, 'error', (err as Error)?.message || 'Conversion failed');
    }
  }, [finish, setStatus]);

  const processFull = useCallback(async (item: Item, version: number, s: Settings) => {
    const f = FORMATS[s.format];
    const key = settingsKey(s);
    try {
      let bitmap: ImageBitmap;
      if (item.full && item.full.key === key) {
        fullCache.current.splice(fullCache.current.indexOf(item), 1);
        fullCache.current.push(item); // mark as recently used
        bitmap = item.full.bitmap;
      } else {
        setStatus(item, 'busy', isEngineReady() ? 'Decoding RAW…' : 'Loading RAW engine (1.4 MB)…');
        await loadEngine();
        if (item.removed) return;
        setStatus(item, 'busy', 'Decoding RAW sensor data…');
        bitmap = await decodeFull(item.file, s);
        if (item.removed) { bitmap.close(); return; }
        cacheFull(item, key, bitmap);
      }
      setStatus(item, 'busy', `Converting to ${f.label}…`);
      // LibRaw has already applied the camera's rotation.
      const res = await render({ image: bitmap, width: bitmap.width, height: bitmap.height }, 0,
        { mime: f.mime, quality: s.quality / 100, maxEdge: s.maxEdge });
      finish(item, version, s, res, item.source, 'full RAW decode');
    } catch (err) {
      if (item.removed) return;
      setStatus(item, 'error', (err as Error)?.message || 'RAW decoding failed');
    }
  }, [cacheFull, finish, setStatus]);

  const pump = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    try {
      let item: Item | undefined;
      while ((item = items.current.find((i) => i.pending))) {
        item.pending = false;
        const s = settingsRef.current;
        if (s.mode === 'full' && isRaw(item.file)) await processFull(item, item.version, s);
        else await processFast(item, item.version, s);
      }
    } finally {
      running.current = false;
      rerender();
    }
  }, [processFast, processFull, rerender]);

  /* ------------------------------------------------------------ actions */

  const addFiles = useCallback((files: FileList | File[]) => {
    for (const file of Array.from(files)) {
      const ok = isSupported(file);
      items.current.push({
        id: nextId.current++,
        file,
        state: ok ? 'queued' : 'error',
        status: ok ? 'Waiting…' : 'Not a supported RAW or image file',
        meta: fmtBytes(file.size),
        version: 0,
        pending: ok,
        fatal: !ok,
        removed: false
      });
    }
    rerender();
    pump();
  }, [pump, rerender]);

  const removeItem = useCallback((item: Item) => {
    item.removed = true;
    item.pending = false;
    dropFull(item);
    if (item.url) URL.revokeObjectURL(item.url);
    items.current = items.current.filter((i) => i !== item);
    rerender();
  }, [dropFull, rerender]);

  const reconvertAll = useCallback(() => {
    for (const item of items.current) {
      if (item.fatal || item.removed) continue;
      item.version++;
      if (!item.pending) {
        item.pending = true;
        item.state = 'queued';
        item.status = 'Waiting…';
      }
    }
    rerender();
    pump();
  }, [pump, rerender]);

  const downloadZip = useCallback(async () => {
    const done = items.current.filter((i) => i.state === 'done' && i.out);
    if (!done.length) return;
    setZipping(true);
    try {
      const zip = await makeZip(done.map((i) => i.out!));
      const a = document.createElement('a');
      a.href = URL.createObjectURL(zip);
      a.download = 'converted-photos.zip';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    } finally {
      setZipping(false);
    }
  }, []);

  /* ------------------------------------------------------------ effects */

  // Re-convert when output settings change (debounced so sliders don't thrash).
  const convertKey = JSON.stringify(
    mode === 'full' ? [format, quality, maxEdge, mode, wb, exposure, highlight] : [format, quality, maxEdge, mode]
  );
  const lastKey = useRef(convertKey);
  useEffect(() => {
    if (convertKey === lastKey.current) return;
    const t = setTimeout(() => {
      lastKey.current = convertKey;
      reconvertAll();
    }, 350);
    return () => clearTimeout(t);
  }, [convertKey, reconvertAll]);

  // Accept files dropped anywhere on the page.
  useEffect(() => {
    let depth = 0;
    const enter = (e: DragEvent) => { e.preventDefault(); depth++; setDragOver(true); };
    const leave = () => { if (--depth <= 0) { depth = 0; setDragOver(false); } };
    const over = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => {
      e.preventDefault();
      depth = 0;
      setDragOver(false);
      if (e.dataTransfer?.files.length) addFiles(e.dataTransfer.files);
    };
    document.addEventListener('dragenter', enter);
    document.addEventListener('dragleave', leave);
    document.addEventListener('dragover', over);
    document.addEventListener('drop', drop);
    return () => {
      document.removeEventListener('dragenter', enter);
      document.removeEventListener('dragleave', leave);
      document.removeEventListener('dragover', over);
      document.removeEventListener('drop', drop);
    };
  }, [addFiles]);

  // Free object URLs and bitmaps when leaving the page.
  useEffect(() => () => {
    for (const item of items.current) {
      item.removed = true;
      if (item.url) URL.revokeObjectURL(item.url);
      item.full?.bitmap.close();
    }
  }, []);

  /* ------------------------------------------------------------- render */

  const list = items.current;
  const done = list.filter((i) => i.state === 'done');
  const busy = list.some((i) => i.pending || i.state === 'busy');
  const total = done.reduce((s, i) => s + (i.out?.blob.size || 0), 0);
  const summary = `${done.length} of ${list.length} converted` + (done.length ? ` · ${fmtBytes(total)}` : '') + (busy ? ' · working…' : '');

  return (
    <>
      <section className="panel">
        <label
          className={'drop' + (dragOver ? ' over' : '')}
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inputRef.current?.click(); }
          }}
        >
          <input
            ref={inputRef}
            type="file"
            multiple
            hidden
            accept={ACCEPT}
            onChange={(e) => {
              if (e.target.files) addFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4m0 0-4 4m4-4 4 4" /><path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" /></svg>
          <strong>Drop RAW files here</strong>
          <span>or <u>browse your computer</u>, multiple files OK</span>
        </label>

        <div className="mode-bar">
          <fieldset className="control">
            <legend>Mode</legend>
            <Segmented
              name="mode"
              value={mode}
              onChange={setMode}
              options={[{ value: 'fast', label: 'Fast' }, { value: 'full', label: 'Full RAW decode' }]}
            />
          </fieldset>
          <p className="mode-hint">{MODE_HINTS[mode]}</p>
        </div>

        {mode === 'full' && (
          <div className="controls full-opts">
            <div className="control">
              <label htmlFor="wb">White balance</label>
              <select id="wb" value={wb} onChange={(e) => setWb(e.target.value as FullRawOptions['wb'])}>
                <option value="camera">As shot</option>
                <option value="auto">Auto</option>
                <option value="daylight">Daylight</option>
              </select>
            </div>
            <div className="control">
              <label htmlFor="exposure">Exposure <output htmlFor="exposure">{fmtEv(exposure)}</output></label>
              <input id="exposure" type="range" min={-2} max={2} step={0.25} value={exposure}
                onChange={(e) => setExposure(+e.target.value)} />
            </div>
            <div className="control">
              <label htmlFor="highlight">Highlights</label>
              <select id="highlight" value={highlight} onChange={(e) => setHighlight(+e.target.value)}>
                <option value={0}>Clip</option>
                <option value={2}>Blend</option>
                <option value={5}>Rebuild</option>
                <option value={1}>Unclip</option>
              </select>
            </div>
          </div>
        )}

        <div className="controls">
          <fieldset className="control">
            <legend>Format</legend>
            <Segmented
              name="format"
              value={format}
              onChange={setFormat}
              options={[{ value: 'jpeg', label: 'JPG' }, { value: 'png', label: 'PNG' }, { value: 'webp', label: 'WebP' }]}
            />
          </fieldset>

          <div className={'control quality' + (format === 'png' ? ' disabled' : '')}>
            <label htmlFor="quality">Quality <output htmlFor="quality">{quality}</output></label>
            <input id="quality" type="range" min={40} max={100} step={1} value={quality} disabled={format === 'png'}
              onChange={(e) => setQuality(+e.target.value)} />
          </div>

          <div className="control">
            <label htmlFor="size">Size</label>
            <select id="size" value={maxEdge} onChange={(e) => setMaxEdge(+e.target.value)}>
              {SIZES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </div>
        </div>
      </section>

      {list.length > 0 && (
        <section className="results">
          <div className="results-bar">
            <p aria-live="polite">{summary}</p>
            <div className="results-actions">
              <button className="btn ghost" type="button" onClick={() => [...items.current].forEach(removeItem)}>Clear</button>
              <button className="btn primary" type="button" disabled={!done.length || busy || zipping} onClick={downloadZip}>
                {zipping ? 'Zipping…' : 'Download all (.zip)'}
              </button>
            </div>
          </div>
          <ul className="list">
            {list.map((item) => (
              <li key={item.id} className="item" data-state={item.state}>
                <div className="thumb">{item.url && <img src={item.url} alt="" />}</div>
                <div className="info">
                  <div className="name" title={item.file.name}>{item.file.name}</div>
                  <div className="meta">{item.meta}</div>
                  <div className="status">{item.status}</div>
                </div>
                <div className="actions">
                  {item.state === 'done' && item.url && item.out && (
                    <a className="btn small" href={item.url} download={item.out.name}>Download</a>
                  )}
                  <button className="icon-btn" type="button" aria-label={`Remove ${item.file.name}`} onClick={() => removeItem(item)}>
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/* ------------------------------------------------------------ Segmented */

function Segmented<T extends string>(props: {
  name: string;
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
}) {
  return (
    <div className="segmented">
      {props.options.map((o) => (
        <label key={o.value}>
          <input type="radio" name={props.name} value={o.value} checked={props.value === o.value}
            onChange={() => props.onChange(o.value)} />
          <span>{o.label}</span>
        </label>
      ))}
    </div>
  );
}
