import Converter from '@/components/Converter';

export default function Home() {
  return (
    <>
      <header className="site-header">
        <div className="wrap">
          <a className="brand" href="/">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="3.5" /></svg>
            Unraw
          </a>
          <span className="privacy">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 11V8a6 6 0 0 1 12 0v3" /><rect x="4" y="11" width="16" height="10" rx="2" /></svg>
            Files never leave your device
          </span>
        </div>
      </header>

      <main className="wrap">
        <section className="intro">
          <h1>Convert RAW photos to <span className="accent">JPG, PNG or WebP</span></h1>
          <p>
            Drop in CR2, CR3, NEF, ARW, DNG, RAF, ORF, RW2 and more. Conversion runs right here in your browser,
            so there&apos;s no upload and no account.
          </p>
        </section>

        <Converter />

        <section className="faq">
          <details>
            <summary>How does it work?</summary>
            <p>
              Every RAW file contains a full-colour JPEG preview that the camera rendered with its own picture style,
              white balance and lens corrections. <b>Fast</b> mode finds the largest preview inside your file, rotates it
              the way the camera recorded, and saves it in the format you choose. Everything happens in your browser.
            </p>
          </details>
          <details>
            <summary>Will I get full resolution?</summary>
            <p>
              On most Canon (CR2, CR3), Nikon (NEF), Fujifilm (RAF), Pentax and Panasonic files, yes: the preview is full
              size. Some cameras, notably many Sony (ARW) models, only store a smaller preview of around 1616×1080. The
              output size is shown next to each file. Switch to <b>Full RAW decode</b> to always get the full sensor
              resolution.
            </p>
          </details>
          <details>
            <summary>Fast or Full RAW decode?</summary>
            <p>
              <b>Fast</b> uses the camera&apos;s own JPEG rendering, so you get the same look as shooting JPEG, in well under
              a second. <b>Full RAW decode</b> processes the sensor data itself with LibRaw, the engine many RAW editors
              use. It&apos;s slower (a few seconds per photo) and downloads a 1.4 MB engine once, but it always gives full
              resolution and lets you set white balance, exposure and highlight recovery.
            </p>
          </details>
          <details>
            <summary>Which format should I pick?</summary>
            <p>
              <b>JPG</b> works everywhere and gives small files. <b>WebP</b> is about 25–35% smaller than JPG at the same
              quality, which makes it good for websites. <b>PNG</b> is lossless, but the files are much larger.
            </p>
          </details>
        </section>
      </main>

      <footer className="site-footer">
        <div className="wrap">Supports CR2 · CR3 · NEF · ARW · DNG · RAF · ORF · RW2 · PEF · SRW and more</div>
      </footer>
    </>
  );
}
