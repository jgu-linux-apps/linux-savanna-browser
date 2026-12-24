#!/bin/bash
# Builds dist/linux-savanna-browser_<version>_amd64.deb
# Needs: runtime/ (castLabs Electron with Widevine, "electron" binary) and src/node_modules (npm install --omit=dev).
set -e
SRC=$(cd "$(dirname "$0")" && pwd)
ROOT=$(dirname "$SRC")
RT=$ROOT/runtime
P=linux-savanna-browser; N="Linux Savanna Browser"
V=$(python3 -c "import json;print(json.load(open('$SRC/package.json'))['version'])")
# "About" shows releaseDate: stamp the build day into package.json so it never goes stale (it did up to 0.5.8)
python3 - "$SRC/package.json" <<'PY'
import json, sys, datetime, re
p = sys.argv[1]; s = open(p).read()
today = datetime.date.today().isoformat()
s2 = re.sub(r'("releaseDate":\s*")[^"]*(")', lambda m: m.group(1) + today + m.group(2), s, count=1)
if s2 == s and json.loads(s).get('releaseDate') != today: sys.exit('releaseDate missing in package.json')
open(p, 'w').write(s2)
PY
[ -x "$RT/electron" ] || { echo "missing $RT/electron (castLabs Electron runtime)"; exit 1; }
[ -d "$SRC/node_modules/@ghostery/adblocker-electron" ] || { echo "missing node_modules: run npm install --omit=dev in src/"; exit 1; }
B=$ROOT/build/${P}_${V}_amd64
rm -rf "$ROOT/build" && mkdir -p "$B"/DEBIAN "$B/opt/$P/resources/app" "$B"/usr/bin "$B"/usr/share/applications "$B"/etc/apparmor.d "$B/usr/share/doc/$P" "$B/usr/lib/$P" "$B"/etc/xdg/autostart
rsync -a --exclude resources/app --exclude resources/default_app.asar "$RT/" "$B/opt/$P/"
mv "$B/opt/$P/electron" "$B/opt/$P/$P"
cp -a "$SRC"/{package.json,main.js,store.js,settings.js,i18n.js,i18nMore.js,sites.js,tabGroups.js,reader.js,readingList.js,instances.js,speech.js,speak.js,gdrive.js,backupPlaces.js,saveDir.js,extensions.js,extList.js,extApi.js,crx.js,capture.js,shield.js,shieldSafe.js,frameScheme.js,dockEntry.js,bookmarks.js,importers.js,updater.js,passwords.js,pwimport.js,safariExport.js,zip.js,icloud.js,icloud_drive.py,keyring.js,keyring_store.py,profile.js,cards.js,keyring_lookup.py,pagePreload.js,uiPreload.js,pwtools.js,qr.js,translate.js,vendor,ui,pages} "$B/opt/$P/resources/app/"
# every local module the app requires must be in the package (0.6.1-beta shipped without two of them)
for m in $(grep -ho "require('\./[A-Za-z_]*')" "$SRC"/*.js | sed "s/.*\.\/\(.*\)')/\1/" | sort -u); do
  [ -e "$B/opt/$P/resources/app/$m.js" ] || { echo "missing in package: $m.js - add it to the cp list"; exit 1; }
done
mkdir -p "$B/opt/$P/resources/app/assets" && cp "$SRC"/assets/*.svg "$SRC"/assets/*.png "$B/opt/$P/resources/app/assets/"
cp -a "$SRC/node_modules" "$B/opt/$P/resources/app/"
for s in 48 64 128 256 512; do mkdir -p "$B/usr/share/icons/hicolor/${s}x${s}/apps"; cp "$SRC/assets/icon-light-$s.png" "$B/usr/share/icons/hicolor/${s}x${s}/apps/$P.png"; done
mkdir -p "$B/usr/share/icons/hicolor/scalable/apps" && cp "$SRC/assets/icon-light.svg" "$B/usr/share/icons/hicolor/scalable/apps/$P.svg"
install -m 0755 "$SRC/packaging/icon-watch.sh" "$B/usr/lib/$P/icon-watch.sh"
install -m 0644 "$SRC/packaging/$P-icon.desktop" "$B/etc/xdg/autostart/$P-icon.desktop"
cp "$SRC/packaging/launcher.sh" "$B/usr/bin/$P"
chmod 755 "$B/usr/bin/$P"
cat > "$B/usr/share/applications/$P.desktop" <<X
[Desktop Entry]
Type=Application
Name=$N
GenericName=Web Browser
GenericName[pl]=Przeglądarka internetowa
Comment=Minimal, private web browser with tracker blocking
Comment[pl]=Minimalistyczna, prywatna przeglądarka z blokowaniem trackerów
Exec=$P %U
Icon=$P
Terminal=false
Categories=Network;WebBrowser;
MimeType=text/html;application/xhtml+xml;x-scheme-handler/http;x-scheme-handler/https;
Keywords=browser;web;internet;savanna;privacy;
StartupNotify=true
StartupWMClass=$P
Actions=NewWindow;NewPrivateWindow;

[Desktop Action NewWindow]
Name=New window
Name[pl]=Nowe okno
Exec=$P --new-window

[Desktop Action NewPrivateWindow]
Name=New private window
Name[pl]=Nowe okno prywatne
Exec=$P --private
X
cat > "$B/etc/apparmor.d/$P" <<'X'
# Allows the Chromium sandbox (user namespaces) on Ubuntu 24.04+.
abi <abi/4.0>,
include <tunables/global>

profile linux-savanna-browser /opt/linux-savanna-browser/linux-savanna-browser flags=(unconfined) {
  userns,
  include if exists <local/linux-savanna-browser>
}
X
cat > "$B/DEBIAN/control" <<X
Package: $P
Version: $(printf %s "$V" | tr - "~")
Section: web
Priority: optional
Architecture: amd64
Installed-Size: $(du -sk "$B" | cut -f1)
Maintainer: JGu <jgu-linux-apps@users.noreply.github.com>
Homepage: https://github.com/jgu-linux-apps/$P
Recommends: linux-icloud-photos, rclone
Depends: libgtk-3-0t64 | libgtk-3-0, python3, python3-gi, gir1.2-secret-1, pkexec | policykit-1, libnss3, libgbm1, libasound2t64 | libasound2, libnotify4, libxss1, xdg-utils
Provides: www-browser
Description: $N - minimal, private web browser for Ubuntu
 Chromium-based browser with a minimal Safari-like interface and the
 Aurora light/dark theme. Built-in Shield blocks ads and trackers
 (EasyList/EasyPrivacy based lists), HTTPS-only mode, third-party cookie
 blocking, tracking-parameter removal, Global Privacy Control and basic
 fingerprinting protection. Widevine DRM for streaming services. Imports
 bookmarks from Safari (HTML export), Chrome, Brave, Chromium, Edge,
 Vivaldi and Firefox. Not affiliated with Apple Inc.
X
echo "/etc/apparmor.d/$P" > "$B/DEBIAN/conffiles"
cat > "$B/DEBIAN/postinst" <<'X'
#!/bin/sh
set -e
P=linux-savanna-browser
chown root:root /opt/$P/chrome-sandbox 2>/dev/null || true
chmod 4755 /opt/$P/chrome-sandbox 2>/dev/null || true
if command -v apparmor_parser >/dev/null 2>&1 && [ -d /sys/kernel/security/apparmor ]; then apparmor_parser -r -T -W /etc/apparmor.d/$P 2>/dev/null || true; fi
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q /usr/share/applications || true
command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -q -f -t /usr/share/icons/hicolor || true
exit 0
X
cat > "$B/DEBIAN/prerm" <<'X'
#!/bin/sh
set -e
P=linux-savanna-browser
if [ "$1" = "remove" ] && command -v apparmor_parser >/dev/null 2>&1 && [ -f /etc/apparmor.d/$P ]; then apparmor_parser -R /etc/apparmor.d/$P 2>/dev/null || true; fi
exit 0
X
cat > "$B/DEBIAN/postrm" <<'X'
#!/bin/sh
set -e
if [ "$1" = "remove" ] || [ "$1" = "purge" ]; then
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q /usr/share/applications || true
  command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -q -f -t /usr/share/icons/hicolor || true
fi
exit 0
X
chmod 755 "$B/DEBIAN/postinst" "$B/DEBIAN/prerm" "$B/DEBIAN/postrm"
cp "$ROOT/README.md" "$ROOT/LICENSE" "$B/usr/share/doc/$P/" 2>/dev/null || true
find "$B" -type d -exec chmod 755 {} +
mkdir -p "$ROOT/dist"
OUT=$ROOT/dist/${P}_${V}_amd64.deb   # file name keeps 0.6.0-beta; the package Version says 0.6.0~beta
dpkg-deb -Zxz --root-owner-group --build "$B" "$OUT" >/dev/null
DEST=$HOME/Pobrane/apki_claude/$P
mkdir -p "$DEST"
if [ -e "$DEST/$(basename "$OUT")" ]; then echo "NOT copied: $DEST/$(basename "$OUT") already exists - bump the version"; else cp "$OUT" "$DEST/"; echo "copied to $DEST/"; fi
ls -la "$OUT"
