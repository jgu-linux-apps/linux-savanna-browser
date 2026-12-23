"""The real iCloud code of icloud_drive.py on a stand-in for pyicloud's drive nodes (no network)."""
import datetime, importlib.util, io, os, sys, tempfile
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("ic", os.path.join(os.path.dirname(__file__), "..", "icloud_drive.py"))
ic = importlib.util.module_from_spec(spec); spec.loader.exec_module(ic)
ic.time.sleep = lambda s: None
class Node:
    def __init__(self, name, type="folder", data=b"", parent=None):
        self.name, self.type, self.data, self.kids, self.parent = name, type, data, [], parent
        self.date_modified = datetime.datetime.now(); self.date_changed = None; self.lose = False
    size = property(lambda s: len(s.data))
    def get_children(self, force=False): return list(self.kids)
    def mkdir(self, n): self.kids.append(Node(n, parent=self))
    def upload(self, f):
        if not self.lose: self.kids.append(Node(os.path.basename(f.name), "file", f.read(), self))
    def delete(self): self.parent.kids.remove(self)
    def open(self, stream=True):
        d = self.data
        class R:
            def __enter__(s): return s
            def __exit__(s, *a): pass
            def iter_content(s, n): return iter([d])
        return R()
class Drive:
    root = Node("root")
    def refresh_root(self): pass
def refused(error, *a):
    try: a[0](*a[1:])
    except ic.Fail as e: assert e.error == error, e.error; return
    raise AssertionError("not refused: " + error)
r = ic.Real.__new__(ic.Real); r.api = None
refused("login_required", r.profile_list)
r.api = type("Api", (), {"drive": Drive()})()
tmp = tempfile.mkdtemp(); f = os.path.join(tmp, "x.savanna"); open(f, "wb").write(b"jeden")
D, N = ic.PROFILE_DIRS[0], "Kopia zapasowa Savanny.savanna"
assert r.profile_list() == []
r.profile_upload(f, D, N); open(f, "wb").write(b"dwa"); r.profile_upload(f, D, N)
l = r.profile_list(); assert [(x["dir"], x["name"], x["size"]) for x in l] == [(D, N, 3)] and l[0]["modified"] > 1e12
r.profile_download(D, N, os.path.join(tmp, "y")); assert open(os.path.join(tmp, "y"), "rb").read() == b"dwa"
refused("not_allowed", r.profile_upload, f, "Dokumenty", N); refused("not_allowed", r.profile_upload, f, D, "praca.docx"); refused("not_allowed", r.profile_download, D, "../x.savanna", f)
Drive.root.kids[0].lose = True; refused("not_confirmed", r.profile_upload, f, D, N)
import shutil; shutil.rmtree(tmp); print("icloud_real_test ok")
