# Linux Savanna Browser

A minimal, privacy-first web browser for Ubuntu GNOME, part of the JGu Linux Apps series.

- **Safari-like interface**: one compact toolbar, tabs on top, bookmarks bar, Aurora light/dark theme with its own title bar.
- **Chromium engine** (Electron, castLabs build) with **Widevine DRM**, so Netflix, Spotify, Apple Music and other streaming sites play (Widevine L3, as in Chrome on Linux).
- **Shield**: ad and tracker blocking (Ghostery engine, EasyList/EasyPrivacy based lists, updated weekly) with a per-site switch and a counter.
- **HTTPS-only mode** with a warning page before an insecure connection.
- Blocks **third-party cookies**, removes **tracking parameters** (`utm_*`, `fbclid`, `gclid`…), sends **Global Privacy Control**, optional **secure DNS** (Cloudflare/Quad9).
- **Fingerprinting protection** (experimental): canvas/audio noise and generic hardware values.
- **Private windows**: in-memory session, forgotten on close.
- **Bookmarks**: manager, favorites on the start page, HTML export, and import from
  Safari (HTML export from Mac or iPhone), Chrome, Brave, Chromium, Edge, Vivaldi and Firefox.
- Ask-first permissions (camera, microphone, location, notifications, external apps).

iCloud bookmark sync is **not** included: Safari keeps bookmarks in an end-to-end protected CloudKit store
with no public API. See [docs/FEASIBILITY.md](docs/FEASIBILITY.md).

## Keyboard shortcuts

| Keys | Action |
|---|---|
| Ctrl+T / Ctrl+W / Ctrl+Shift+T | New tab / close tab / reopen closed tab |
| Ctrl+N / Ctrl+Shift+N | New window / new private window |
| Ctrl+L, F6, Alt+D | Address bar |
| Ctrl+Tab, Ctrl+PgDn / Ctrl+Shift+Tab, Ctrl+PgUp, Ctrl+1…9 | Switch tabs |
| Alt+← / Alt+→, Ctrl+R, F5 | Back / forward, reload |
| Ctrl+D, Ctrl+Shift+B, Ctrl+Shift+O | Bookmark page, bookmarks bar, bookmark manager |
| Ctrl+F, Ctrl+P, Ctrl+J | Find, print, Downloads folder |
| Ctrl+= / Ctrl+- / Ctrl+0 | Zoom |
| F11, F12, Ctrl+, , Ctrl+Q | Full screen, developer tools, settings, quit |

## Building

```bash
cd src && npm install --omit=dev && ./build.sh
```

`runtime/` must contain the castLabs Electron build with Widevine (`electron` binary).
UI smoke test (isolated D-Bus and headless GNOME Shell): `src/tests/run-ui.sh light|dark`.

## License

Freeware by JGu, see [LICENSE](LICENSE). Bundled components keep their own licenses (Chromium/Electron: BSD/MIT,
Ghostery adblocker: MPL-2.0).
