"""PDF: B.E.T.A. can make one (write_file) and read one (attach)."""
import base64, os, sys, tempfile
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT); sys.path.append(os.path.join(HERE, "stubs"))
os.environ.update({"BETA_PASSWORD": "pw", "SECRET_KEY": "k"}); os.environ.pop("SUPABASE_URL", None)
import storage; storage.STORE = storage.FileStore(tempfile.mkdtemp())
import agent_core as ac, file_store, app as appmod
ok = fail = 0
def check(name, cond, extra=""):
    global ok, fail
    if cond: ok += 1
    else: fail += 1
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else "  -> " + str(extra)))
info = file_store.create("My notes.pdf", "# Title\n\nHello PDF world, this sentence is long enough to count as real text.\n- one\n- two")
data = file_store.get(info["id"])["bytes"]
check("write_file makes a real .pdf", data.startswith(b"%PDF") and info["name"].endswith(".pdf"), info)
p = os.path.join(tempfile.mkdtemp(), "a.pdf"); open(p, "wb").write(data)
txt = ac.Agent._extract_pdf_text(p) if hasattr(ac, "Agent") else ""
A = [c for c in vars(ac).values() if isinstance(c, type) and hasattr(c, "_extract_pdf_text")][0]
txt = A._extract_pdf_text(p)
check("its text can be read back", "Hello PDF world" in txt and "[Page 1]" in txt, txt)
a = A.__new__(A)
check("a PDF with text does not need vision", a._needs_vision(p) is False)
blank = os.path.join(tempfile.mkdtemp(), "b.pdf"); open(blank, "wb").write(file_store.get(file_store.create("x.pdf", "hi")["id"])["bytes"])
check("a PDF with (almost) no text still goes to the vision path", a._needs_vision(blank) is True)
paths, tmp = appmod._save_attachments([{"name": "report.pdf", "data": base64.b64encode(data).decode()}])
check("the server accepts a .pdf attachment", len(paths) == 1 and paths[0].endswith(".pdf"), paths)
try:
    appmod._save_attachments([{"name": "evil.pdf", "data": base64.b64encode(b"MZ not a pdf").decode()}]); bad = False
except ValueError: bad = True
check("a fake .pdf is refused", bad)
for ext in (".txt", ".md", ".docx"):
    raw = b"# hello\nworld" if ext != ".docx" else open(os.path.join(ROOT, "tests", "x.docx"), "rb").read() if os.path.exists(os.path.join(ROOT, "tests", "x.docx")) else b"PK"
    try: appmod._save_attachments([{"name": "f" + ext, "data": base64.b64encode(raw).decode()}]); good = True
    except ValueError: good = False
    check(ext + " attachments are still accepted", good)
print("%d passed, %d failed" % (ok, fail))
