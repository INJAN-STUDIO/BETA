"""Tests for model_store (3D models). Run: python3 tests/test_models.py"""
import io, json, os, struct, sys
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import model_store as ms
from PIL import Image
import random
ok = bad = 0
def check(name, cond):
    global ok, bad
    print(("PASS " if cond else "FAIL ") + name); ok += cond; bad += (not cond)

def make_glb(tex=2048, extra=None):
    random.seed(1)
    im = Image.effect_noise((tex, tex), 80).convert("RGB")
    b = io.BytesIO(); im.save(b, "PNG"); png = b.getvalue()
    verts = struct.pack("<9f", 0, 0, 0, 1, 0, 0, 0, 1, 0)
    binary = verts + b"\0" * (-len(verts) % 4)
    img_off = len(binary); binary += png
    js = {"asset": {"version": "2.0"}, "buffers": [{"byteLength": len(binary)}],
          "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": len(verts)}, {"buffer": 0, "byteOffset": img_off, "byteLength": len(png)}],
          "accessors": [{"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3", "min": [0, 0, 0], "max": [1, 1, 0]}],
          "images": [{"bufferView": 1, "mimeType": "image/png"}], "textures": [{"source": 0}],
          "materials": [{"pbrMetallicRoughness": {"baseColorTexture": {"index": 0}}}],
          "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "material": 0}]}],
          "animations": [{"name": "Wave", "channels": [], "samplers": []}], "nodes": [{"mesh": 0}], "scenes": [{"nodes": [0]}], "scene": 0}
    js.update(extra or {})
    return ms.build_glb(js, binary)

g = make_glb()
out, info = ms.optimize(g)
check("big texture shrinks the file a lot", info["bytes_after"] < info["bytes_before"] * 0.6)
js2, bin2 = ms.parse_glb(out)
im = Image.open(io.BytesIO(bin2[js2["bufferViews"][1]["byteOffset"]:][:js2["bufferViews"][1]["byteLength"]]))
check("texture is at most 1024 px", max(im.size) <= 1024)
check("vertex data survives untouched", bin2[js2["bufferViews"][0]["byteOffset"]:][:36] == struct.pack("<9f", 0, 0, 0, 1, 0, 0, 0, 1, 0))
check("animation names and triangle count read", info["animations"] == ["Wave"] and info["triangles"] == 1)
check("result is a valid glb again", out[:4] == b"glTF" and struct.unpack_from("<I", out, 8)[0] == len(out))
for bad_data, label in ((b"not a model at all, just text...", "text refused"), (make_glb(64, {"extensionsRequired": ["KHR_draco_mesh_compression"]}), "draco refused")):
    try: ms.optimize(bad_data); check(label, False)
    except ms.ModelError: check(label, True)
for url, label in (("http://threejs.org/a.glb", "http refused"), ("https://evil.example.com/a.glb", "other site refused"),
                   ("https://127.0.0.1/a.glb", "ip refused"), ("https://threejs.org.evil.com/a.glb", "lookalike host refused"),
                   ("https://user@threejs.org/a.glb", "credentials in url refused")):
    try: ms._check_url(url); check(label, False)
    except ms.ModelError: check(label, True)
# keep + serve
ms._DIR = os.path.join(os.path.dirname(ms._DIR), "beta_models_test"); 
ms.download = lambda url: g
info = ms.import_url("https://threejs.org/examples/models/gltf/Test.glb")
check("imported and stored", ms.get(info["id"]) is not None and info["name"] == "Test.glb")
check("bad ids give nothing", ms.get("../../etc/passwd") is None and ms.get("a" * 24) is None)
# route
import app as A
c = A.app.test_client()
r = c.get("/api/glb/%s.glb" % info["id"])
check("route serves the file without login", r.status_code == 200 and r.data[:4] == b"glTF")
check("route allows the locked preview (CORS) and long caching", r.headers.get("Access-Control-Allow-Origin") == "*" and "immutable" in r.headers.get("Cache-Control", ""))
from flask import Response as _R
with A.app.test_request_context("/api/preview/abc"):
    _csp = A._security_headers(_R("x", status=200)).headers.get("Content-Security-Policy", "")
check("preview may read blob: textures (connect-src has blob:)", "connect-src 'self' blob: data:" in _csp and "img-src data: blob:" in _csp)
check("missing model is a clear 404", c.get("/api/glb/" + "0" * 24 + ".glb").status_code == 404)
import types
for _n in ("openai",):
    if _n not in sys.modules:
        try: __import__(_n)
        except ImportError:
            m = types.ModuleType(_n); m.OpenAI = object; sys.modules[_n] = m
import beta_agent
check("helper script is valid js", "window.Beta3D=" in ms.BETA3D_JS)
class Fake(beta_agent.BetaAgent):
    def __init__(self): pass
a = Fake(); a._emit_card = lambda c: None
res = a._import_model("https://threejs.org/examples/models/gltf/Test.glb")
check("tool tells the model how to load it", "/api/glb/" + info["id"] in res and "Beta3D.stage" in res and "Wave" in res)
check("tool tells the model to use Beta3D.stage", "Beta3D.stage(" in res and "Do NOT write your own renderer" in res)
check("tool tells the model to direct the camera with s.view", "s.view(" in res and "NEVER set camera.position" in res)
check("tool is offered to the model", "import_model" in beta_agent.CLOUD_TOOLS)
got = {}
import file_store
_orig = file_store.create
file_store.create = lambda name, html, max_bytes=0: got.update(html=html) or {"id": "x", "size": len(html)}
a._preview_nudged = False
a._show_preview("t", "<html><head></head><body><script src='.../GLTFLoader.js'></script><script>1</script></body></html>")
check("preview with a model gets the Beta3D helper once", got["html"].count("window.Beta3D=") == 1)
a._show_preview("t2", "<html><head></head><body><script src='.../GLTFLoader.js'></script><script>Beta3D.load('/api/glb/%s.glb')</script></body></html>" % info["id"])
check("the model is embedded inside the preview page", "window.__BETA_GLB=" in got["html"] and info["id"] in got["html"].split("window.__BETA_GLB=")[1][:60])
file_store.create = _orig
ms.download = lambda url: (_ for _ in ()).throw(ms.ModelError("Couldn't reach that site."))
check("tool failure is a friendly sentence", a._import_model("https://threejs.org/x.glb").startswith("Couldn't import that model: Couldn't reach"))
print("%d passed, %d failed" % (ok, bad)); sys.exit(1 if bad else 0)
