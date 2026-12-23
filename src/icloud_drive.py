#!/usr/bin/env python3
"""iCloud Drive helper for Savanna (runs with the pyicloud of Linux iCloud Photos).

Long-lived process; one JSON request per line on stdin, one JSON reply per line on stdout.
  {"cmd": "connect", "apple_id": "...", "password": "..."?} -> {"ok": true, "state": "ready" | "2fa"}
  {"cmd": "verify", "code": "123456"}                       -> {"ok": true, "state": "ready"}
  {"cmd": "list"}                                           -> {"ok": true, "files": [{name, size, modified}]}
  {"cmd": "download", "name": "...", "dest": "/path"}       -> {"ok": true}
  {"cmd": "trash", "name": "..."}                           -> {"ok": true}  (iCloud "Recently Deleted", 30 days)
  {"cmd": "upload", "path": "/path"}                        -> {"ok": true}
Errors: {"ok": false, "error": "login_required" | "auth_failed" | "2fa_failed" | "not_found" | "...", "detail": "..."}

The password is only read from stdin, used for one login and never stored or printed. The trusted session
(cookies) lives in Savanna's own folder: ~/.config/Linux Savanna Browser/icloud-session (mode 0700).
Only the "Downloads" folder of iCloud Drive is touched, and only files named "Safari Export*.zip" are listed,
downloaded or trashed; uploads go to the same folder.
"""
import json
import os
import re
import shutil
import sys
import tempfile
import time

# Savanna passes its own data folder (~/.config/Linux Savanna Browser/icloud-session)
SESSION = os.environ.get("SAVANNA_ICLOUD_SESSION") or os.path.join(
    os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config"), "Linux Savanna Browser", "icloud-session")
EXPORT_RE = re.compile(r"^Safari Export.*\.zip$", re.I)
UPLOAD_RE = re.compile(r"^Savanna Export.*\.zip$", re.I)
DOWNLOADS = ("Downloads", "Pobrane")
# folders and files of the backup: today's names in Polish and English, and the ones up to 0.9.3 (see backupPlaces.js)
PROFILE_DIRS = ("Savanna \u2013 kopia zapasowa", "Savanna \u2013 backup", "Savanna")
PROFILE_RE = re.compile(r"^(?:Kopia zapasowa Savanny|Savanna backup|Savanna Profile)(?: \([^/]{1,40}\))?\.savanna$")


def check_target(folder, name):
    if folder not in PROFILE_DIRS or not PROFILE_RE.match(name):
        raise Fail("not_allowed")


class Fail(Exception):
    def __init__(self, error, detail=""):
        super().__init__(error)
        self.error, self.detail = error, detail


# ---------------------------------------------------------------- real iCloud (pyicloud)
class Real:
    def __init__(self):
        self.api = None

    def connect(self, apple_id, password=None):
        try:
            from pyicloud import PyiCloudService
        except ImportError as e:
            raise Fail("no_pyicloud", str(e)) from e
        os.makedirs(SESSION, mode=0o700, exist_ok=True)
        try:
            self.api = PyiCloudService(apple_id, password or None, cookie_directory=SESSION)
        except Exception as e:  # noqa: BLE001 - pyicloud raises many types
            name = type(e).__name__.lower()
            if not password:
                raise Fail("login_required", type(e).__name__) from e
            raise Fail("auth_failed" if "fail" in name or "auth" in name else "error", type(e).__name__) from e
        if getattr(self.api, "requires_2fa", False):
            return "2fa"
        if getattr(self.api, "requires_2sa", False):
            raise Fail("2sa_unsupported")
        return "ready"

    def verify(self, code):
        if not self.api:
            raise Fail("login_required")
        if not self.api.validate_2fa_code(str(code).strip()):
            raise Fail("2fa_failed")
        if not self.api.is_trusted_session:
            self.api.trust_session()
        return "ready"

    def _folder(self):
        if not self.api:
            raise Fail("login_required")
        drive = self.api.drive
        drive.refresh_root()
        for child in drive.root.get_children(force=True):
            if child.name in DOWNLOADS and child.type == "folder":
                return child
        raise Fail("not_found", "Downloads")

    def _file(self, name):
        if not EXPORT_RE.match(name or ""):
            raise Fail("not_allowed")
        for c in self._folder().get_children(force=True):
            if c.name == name and c.type == "file":
                return c
        raise Fail("not_found", name)

    def list(self):
        out = []
        for c in self._folder().get_children(force=True):
            if c.type == "file" and EXPORT_RE.match(c.name):
                m = c.date_modified or c.date_changed
                out.append({"name": c.name, "size": c.size or 0, "modified": m.timestamp() * 1000 if m else 0})
        return sorted(out, key=lambda f: f["modified"], reverse=True)

    def download(self, name, dest):
        node = self._file(name)
        with node.open(stream=True) as r, open(dest + ".part", "wb", opener=lambda p, f: os.open(p, f, 0o600)) as f:
            for chunk in r.iter_content(64 * 1024):
                f.write(chunk)
        os.replace(dest + ".part", dest)

    def trash(self, name):
        self._file(name).move_to_trash()

    def upload(self, path):
        base = os.path.basename(path)
        if not UPLOAD_RE.match(base):
            raise Fail("not_allowed")
        with open(path, "rb") as f:
            self._folder().upload(f)

    # ---- encrypted backup of Savanna: only files named like PROFILE_RE in the folders PROFILE_DIRS are touched
    def _root(self):
        if not self.api:
            raise Fail("login_required")
        drive = self.api.drive
        drive.refresh_root()
        return drive

    def _dir(self, name, create=False):
        for attempt in (0, 1):
            drive = self._root()
            for child in drive.root.get_children(force=True):
                if child.name == name and child.type == "folder":
                    return child
            if not create or attempt:
                break
            drive.root.mkdir(name)
        if create:
            raise Fail("not_found", name)
        return None

    def _profile_node(self, folder, name):
        d = self._dir(folder)
        return d and next((c for c in d.get_children(force=True) if c.name == name and c.type == "file"), None)

    def profile_list(self):
        out = []
        for d in self._root().root.get_children(force=True):
            if d.name not in PROFILE_DIRS or d.type != "folder":
                continue
            for c in d.get_children(force=True):
                if c.type == "file" and PROFILE_RE.match(c.name):
                    m = c.date_modified or c.date_changed
                    out.append({"dir": d.name, "name": c.name, "size": c.size or 0, "modified": m.timestamp() * 1000 if m else 0})
        return out

    def profile_upload(self, path, folder, name):
        check_target(folder, name)
        d = self._dir(folder, create=True)
        old = next((c for c in d.get_children(force=True) if c.name == name and c.type == "file"), None)
        # the name in iCloud is the name of the file sent
        tmp = tempfile.mkdtemp(prefix="savanna-ic-", dir=os.environ.get("XDG_RUNTIME_DIR") or None)
        try:
            src = os.path.join(tmp, name)
            shutil.copyfile(path, src)
            os.chmod(src, 0o600)
            with open(src, "rb") as f:
                if old:
                    old.delete()   # replace our own previous copy
                d.upload(f)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
        # say "stored" only when the file is really listed there
        size = os.path.getsize(path)
        for wait in (0, 2, 4, 6):
            time.sleep(wait)
            n = self._profile_node(folder, name)
            if n and n.size in (None, size):
                return
        raise Fail("not_confirmed")

    def profile_download(self, folder, name, dest):
        check_target(folder, name)
        n = self._profile_node(folder, name)
        if not n:
            raise Fail("not_found", name)
        with n.open(stream=True) as r, open(dest + ".part", "wb", opener=lambda p, f: os.open(p, f, 0o600)) as f:
            for chunk in r.iter_content(64 * 1024):
                f.write(chunk)
        os.replace(dest + ".part", dest)


# ---------------------------------------------------------------- mock (UI tests only: SAVANNA_ICLOUD_MOCK=<dir>)
class Mock:
    def __init__(self, root):
        self.root = root
        self.dl = os.path.join(root, "Downloads")
        os.makedirs(self.dl, exist_ok=True)
        self.state = "out"

    def connect(self, apple_id, password=None):
        if os.path.exists(os.path.join(self.root, ".trusted")):
            self.state = "ready"
            return "ready"
        if password != "mock-pass":
            raise Fail("login_required" if not password else "auth_failed")
        self.state = "2fa"
        return "2fa"

    def verify(self, code):
        if self.state != "2fa" or code != "123456":
            raise Fail("2fa_failed")
        open(os.path.join(self.root, ".trusted"), "w").close()
        self.state = "ready"
        return "ready"

    def _need(self):
        if self.state != "ready":
            raise Fail("login_required")

    def list(self):
        self._need()
        out = []
        for n in os.listdir(self.dl):
            if EXPORT_RE.match(n):
                st = os.stat(os.path.join(self.dl, n))
                out.append({"name": n, "size": st.st_size, "modified": st.st_mtime * 1000})
        return sorted(out, key=lambda f: f["modified"], reverse=True)

    def download(self, name, dest):
        self._need()
        if not EXPORT_RE.match(name) or "/" in name:
            raise Fail("not_allowed")
        shutil.copyfile(os.path.join(self.dl, name), dest)
        os.chmod(dest, 0o600)

    def trash(self, name):
        self._need()
        if not EXPORT_RE.match(name) or "/" in name:
            raise Fail("not_allowed")
        os.makedirs(os.path.join(self.root, ".Trash"), exist_ok=True)
        shutil.move(os.path.join(self.dl, name), os.path.join(self.root, ".Trash", name))

    def upload(self, path):
        self._need()
        if not UPLOAD_RE.match(os.path.basename(path)):
            raise Fail("not_allowed")
        shutil.copyfile(path, os.path.join(self.dl, os.path.basename(path)))

    def profile_list(self):
        self._need()
        out = []
        for d in PROFILE_DIRS:
            p = os.path.join(self.root, d)
            for n in os.listdir(p) if os.path.isdir(p) else []:
                if PROFILE_RE.match(n):
                    st = os.stat(os.path.join(p, n))
                    out.append({"dir": d, "name": n, "size": st.st_size, "modified": st.st_mtime * 1000})
        return out

    def profile_upload(self, path, folder, name):
        self._need()
        check_target(folder, name)
        os.makedirs(os.path.join(self.root, folder), exist_ok=True)
        shutil.copyfile(path, os.path.join(self.root, folder, name))

    def profile_download(self, folder, name, dest):
        self._need()
        check_target(folder, name)
        p = os.path.join(self.root, folder, name)
        if not os.path.exists(p):
            raise Fail("not_found")
        shutil.copyfile(p, dest)
        os.chmod(dest, 0o600)


def main():
    mock = os.environ.get("SAVANNA_ICLOUD_MOCK")
    svc = Mock(mock) if mock else Real()
    for line in sys.stdin:
        try:
            req = json.loads(line)
            cmd = req.get("cmd")
            if cmd == "connect":
                res = {"state": svc.connect(str(req.get("apple_id", "")), req.get("password"))}
            elif cmd == "verify":
                res = {"state": svc.verify(req.get("code", ""))}
            elif cmd == "list":
                res = {"files": svc.list()}
            elif cmd == "download":
                svc.download(str(req.get("name", "")), str(req.get("dest", "")))
                res = {}
            elif cmd == "trash":
                svc.trash(str(req.get("name", "")))
                res = {}
            elif cmd == "upload":
                svc.upload(str(req.get("path", "")))
                res = {}
            elif cmd == "profile_list":
                res = {"files": svc.profile_list()}
            elif cmd == "profile_upload":
                svc.profile_upload(str(req.get("path", "")), str(req.get("dir", "")), str(req.get("name", "")))
                res = {}
            elif cmd == "profile_download":
                svc.profile_download(str(req.get("dir", "")), str(req.get("name", "")), str(req.get("dest", "")))
                res = {}
            else:
                raise Fail("bad_command")
            res["ok"] = True
        except Fail as e:
            res = {"ok": False, "error": e.error, "detail": e.detail}
        except Exception as e:  # noqa: BLE001
            res = {"ok": False, "error": "error", "detail": type(e).__name__}
        sys.stdout.write(json.dumps(res) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
