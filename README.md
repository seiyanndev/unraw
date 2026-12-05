# Unraw

Converts camera RAW files (CR2, CR3, NEF, ARW, DNG, RAF, ORF, RW2, …) to JPG, PNG or WebP, entirely in the browser. Nothing is uploaded.

## Run it

Double-click `start.bat`, or:

```
npm install
npm run dev      # development, http://localhost:3000, hot reload
npm run build    # production build
npm start        # serve the production build
```

Requires Node.js 20.9 or newer.

## Structure

| Path | What it does |
| --- | --- |
| `app/page.tsx` | Page layout, intro and FAQ |
| `components/Converter.tsx` | Upload, settings, conversion queue, results list (client component) |
| `lib/raw.ts` | Finds the embedded JPEG in RAW files, rotates, resizes and encodes |
| `lib/fullraw.ts` | Full RAW decoding with LibRaw (WebAssembly) |
| `lib/zip.ts` | "Download all" zip writer |
| `public/vendor/libraw/` | libraw-wasm 1.6.0, loaded at runtime only in Full RAW mode |

## Modes

- **Fast** extracts the camera's embedded JPEG preview. Instant; full size on most Canon, Nikon, Fujifilm and Pentax files, smaller on many Sony models.
- **Full RAW decode** demosaics the sensor data with LibRaw. A few seconds per photo, always full resolution, with white balance, exposure and highlight controls.

## License

MIT, see [LICENSE](LICENSE). The bundled LibRaw engine in `public/vendor/libraw/` is under its own licence (LGPL 2.1 / CDDL 1.0), see `public/vendor/libraw/LICENSE.txt`.
