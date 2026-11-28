# FL Production and Audio Engineering for Dummy (Me)

A personal, interactive music-production handbook written for one FL Studio producer (and possibly open-sourced as-is later). Its job is to teach things the owner doesn't already know and to explain why, not just list settings.

Raw audio in `data/` is never committed; it is gitignored.

## Running the site

```sh
npm install
npm run dev        # http://localhost:4321
```

**On the machine that runs the server**, open `http://localhost:4321`. Audio works there because browsers treat `localhost` as a secure page.

**From another computer on the network** (for example the Windows PC that runs FL Studio), do not use `http://<LAN-IP>:4321`. Browsers only expose Web Audio worklets (`AudioContext.audioWorklet`) on secure pages (`https://` or `localhost`), so over plain `http://` on a LAN address every audio demo fails with `Cannot read properties of undefined (reading 'addModule')`. The demos now show a message explaining this instead. Use the HTTPS dev server:

```sh
npm run dev:lan    # same as dev, with a self-signed certificate, listening on the network
```

Then open the `https://` address it prints under "Network", for example `https://10.0.110.180:4321`. The browser shows a certificate warning because the certificate is self-signed: click **Advanced**, then **Proceed to 10.0.110.180 (unsafe)** (Chrome and Edge) or **Accept the Risk and Continue** (Firefox). It is your own machine, so this is safe. The warning appears once per browser and address.

`npm run preview:lan` does the same for the built site (run `npm run build` first). Plain `npm run dev` and `npm run build` never use HTTPS.

The loop audio is not in the repository. Generate it from your raw stems once with `node scripts/prep-stems.mjs <raw-audio-dir>`.
