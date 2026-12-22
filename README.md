# Linux Savanna Browser

A Safari-style, privacy-first web browser for Ubuntu GNOME, part of the JGu Linux Apps series.

> **Beta.** 0.6.8-beta is the current release (0.6.0-beta was the first public one). It is used daily, but expect rough edges.
> Bug reports are welcome in [Issues](https://github.com/jgu-linux-apps/linux-savanna-browser/issues).

## Features

**Look and feel**
- Safari-like single toolbar: tabs beside a compact address field, window buttons on the right, bookmarks bar.
- Aurora light and dark theme with its own title bar; the dock icon follows the theme.
- Drag the window by any free part of the toolbar or bookmarks bar; pulling a maximized window down restores it.
- **Warning before closing several tabs** at once (window button, `Alt+F4`, `Ctrl+Q`), with “Do not warn me again” and
  a switch in Settings → General.
- Tab groups with their own names, History (`Ctrl+H`), inline address completion (type `you`, press Enter).
- Link status bar: the address of the link under the pointer at the bottom of the window.
- Zoom badge in the address field (for example `125%`) whenever a page is not at 100%; click it to reset.
- **Hide items on a page** (like Safari's Distraction Control): ⋯ → Hide items on this page…, remembered per site.
- Mute other tabs from the tab menu. **Send to iPhone**: a QR code of the page for the iPhone camera.
- **Translator** (like Safari and Chrome): right-click selected text → Translate selection (the result in a popover,
  with Copy and Replace on page), or translate the whole page from the address-bar icon or ⋯ → Translate page, with
  Show original. Pages in other languages are detected; “always translate this language” and “never on this site”.
  By default it runs **on your computer** with Mozilla's Firefox Translations models (Bergamot, about 35 MB per
  language direction, downloaded on first use), so the text never leaves Savanna. Google Translate, DeepL (your API
  key) or a LibreTranslate server can be chosen instead in Settings → Translation.

**Engine and media**
- Chromium engine (Electron, castLabs build) with **Widevine DRM**, so Netflix, Spotify, Apple Music and other
  streaming sites play (Widevine L3, as in Chrome on Linux). Google sign-in and YouTube work.
- **Dark mode for web pages** (Dark Reader): follows the system, always on or off, with per-site exceptions.
  Checkout and payment pages are never darkened. Boxes a page keeps white (consent windows) are darkened one by one, and
  see-through frames such as Google Drive's file preview stay dark.

**Privacy**
- **Shield**: ad and tracker blocking (Ghostery engine, EasyList/EasyPrivacy based lists, updated weekly), a per-site
  switch and a counter. Bot protection, anti-fraud checks and payment gateways are never blocked, so checkouts work.
  Optional Polish filter list and cookie-banner hiding (both on by default).
- **Phishing warnings** from open lists (CERT Polska, phishing-filter), refreshed every 12 hours on your computer.
- **HTTPS-only mode** with a warning page before an insecure connection.
- Blocks **third-party cookies**, removes **tracking parameters** (`utm_*`, `fbclid`, `gclid`…), sends
  **Global Privacy Control**, optional **secure DNS** (Cloudflare or Quad9).
- **Fingerprinting protection** (experimental): canvas/audio noise and generic hardware values.
- **Private windows**: in-memory session, forgotten on close.
- Ask-first permissions (camera, microphone, location, notifications, external apps).

**Passwords, cards and bookmarks**
- **Passwords** stored in the GNOME keyring (one item per login, visible in Seahorse), autofill, "Save password?"
  after signing in, import from Brave, Chrome, Chromium, Edge, Vivaldi and CSV (Firefox, Apple Passwords, Bitwarden…).
- **Strong password** suggestion on sign-up forms (Safari format), **security recommendations** (weak and reused
  passwords, an on-demand leak check that sends only a 5-character SHA-1 prefix) and **verification codes** (TOTP)
  kept with the login and offered in code fields.
- **Payment cards**: the number is kept in the keyring, the CVV is never stored, filling asks for the system password.
- **Bookmarks**: manager, favorites on the start page, right-click to open, edit or delete, HTML export, and import
  from Safari (Mac or iPhone), Chrome, Brave, Chromium, Edge, Vivaldi and Firefox.

**iPhone**
- Import the **Safari Export ZIP** from an iPhone (iOS 18.2+): bookmarks, passwords and history.
  Export from Savanna in the same format to import on the iPhone.
- Optional pick-up of those exports from **iCloud Drive** (needs Linux iCloud Photos; the Apple ID password is never stored).
- **Encrypted profile backup** (bookmarks, passwords, history, settings) with its own password, locally and in iCloud Drive.

**Downloads**
- **Downloads page** (`Ctrl+J`) with every download, kept across restarts, and a Safari-like **Downloads popover**: Open and Show in folder for every file. It appears by itself when a download
  finishes and does not block the page.
- **Dock icon**: download progress bar and a count badge, and a right-click menu with the latest downloads.
- Choose the download folder or ask where to save each file (Settings → General).

**Updates**
- Settings → Updates checks GitHub Releases and installs a new version with the system password prompt (polkit).
  Every package is checked (name, version, architecture, maintainer and the SHA-256 published with the release).

iCloud bookmark sync is **not** included: Safari keeps bookmarks in an end-to-end protected CloudKit store
with no public API. See [docs/FEASIBILITY.md](docs/FEASIBILITY.md).

## Install

Requires Ubuntu with GNOME on amd64 (developed on Ubuntu 26.10).
Download the `.deb` from [Releases](https://github.com/jgu-linux-apps/linux-savanna-browser/releases/latest), then:

```bash
sudo apt install ./linux-savanna-browser_0.6.8-beta_amd64.deb
```

To make it the default browser, pick Linux Savanna Browser for Web in GNOME Settings → Apps → Default Apps.

## Keyboard shortcuts

| Keys | Action |
|---|---|
| Ctrl+T / Ctrl+W / Ctrl+Shift+T | New tab / close tab / reopen closed tab |
| Ctrl+N / Ctrl+Shift+N | New window / new private window |
| Ctrl+L, F6, Alt+D | Address bar |
| Ctrl+Tab, Ctrl+PgDn / Ctrl+Shift+Tab, Ctrl+PgUp, Ctrl+1…9 | Switch tabs |
| Alt+← / Alt+→, Ctrl+R, F5 | Back / forward, reload |
| Ctrl+D, Ctrl+Shift+B, Ctrl+Shift+O | Bookmark page (rename, choose folder), bookmarks bar, bookmark manager |
| Ctrl+H, Ctrl+J | History, Downloads |
| Ctrl+F, Ctrl+P | Find, print |
| Ctrl+= / Ctrl+- / Ctrl+0 | Zoom |
| F11, F12, Ctrl+, , Ctrl+Q | Full screen, developer tools, settings, quit |

## Building

```bash
cd src && npm install --omit=dev --omit=peer --legacy-peer-deps && ./build.sh
```

`runtime/` must contain the castLabs Electron build with Widevine (`electron` binary).

Tests:
- UI smoke test in an isolated session (own HOME, private D-Bus, headless GNOME Shell, 2 GB memory cap):
  `src/tests/run-ui.sh light|dark`
- Unit tests: `node src/tests/<name>_test.js`, `src/tests/dock_entry_test.sh`, `src/tests/launcher_test.sh`

The plan for the next versions (in Polish) is in [docs/ROADMAP.md](docs/ROADMAP.md).

## License

Freeware by JGu, see [LICENSE](LICENSE). Bundled components keep their own licenses (Chromium/Electron: BSD/MIT,
Ghostery adblocker: MPL-2.0, Dark Reader: MIT, Bergamot translator and the Firefox Translations models: MPL-2.0).
