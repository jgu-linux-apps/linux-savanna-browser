# Linux Savanna Browser

A Safari-style, privacy-first web browser for Ubuntu GNOME, part of the JGu Linux Apps series.

> Current release: **0.9.5**. Bug reports are welcome in [Issues](https://github.com/jgu-linux-apps/linux-savanna-browser/issues).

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

**Tabs**
- **Coloured tab groups** with a name (nine colours): right-click a tab → Add to group; fold, rename, recolour or close a
  group. **Pinned tabs**, close others or those to the right, move a tab to another window.
- **Tab overview** (`Ctrl+Shift+A`): a grid with previews and a search field.
- After a restart only the tab in front is loaded; the others load when opened. Tabs unused for a long time go to **sleep**
  (never one with sound, a call or typed text). `Ctrl+Shift+T` brings a closed tab back with its history.

**Websites**
- **Site panel** (the icon beside the address): connection, cookies and permissions of the site, all of them revocable.
- Questions for camera, microphone, location and notifications, a screen and window picker for screen sharing, the sign-in
  window for HTTP authentication, “Leave this page?” for unsaved forms, readable error pages and a page for crashed tabs.
- **Spell checking** as you type, with suggestions in the right-click menu.
- **Reader** (`F9`), **picture-in-picture**, a **read-later list** (`Ctrl+Shift+D`), save as PDF, screenshot of the visible part
  or of the whole page.
- **Read aloud**: articles, other pages or the selected text in a natural voice, with the sentence marked in the page, pause,
  paragraph skipping, speed (0.75–2×) and a choice of voices for Polish and English; Spanish, French, Italian and Ukrainian
  have one voice each. [Piper](https://github.com/rhasspy/piper) speaks **on your computer**; the program (26 MB) and a voice
  (about 63 MB) are downloaded when first used and checked against their SHA-256.

**Profiles, apps and extensions**
- **Profiles** (for example Private and Work) with separate history, bookmarks, passwords and sign-ins, in windows of their own.
- **Open a site as an app**: its own window, icon and sign-in.
- **Your own search engines** with shortcuts (`yt cats`), clearing chosen data for a chosen time, a default-browser switch and a
  **task manager** (`Shift+Esc`).
- **Chrome extensions** (Manifest V3) from the Chrome Web Store, a `.crx`/`.zip` file or a folder. Store packages are checked
  against their signature, Savanna shows what an extension may do before adding it, and an update that wants more permissions
  waits for you. Extensions never run in private windows. Checked with Dark Reader, SponsorBlock and Vimium;
  uBlock Origin Lite starts too, but only its hiding of page elements can work, not its blocking.
  **Not supported**: Manifest V2, themes, request blocking by extensions (use Shield), native messaging, side panel, cookies,
  bookmarks, history and downloads access, Google account sign-in, extension keyboard shortcuts. The page
  `savanna://extensions/` lists what may be missing for each extension.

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
- **Fingerprinting protection** (experimental): canvas/audio noise and generic hardware values, also in frames inside
  pages. CAPTCHA, payment and embedded sign-in frames are left untouched so they keep working.
- **Private windows**: in-memory session, forgotten on close.
- Ask-first permissions (camera, microphone, location, notifications, external apps).

**Passwords, cards and bookmarks**
- **Passwords** stored in the GNOME keyring (one item per login, visible in Seahorse), autofill, "Save password?"
  after signing in, import from Brave, Chrome, Chromium, Edge, Vivaldi and CSV (Firefox, Apple Passwords, Bitwarden…).
- Logins are also filled in **sign-in windows embedded in a page**; the list and the save question go by the address of
  that window, not of the page around it. Cards are never offered inside frames.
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

**Backup**
- **Encrypted backup** (⋯ → *Backup*): bookmarks, passwords, cards, history and settings in one file with its own password, once a day,
  on this computer and, when connected, in **iCloud Drive** and **Google Drive**. The page says where the newest backup really is, never
  writes over a backup of another computer unasked, and restores from any of these places or from a file.
  Google Drive works through [rclone](https://rclone.org): you sign in on Google's page, and Savanna sees only the files it saves itself.
  It uses rclone's own registration at Google, which rclone says is being retired in 2026; when that happens the page says so and the
  other places go on working.

**Downloads**
- **Downloads page** (`Ctrl+J`) with every download, kept across restarts, and a Safari-like **Downloads popover**: Open and Show in folder for every file. It appears by itself when a download
  finishes and does not block the page.
- **Dock icon**: download progress bar and a count badge, and a right-click menu with the latest downloads.
- Choose the download folder or ask where to save each file (Settings → General).
- Save dialogs (image, link, PDF or picture of a page) open in the folder you saved to last, also after a restart; a private window remembers its folder only until it is closed.

**Updates**
- Settings → Updates checks GitHub Releases and installs a new version with the system password prompt (polkit).
  Every package is checked (name, version, architecture, maintainer and the SHA-256 published with the release).

iCloud bookmark sync is **not** included: Safari keeps bookmarks in an end-to-end protected CloudKit store
with no public API. See [docs/FEASIBILITY.md](docs/FEASIBILITY.md).

## Install

Requires Ubuntu with GNOME on amd64 (developed on Ubuntu 26.10).
Download the `.deb` from [Releases](https://github.com/jgu-linux-apps/linux-savanna-browser/releases/latest), then:

```bash
sudo apt install ./linux-savanna-browser_0.9.5_amd64.deb
```

For the backup in Google Drive Savanna needs `rclone` (`sudo apt install rclone`), for iCloud Drive Linux iCloud Photos.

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
| Ctrl+Shift+A | Tab overview |
| F9, Ctrl+Shift+D | Reader (when the page has an article), read later |
| Shift+Esc | Task manager |
| F11, F12, Ctrl+, , Ctrl+Q | Full screen, developer tools, settings, quit |

## Building

```bash
cd src && npm install --omit=dev --omit=peer --legacy-peer-deps && ./build.sh
```

`runtime/` must contain the castLabs Electron build with Widevine (`electron` binary).

Tests:
- UI smoke test in an isolated session (own HOME, private D-Bus, headless GNOME Shell, 2 GB memory cap):
  `src/tests/run-all.sh light|dark [part…]` runs every part one after another (`driver`, `*_checks`);
  `src/tests/run-instances.sh light|dark` starts a profile and a site app. One run at a time.
- Unit tests: `node src/tests/<name>_test.js`, `src/tests/dock_entry_test.sh`, `src/tests/launcher_test.sh`

The plan for the next versions (in Polish) is in [docs/ROADMAP.md](docs/ROADMAP.md).

## License

Freeware by JGu, see [LICENSE](LICENSE). Bundled components keep their own licenses (Chromium/Electron: BSD/MIT,
Ghostery adblocker: MPL-2.0, Dark Reader: MIT, Readability: Apache-2.0, Bergamot translator and the Firefox Translations models: MPL-2.0).
Read aloud downloads, and does not bundle, Piper 2023.11.14-2 (MIT; it contains espeak-ng, GPL-3.0) and voices from
[piper-voices](https://huggingface.co/rhasspy/piper-voices): recordings in the public domain or CC0, except the French voice Siwis
(SIWIS database, CC BY 4.0).
