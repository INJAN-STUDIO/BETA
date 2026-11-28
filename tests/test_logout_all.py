"""Log out everywhere: one logout locks the account on every device until the password is typed again."""
import os, sys, tempfile, time
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT); sys.path.append(os.path.join(HERE, "stubs"))
os.environ.update({"BETA_PASSWORD": "pw-owner-1", "SECRET_KEY": "k"}); os.environ.pop("SUPABASE_URL", None)
import storage; storage.STORE = storage.FileStore(tempfile.mkdtemp())
import app as appmod, accounts
ok = fail = 0
def check(name, cond, extra=""):
    global ok, fail
    if cond: ok += 1
    else: fail += 1
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else "  -> " + str(extra)))
appmod.LOGIN_FAIL_DELAY = 0
H = {"X-Requested-With": "beta"}
mine, friends_phone, other = appmod.app.test_client(), appmod.app.test_client(), appmod.app.test_client()
def me(c): return c.get("/api/me").get_json() or {}
for c in (mine, friends_phone):
    r = c.post("/api/login", json={"password": "pw-owner-1"}, headers=H); check("login ok", r.status_code == 200, r.data)
check("both devices are in", me(mine).get("user") and me(friends_phone).get("user"), (me(mine), me(friends_phone)))
check("a device that never logged in is not", not me(other).get("user"))
time.sleep(0.05)
r = friends_phone.post("/api/logout-all", headers=H); check("logout-all answers ok", r.status_code == 200, r.data)
check("the phone that pressed it is out", not me(friends_phone).get("user"))
check("MY phone is locked too", not me(mine).get("user"), me(mine))
check("old cookie also refused by a data route", mine.get("/api/state").status_code == 401)
r = mine.post("/api/login", json={"password": "pw-owner-1"}, headers=H); check("typing the password again works", r.status_code == 200)
check("...and then my phone is back in", bool(me(mine).get("user")))
check("the friend's phone is still locked", not me(friends_phone).get("user"))
# a plain logout only affects one device
friends_phone.post("/api/login", json={"password": "pw-owner-1"}, headers=H)
mine.post("/api/logout", headers=H)
check("plain Lock only logs out that device", bool(me(friends_phone).get("user")) and not me(mine).get("user"))
print("%d passed, %d failed" % (ok, fail))

# ---- notifications are open to friend accounts, and each account keeps its own phones ----
H = {"X-Requested-With": "beta"}
owner_c, friend_c = appmod.app.test_client(), appmod.app.test_client()
owner_c.post("/api/login", json={"password": "pw-owner-1"}, headers=H)
code = owner_c.post("/api/admin/invite", json={}, headers=H).get_json()["code"]
r = friend_c.post("/api/join", json={"code": code, "name": "Ada", "password": "friend-pass-9"}, headers=H)
check("friend joined", r.status_code == 200, r.data)
tok = "t" * 40
r = friend_c.post("/api/fcm/register", json={"token": tok}, headers=H); check("friend can register a phone for notifications", r.status_code == 200, (r.status_code, r.data))
r = friend_c.get("/api/notify/info"); check("friend sees their own phone count", r.get_json().get("fcm_phones") == 1, r.data)
check("the owner's list is untouched", owner_c.get("/api/notify/info").get_json().get("fcm_phones") == 0)
owner_c.post("/api/fcm/register", json={"token": tok}, headers=H)       # same phone, now logged in as the owner
check("a phone follows the last account that registered it", owner_c.get("/api/notify/info").get_json().get("fcm_phones") == 1 and friend_c.get("/api/notify/info").get_json().get("fcm_phones") == 0)
check("friend still cannot touch owner-only settings", friend_c.post("/api/notify/ntfy", json={"on": True}, headers=H).status_code in (403, 503) and friend_c.post("/api/admin/invite", json={}, headers=H).status_code == 403)
print("%d passed, %d failed" % (ok, fail))
