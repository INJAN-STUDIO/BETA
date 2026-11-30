"""Live voice: the token route (Google mocked), the save route, and the page wiring."""
import os, sys, tempfile, json, io
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT); sys.path.append(os.path.join(HERE, "stubs"))
os.environ.update({"BETA_PASSWORD": "pw-owner-1", "SECRET_KEY": "k", "GEMINI_API_KEY": "AIza" + "x" * 35}); os.environ.pop("SUPABASE_URL", None)
import storage; storage.STORE = storage.FileStore(tempfile.mkdtemp())
import app as appmod
ok = fail = 0
def check(name, cond, extra=""):
    global ok, fail
    if cond: ok += 1
    else: fail += 1
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else "  -> " + str(extra)))
appmod.LOGIN_FAIL_DELAY = 0
H = {"X-Requested-With": "beta"}
c = appmod.app.test_client()
check("token needs login", c.post("/api/live/token", json={}, headers=H).status_code == 401)
c.post("/api/login", json={"password": "pw-owner-1"}, headers=H)

seen = {}
class FakeResp:
    def __init__(s, d): s.d = d
    def read(s): return json.dumps(s.d).encode()
    def __enter__(s): return s
    def __exit__(s, *a): return False
def fake_open(req, timeout=0):
    seen["url"] = req.full_url; seen["key"] = req.get_header("X-goog-api-key"); seen["body"] = json.loads(req.data)
    return FakeResp({"name": "auth_tokens/abc123"})
appmod.urllib.request.urlopen = fake_open
r = c.post("/api/live/token", json={}, headers=H); j = r.get_json()
check("token ok", r.status_code == 200 and j.get("token") == "auth_tokens/abc123", r.data)
check("asks Google's token endpoint with the key in a header", seen.get("url", "").endswith("/v1beta/auth_tokens") and seen.get("key", "").startswith("AIza"), seen)
check("a few uses (retries share it), short life", seen["body"].get("uses") == 4 and "expireTime" in seen["body"] and "newSessionExpireTime" in seen["body"], seen["body"])
check("model + system sent, real key never returned", j.get("model", "").startswith("models/") and "You are B.E.T.A" in j.get("system", "") and "AIza" not in r.get_data(as_text=True), j.keys())
check("CSP lets the page reach Google's live socket", "wss://generativelanguage.googleapis.com" in r.headers.get("Content-Security-Policy", "") or
      "wss://generativelanguage.googleapis.com" in c.get("/").headers.get("Content-Security-Policy", ""))
check("microphone allowed for the page", "microphone=(self)" in c.get("/").headers.get("Permissions-Policy", ""))

import urllib.error
def deny(req, timeout=0): raise urllib.error.HTTPError(req.full_url, 429, "x", {}, io.BytesIO(b"{}"))
appmod.urllib.request.urlopen = deny
r = c.post("/api/live/token", json={}, headers=H)
check("Google limit gives a plain message", r.status_code == 502 and "limit" in r.get_json()["error"], r.data)

class FakeAgent:
    def __init__(s): s.messages = [{"role": "system", "content": "x"}]
fa = FakeAgent(); appmod.AGENTS[appmod.accounts.OWNER_ID] = fa
import beta_agent
saved = {}
beta_agent._save_memory = lambda m: saved.setdefault("n", len(m))
r = c.post("/api/live/save", json={"turns": [{"role": "user", "text": "hello there"}, {"role": "assistant", "text": "hi!"}, {"role": "x", "text": "  "}]}, headers=H)
check("save ok", r.status_code == 200 and r.get_json()["saved"] == 2, r.data)
check("turns land in the chat history", [m["content"] for m in fa.messages[1:]] == ["\U0001F399 (live voice) hello there", "hi!"], fa.messages)
check("history persisted", saved.get("n") == 3, saved)
check("empty save is harmless", c.post("/api/live/save", json={"turns": []}, headers=H).get_json()["saved"] == 0)
html = c.get("/").get_data(as_text=True)
check("page has the menu item, overlay and script", all(k in html for k in ('id="m-live"', 'id="live-orb"', "/static/live.js")))
import base64 as _b
calls = []
def fake_tts(req, timeout=0):
    calls.append(json.loads(req.data)); return FakeResp({"candidates": [{"content": {"parts": [{"inlineData": {"data": _b.b64encode(b"\x00\x01" * 100).decode()}}]}}]})
appmod.urllib.request.urlopen = fake_tts
r = c.post("/api/live/preview", json={"voice": "Puck"}, headers=H)
check("preview gives a wav", r.status_code == 200 and r.data[:4] == b"RIFF" and r.mimetype == "audio/wav", r.data[:20])
check("preview asks for that voice", calls[0]["generationConfig"]["speechConfig"]["voiceConfig"]["prebuiltVoiceConfig"]["voiceName"] == "Puck")
c.post("/api/live/preview", json={"voice": "Puck"}, headers=H); check("sample is made once", len(calls) == 1)
check("unknown voice refused", c.post("/api/live/preview", json={"voice": "../x"}, headers=H).status_code == 400)
os.environ["SERPER_API_KEY"] = "sk"
def fake_serper(req, timeout=0):
    seen["serper"] = (req.full_url, req.get_header("X-api-key"), json.loads(req.data))
    return FakeResp({"organic": [{"title": "Doomsday", "date": "Nov 2026", "snippet": "Opens Dec 18, 2026"}]})
appmod.urllib.request.urlopen = fake_serper
r = c.post("/api/live/search", json={"query": "avengers doomsday release date"}, headers=H)
check("search gives dated results", r.status_code == 200 and "Dec 18, 2026" in r.get_json()["output"] and "Nov 2026" in r.get_json()["output"], r.data)
check("search uses serper with the key", seen["serper"][0].startswith("https://google.serper.dev") and seen["serper"][1] == "sk")
check("empty search refused", c.post("/api/live/search", json={"query": " "}, headers=H).status_code == 400)
ctx = appmod._live_context([{"role": "system", "content": "s"}, {"role": "user", "content": "build me a lawn chair"}, {"role": "assistant", "content": "Done - it is a 3D chair."},
                            {"role": "user", "content": [{"type": "text", "text": "make it red"}]}], [{"content": "Prefers short answers"}])
check("live context has recent chat and memory", "build me a lawn chair" in ctx and "3D chair" in ctx and "make it red" in ctx and "Prefers short answers" in ctx and "(system)" not in ctx, ctx)
check("live context is empty-safe", appmod._live_context([], []) == "")
print("%d passed, %d failed" % (ok, fail)); sys.exit(1 if fail else 0)
