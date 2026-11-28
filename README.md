# FL Production and Audio Engineering for Dummy (Me)

A personal, interactive music-production handbook written for one FL Studio producer (open source, see Licence below). Its job is to teach things the owner doesn't already know and to explain why, not just list settings.

Raw audio in `data/` is never committed; it is gitignored. The published site is at https://donkeytf.github.io/fl-manual/.

## Running the site

```sh
npm install
npm run dev        # http://localhost:4321/fl-manual/
```

**On the machine that runs the server**, open `http://localhost:4321/fl-manual/`. Audio works there because browsers treat `localhost` as a secure page.

**From another computer on the network** (for example the Windows PC that runs FL Studio), do not use `http://<LAN-IP>:4321/fl-manual/`. Browsers only expose Web Audio worklets (`AudioContext.audioWorklet`) on secure pages (`https://` or `localhost`), so over plain `http://` on a LAN address every audio demo fails with `Cannot read properties of undefined (reading 'addModule')`. The demos now show a message explaining this instead. Use the HTTPS dev server:

```sh
npm run dev:lan    # same as dev, with a self-signed certificate, listening on the network
```

Then open the `https://` address it prints under "Network", for example `https://192.168.1.20:4321/fl-manual/`. The browser shows a certificate warning because the certificate is self-signed: click **Advanced**, then **Proceed to 192.168.1.20 (unsafe)** (Chrome and Edge) or **Accept the Risk and Continue** (Firefox). It is your own machine, so this is safe. The warning appears once per browser and address.

`npm run preview:lan` does the same for the built site (run `npm run build` first). Plain `npm run dev` and `npm run build` never use HTTPS.

The site is served under the `/fl-manual/` base path in dev, preview and production. Use `withBase()` from `src/dev/base-url.ts` for root-relative URLs in code; root-relative markdown links in lessons (`/concepts/eq/`) are prefixed automatically.

The loop audio (`public/audio/*.flac` and `manifest.json`) is committed. To regenerate it from your raw stems, run `node scripts/prep-stems.mjs <raw-audio-dir>` (needs `ffmpeg` on PATH; `--wav` writes git-ignored WAV files instead).

## Licence

- **Code** (everything except the items below) is under the [MIT licence](LICENSE).
- **Written content** (`src/content/`) and the **audio stems** (`public/audio/`) are under [Creative Commons Attribution 4.0](LICENSE-CONTENT.md) (CC BY 4.0). Reuse is welcome with credit to donkeytf.
- Third-party material (plugin manuals, sample packs) is not included and not covered by either licence.
