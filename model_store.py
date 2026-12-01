"""3D models for B.E.T.A.'s previews (v7.4).

The SERVER downloads a .glb from an approved free site, makes it lighter for a phone (big textures are shrunk), keeps it for a while
and serves it back at /api/glb/<id>.glb. The phone then downloads one small file, once (the browser keeps it), instead of a big one
from a slow site, and the preview page never talks to anyone but this server.
"""
import hashlib
import io
import ipaddress
import json
import os
import socket
import struct
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

ALLOWED_HOSTS = (
    "threejs.org", "raw.githubusercontent.com", "github.com", "objects.githubusercontent.com", "media.githubusercontent.com",
    "modelviewer.dev", "poly.pizza", "static.poly.pizza", "cdn.jsdelivr.net", "kenney.nl",
)
MAX_DOWNLOAD = 40 * 1024 * 1024        # what we will fetch
MAX_SERVED = 14 * 1024 * 1024          # what a phone is asked to download after shrinking
MAX_TEXTURE = 1024                     # longest side of any texture after shrinking
KEEP_FILES = 40
KEEP_BYTES = 200 * 1024 * 1024
UNSUPPORTED = ("KHR_draco_mesh_compression", "EXT_meshopt_compression", "KHR_texture_basisu")

_DIR = os.path.join(tempfile.gettempdir(), "beta_models")
_lock = threading.Lock()


class ModelError(Exception):
    pass


# ---- safe downloading -------------------------------------------------------------------------------------------------------------

def _host_ok(host):
    host = (host or "").lower().rstrip(".")
    return any(host == h or host.endswith("." + h) for h in ALLOWED_HOSTS)


def _public_ip(host):
    try:
        infos = socket.getaddrinfo(host, 443, proto=socket.IPPROTO_TCP)
    except OSError as e:
        print("[models] DNS lookup failed for %s: %s" % (host, e), flush=True)
        raise ModelError("Couldn't look up %s (%s)." % (host, str(e)[:100]))
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            raise ModelError("That address isn't allowed.")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def _check_url(url):
    p = urllib.parse.urlparse(url)
    if p.scheme != "https" or not p.hostname or p.username or p.port not in (None, 443):
        raise ModelError("Only plain https links are allowed.")
    if not _host_ok(p.hostname):
        raise ModelError("I only download models from approved free sites (%s)." % ", ".join(ALLOWED_HOSTS))
    _public_ip(p.hostname)


def download(url):
    opener = urllib.request.build_opener(_NoRedirect)
    for _ in range(5):
        _check_url(url)
        req = urllib.request.Request(url, headers={"User-Agent": "BETA-model-import/1.0", "Accept": "*/*"})
        try:
            r = opener.open(req, timeout=40)
        except urllib.error.HTTPError as e:
            if e.code in (301, 302, 303, 307, 308) and e.headers.get("Location"):
                url = urllib.parse.urljoin(url, e.headers["Location"])
                continue
            raise ModelError("That site answered with error %d." % e.code)
        except (urllib.error.URLError, socket.timeout, OSError) as e:
            why = str(getattr(e, "reason", None) or e)[:140]
            print("[models] download failed for %s: %s" % (url, why), flush=True)
            raise ModelError("Couldn't reach that site (%s)." % why)
        with r:
            chunks, total = [], 0
            while True:
                b = r.read(256 * 1024)
                if not b:
                    break
                total += len(b)
                if total > MAX_DOWNLOAD:
                    raise ModelError("That file is too big (over %d MB)." % (MAX_DOWNLOAD // 1048576))
                chunks.append(b)
            return b"".join(chunks)
    raise ModelError("Too many redirects.")


# ---- reading and shrinking a .glb -------------------------------------------------------------------------------------------------

def parse_glb(data):
    if len(data) < 20 or data[:4] != b"glTF":
        raise ModelError("That isn't a .glb file (a binary glTF). Look for a link ending in .glb.")
    version, length = struct.unpack_from("<II", data, 4)
    if version != 2:
        raise ModelError("Only glTF 2.0 .glb files are supported.")
    pos, js, binary = 12, None, b""
    while pos + 8 <= min(length, len(data)):
        clen, ctype = struct.unpack_from("<II", data, pos)
        body = data[pos + 8: pos + 8 + clen]
        if ctype == 0x4E4F534A:
            js = json.loads(body.decode("utf-8"))
        elif ctype == 0x004E4942 and not binary:
            binary = bytes(body)
        pos += 8 + clen
    if js is None:
        raise ModelError("That .glb has no model data.")
    need = set(js.get("extensionsRequired", [])) | set(js.get("extensionsUsed", []))
    bad = [x for x in UNSUPPORTED if x in need]
    if bad:
        raise ModelError("That model uses compression (%s) that my loader can't open. Try another model." % bad[0])
    return js, binary


def build_glb(js, binary):
    jb = json.dumps(js, separators=(",", ":")).encode("utf-8")
    jb += b" " * (-len(jb) % 4)
    binary += b"\0" * (-len(binary) % 4)
    total = 12 + 8 + len(jb) + (8 + len(binary) if binary else 0)
    out = struct.pack("<4sII", b"glTF", 2, total) + struct.pack("<II", len(jb), 0x4E4F534A) + jb
    if binary:
        out += struct.pack("<II", len(binary), 0x004E4942) + binary
    return out


def _shrink_image(raw, mime):
    from PIL import Image
    im = Image.open(io.BytesIO(raw))
    im.load()
    w, h = im.size
    big = max(w, h) > MAX_TEXTURE
    if not big and len(raw) < 400_000:
        return raw, mime
    if big:
        s = MAX_TEXTURE / float(max(w, h))
        im = im.resize((max(1, int(w * s)), max(1, int(h * s))), Image.LANCZOS)
    has_alpha = im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info)
    out = io.BytesIO()
    if has_alpha:
        im.convert("RGBA").save(out, "PNG", optimize=True)
        new, nmime = out.getvalue(), "image/png"
    else:
        im.convert("RGB").save(out, "JPEG", quality=84, optimize=True, progressive=True)
        new, nmime = out.getvalue(), "image/jpeg"
    return (new, nmime) if len(new) < len(raw) else (raw, mime)


def optimize(data):
    """Return (smaller glb bytes, info dict)."""
    js, binary = parse_glb(data)
    views = js.get("bufferViews", [])
    replaced = {}
    for img in js.get("images", []):
        bv = img.get("bufferView")
        if bv is None:
            continue
        v = views[bv]
        raw = binary[v.get("byteOffset", 0): v.get("byteOffset", 0) + v["byteLength"]]
        try:
            new, mime = _shrink_image(raw, img.get("mimeType", "image/png"))
        except Exception:
            continue
        if new is not raw:
            replaced[bv] = new
            img["mimeType"] = mime
    if replaced:
        out, offsets = bytearray(), []
        for i, v in enumerate(views):
            out += b"\0" * (-len(out) % 4)
            seg = replaced.get(i)
            if seg is None:
                seg = binary[v.get("byteOffset", 0): v.get("byteOffset", 0) + v["byteLength"]]
            v["byteOffset"] = len(out)
            v["byteLength"] = len(seg)
            out += seg
        binary = bytes(out)
        js["buffers"] = [{"byteLength": len(binary)}]
        result = build_glb(js, binary)
    else:
        result = data
    tris = 0
    acc = js.get("accessors", [])
    for m in js.get("meshes", []):
        for pr in m.get("primitives", []):
            if pr.get("mode", 4) != 4:
                continue
            if "indices" in pr:
                tris += acc[pr["indices"]]["count"] // 3
            elif "POSITION" in pr.get("attributes", {}):
                tris += acc[pr["attributes"]["POSITION"]]["count"] // 3
    names = [a.get("name") or "animation %d" % i for i, a in enumerate(js.get("animations", []))]
    info = {"triangles": tris, "animations": names, "skinned": bool(js.get("skins")),
            "morph": any("targets" in p for m in js.get("meshes", []) for p in m.get("primitives", [])),
            "bytes_before": len(data), "bytes_after": len(result)}
    return result, info


# ---- keeping them ------------------------------------------------------------------------------------------------------------------

def _path(mid):
    return os.path.join(_DIR, mid + ".glb")


def _trim():
    try:
        files = sorted(((os.path.getmtime(os.path.join(_DIR, f)), os.path.join(_DIR, f)) for f in os.listdir(_DIR) if f.endswith(".glb")))
    except OSError:
        return
    total = sum(os.path.getsize(p) for _, p in files)
    while files and (len(files) > KEEP_FILES or total > KEEP_BYTES):
        _, p = files.pop(0)
        try:
            total -= os.path.getsize(p)
            os.remove(p)
        except OSError:
            pass


def import_url(url):
    """Download, shrink and keep a model. Returns an info dict with 'id'."""
    data = download(url.strip())
    glb, info = optimize(data)
    if len(glb) > MAX_SERVED:
        raise ModelError("That model is %.0f MB even after shrinking, too heavy for a phone. Pick a lighter one." % (len(glb) / 1048576.0))
    mid = hashlib.sha256(glb).hexdigest()[:24]
    with _lock:
        os.makedirs(_DIR, exist_ok=True)
        p = _path(mid)
        if not os.path.exists(p):
            with open(p, "wb") as f:
                f.write(glb)
        else:
            os.utime(p, None)
        _trim()
    info["id"] = mid
    info["name"] = os.path.basename(urllib.parse.urlparse(url).path) or "model.glb"
    return info


def get(mid):
    if not mid or len(mid) != 24 or any(c not in "0123456789abcdef" for c in mid):
        return None
    try:
        with open(_path(mid), "rb") as f:
            return f.read()
    except OSError:
        return None


# ---- the small helper script every 3D preview with a model gets (inserted by the server, the model never writes it) ---------------------
BETA3D_JS = r"""<script>window.Beta3D=(function(){
function note(msg){try{var b=document.getElementById('beta3d-err');if(!b){b=document.createElement('div');b.id='beta3d-err';b.style.cssText='position:fixed;left:6px;right:6px;top:6px;z-index:99999;background:#7a1020;color:#fff;font:12px/1.4 monospace;padding:8px 10px;border-radius:8px;white-space:pre-wrap;max-height:40vh;overflow:auto';(document.body||document.documentElement).appendChild(b)}b.textContent+=(b.textContent?'\n':'')+msg}catch(e){}}
window.addEventListener('error',function(e){note('Script error: '+(e.message||'unknown')+(e.lineno?' (line '+e.lineno+')':''))});
window.addEventListener('unhandledrejection',function(e){note('Problem: '+((e.reason&&e.reason.message)||e.reason||'unknown'))});
function fit(root,camera,controls){var b=new THREE.Box3().setFromObject(root),s=b.getSize(new THREE.Vector3()),c=b.getCenter(new THREE.Vector3()),r=Math.max(s.x,s.y,s.z)||1,d=r*1.9;
camera.position.set(c.x+d*0.55,c.y+d*0.3,c.z+d);camera.near=r/100;camera.far=r*100;camera.updateProjectionMatrix();camera.lookAt(c);
if(controls&&controls.target){controls.target.copy(c);controls.update()}return{center:c,size:s,radius:r}}
function toon(root,tones){tones=tones||4;var d=new Uint8Array(tones);for(var i=0;i<tones;i++)d[i]=Math.round(255*(0.3+0.7*i/(tones-1)));
var g=new THREE.DataTexture(d,tones,1,THREE.LuminanceFormat);g.minFilter=g.magFilter=THREE.NearestFilter;g.needsUpdate=true;
root.traverse(function(o){if(!o.isMesh||o.userData.beta_outline)return;var many=Array.isArray(o.material),list=many?o.material:[o.material];
var out=list.map(function(m){var n=new THREE.MeshToonMaterial({color:m.color?m.color.clone():0xffffff,map:m.map||null,gradientMap:g,transparent:m.transparent,opacity:m.opacity,side:m.side,alphaTest:m.alphaTest||0,skinning:!!o.isSkinnedMesh,morphTargets:!!m.morphTargets,morphNormals:!!m.morphNormals});
if(m.emissive){n.emissive=m.emissive.clone();n.emissiveMap=m.emissiveMap||null;n.emissiveIntensity=m.emissiveIntensity}return n});o.material=many?out:out[0]})}
function outline(root,thick,color){var list=[];root.traverse(function(o){if(o.isMesh&&!o.isSkinnedMesh&&!o.userData.beta_outline)list.push(o)});
list.forEach(function(o){var m=new THREE.MeshBasicMaterial({color:color||0x15101f,side:THREE.BackSide});
m.onBeforeCompile=function(s){s.uniforms.betaThick={value:thick||0.02};s.vertexShader='uniform float betaThick;\n'+s.vertexShader.replace('#include <begin_vertex>','vec3 transformed=position+normalize(normal)*betaThick;')};
var ol=new THREE.Mesh(o.geometry,m);ol.userData.beta_outline=true;o.add(ol)})}
function shadows(root){root.traverse(function(o){if(o.isMesh&&!o.userData.beta_outline){o.castShadow=true;o.receiveShadow=true}})}
function ensureLoader(cb,bad){if(window.THREE&&THREE.GLTFLoader)return cb();if(!window.THREE)return bad(new Error('Three.js did not load'));
var sc=document.createElement('script');sc.src='https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/loaders/GLTFLoader.js';
sc.onload=function(){THREE.GLTFLoader?cb():bad(new Error('The 3D model loader did not load'))};sc.onerror=function(){bad(new Error('The 3D model loader did not load'))};document.head.appendChild(sc)}
function getBuf(url){return new Promise(function(ok,bad){var m=/\/api\/glb\/([0-9a-f]{24})\.glb/.exec(url),emb=window.__BETA_GLB&&m&&window.__BETA_GLB[m[1]];
if(emb){try{var bin=atob(emb),n=bin.length,u=new Uint8Array(n);for(var i=0;i<n;i++)u[i]=bin.charCodeAt(i);return ok(u.buffer)}catch(e){return bad(new Error('The model stored inside this page could not be decoded'))}}
fetch(url).then(function(r){if(!r.ok)throw new Error('the server answered HTTP '+r.status+(r.status==404?' (that model is no longer stored; ask for it to be imported again)':''));return r.arrayBuffer()}).then(ok,function(e){bad(new Error('Could not download the model: '+((e&&e.message)||e)))})})}
function load(url,scene,opts){opts=opts||{};return new Promise(function(ok,fail){
function bad(er){note(er.message||String(er));fail(er)}
ensureLoader(function(){getBuf(url).then(function(buf){
try{new THREE.GLTFLoader().parse(buf,'',function(g){try{var root=g.scene;scene.add(root);shadows(root);if(opts.toon)toon(root,opts.tones);
var mixer=g.animations&&g.animations.length?new THREE.AnimationMixer(root):null,acts={},cur=null;
(g.animations||[]).forEach(function(c){acts[c.name]=mixer.clipAction(c)});
function play(name,fade){var a=acts[name]||acts[Object.keys(acts)[0]];if(!a)return null;fade=fade==null?0.3:fade;if(cur&&cur!==a)cur.fadeOut(fade);a.reset().fadeIn(fade).play();cur=a;return a}
var fr=fit(root,{position:new THREE.Vector3(),lookAt:function(){},updateProjectionMatrix:function(){}},null);
if(opts.outline)outline(root,fr.radius*0.012);
ok({root:root,mixer:mixer,names:Object.keys(acts),play:play,update:function(dt){if(mixer)mixer.update(dt)},fit:function(cam,ctl){return fit(root,cam,ctl)},radius:fr.radius})}catch(e){bad(new Error('Model loaded but could not be set up: '+e.message))}},
function(e){bad(new Error('Model file could not be read: '+((e&&e.message)||e)))})}catch(e){bad(new Error('Model file could not be read: '+e.message))}},bad)},bad)})}
return{load:load,fit:fit,toon:toon,outline:outline,shadows:shadows,note:note}})();</script>"""
