"""
B.E.T.A. - read-aloud with Microsoft Edge's neural voices (Brian), the same engine ALPHA uses.

The text goes through ALPHA's TTS cleaner first, so Brian never reads out web addresses, code, table pipes or
markdown symbols. Audio is made on the server and sent to the phone as one MP3, so it doesn't depend on the
phone having any text-to-speech voices installed (the browser's built-in speech was the unreliable part).

edge-tts talks to Microsoft's public speech service (the same one Edge's "read aloud" uses). It's unofficial and
free; if Microsoft changes it, `pip install -U edge-tts` usually fixes it.
"""

import asyncio
import hashlib
import os
import re
import threading
from collections import OrderedDict

from text_cleaner import clean_text_for_tts, replace_tables_for_tts

VOICE = os.environ.get("BETA_TTS_VOICE", "en-US-BrianNeural")
DEFAULT_VOICE = VOICE                       # Brian, until a person picks another voice in the menu

# The voices people can choose from (Microsoft Edge neural voices). Only ids on this list are ever sent to the speech service.
VOICE_LIST = [
    {"id": "en-US-BrianNeural",       "name": "Brian",       "gender": "male",   "accent": "American"},
    {"id": "en-US-GuyNeural",         "name": "Guy",         "gender": "male",   "accent": "American"},
    {"id": "en-US-AndrewNeural",      "name": "Andrew",      "gender": "male",   "accent": "American"},
    {"id": "en-US-ChristopherNeural", "name": "Christopher", "gender": "male",   "accent": "American"},
    {"id": "en-US-RogerNeural",       "name": "Roger",       "gender": "male",   "accent": "American"},
    {"id": "en-GB-RyanNeural",        "name": "Ryan",        "gender": "male",   "accent": "British"},
    {"id": "en-GB-ThomasNeural",      "name": "Thomas",      "gender": "male",   "accent": "British"},
    {"id": "en-NG-AbeoNeural",        "name": "Abeo",        "gender": "male",   "accent": "Nigerian"},
    {"id": "en-US-AriaNeural",        "name": "Aria",        "gender": "female", "accent": "American"},
    {"id": "en-US-JennyNeural",       "name": "Jenny",       "gender": "female", "accent": "American"},
    {"id": "en-US-AvaNeural",         "name": "Ava",         "gender": "female", "accent": "American"},
    {"id": "en-US-EmmaNeural",        "name": "Emma",        "gender": "female", "accent": "American"},
    {"id": "en-US-MichelleNeural",    "name": "Michelle",    "gender": "female", "accent": "American"},
    {"id": "en-GB-SoniaNeural",       "name": "Sonia",       "gender": "female", "accent": "British"},
    {"id": "en-GB-LibbyNeural",       "name": "Libby",       "gender": "female", "accent": "British"},
    {"id": "en-NG-EzinneNeural",      "name": "Ezinne",      "gender": "female", "accent": "Nigerian"},
]
if not any(v["id"] == DEFAULT_VOICE for v in VOICE_LIST):          # a different default set through BETA_TTS_VOICE
    VOICE_LIST.insert(0, {"id": DEFAULT_VOICE, "name": DEFAULT_VOICE.split("-")[-1].replace("Neural", ""),
                          "gender": "male", "accent": "Default"})


def valid_voice(voice):
    return isinstance(voice, str) and any(v["id"] == voice for v in VOICE_LIST)
MAX_CHARS = 2500
CACHE_LIMIT = 64

_EMOJI = re.compile("[\U0001F300-\U0001FAFF\u2600-\u27BF\u2B00-\u2BFF\uFE0F\u200D]+")
_slots = threading.BoundedSemaphore(2)      # a free server shouldn't run many speech jobs at once
_cache = OrderedDict()
_cache_lock = threading.Lock()


class TTSError(Exception):
    pass


def prepare_text(text):
    """What actually gets spoken: cleaned of URLs/code/tables/markdown/emoji, capped at a sentence end."""
    t = clean_text_for_tts(text or "")
    t = _EMOJI.sub(" ", t)
    t = re.sub(r"\s+", " ", t).strip()
    if len(t) > MAX_CHARS:
        cut = t[:MAX_CHARS]
        end = max(cut.rfind(". "), cut.rfind("! "), cut.rfind("? "))
        t = cut[: end + 1] if end > MAX_CHARS * 0.5 else cut
    return t


async def _stream(text, voice):
    import edge_tts                                   # imported late so the rest of the app runs without it
    communicate = edge_tts.Communicate(text, voice)
    audio = bytearray()
    async for chunk in communicate.stream():
        if chunk.get("type") == "audio":
            audio.extend(chunk["data"])
    return bytes(audio)


# ---- natural pauses -------------------------------------------------------------------------------------------------------
# Edge's voice runs on through colons, semicolons, dashes, line breaks and paragraphs. So the text is cut into pieces at
# those places, each piece is spoken on its own, and a short stretch of silence is put between them (like a person breathing).
PAUSE_PARA = 750        # blank line between paragraphs / sections
PAUSE_LINE = 420        # new line: a heading, a list item
PAUSE_MARK = 320        # after a colon, semicolon, long dash or ellipsis
PAUSE_SENT = 260        # between sentences (voice-overs only; the voice already pauses a little by itself)
MAX_PIECES = 24
_FINE_SPLIT = re.compile(r"(?<=[:;])\s+|\s+[\u2014\u2013]\s+|\s+--\s+|(?<=\.\.\.)\s+|\u2026\s*")
_SENT_SPLIT = re.compile(r"(?<=[.!?])\s+")
# One silent MP3 frame: MPEG-2 Layer III, 24 kHz, 48 kbit/s, mono (the format Edge sends) = 144 bytes = 24 ms
_SILENT_FRAME = bytes([0xFF, 0xF3, 0x64, 0xC4]) + bytes(140)


def silence(ms):
    return _SILENT_FRAME * max(0, int(round(ms / 24.0)))


def _clean_piece(t):
    t = re.sub(r"(?<=\d):(?=\d)", "\x01", t or "")           # keep the colon in times like 10:30 (the cleaner drops colons)
    t = clean_text_for_tts(t).replace("\x01", ":")
    t = _EMOJI.sub(" ", t)
    return re.sub(r"\s+", " ", t).strip()


def plan(text, sentences=False, fine=True):
    """The text as [(words to say, silence after in ms), ...]. `sentences` also cuts at every sentence end (voice-overs)."""
    text = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"(```|~~~)[\s\S]*?(\1|$)", " ", text)          # code blocks are never read out
    text = replace_tables_for_tts(text)                          # a table needs its neighbouring lines to be recognised
    blocks = [b for b in re.split(r"\n[ \t]*\n+", text) if b.strip()]
    pieces = []
    for bi, block in enumerate(blocks):
        lines = [l for l in block.split("\n") if l.strip()]
        for li, line in enumerate(lines):
            subs = [(line, 0)]
            if fine:
                subs = [(x, PAUSE_MARK) for x in _FINE_SPLIT.split(line) if x and x.strip()]
            if sentences:
                more = []
                for x, p in subs:
                    ss = [y for y in _SENT_SPLIT.split(x) if y.strip()]
                    for k, y in enumerate(ss):
                        more.append((y, p if k == len(ss) - 1 else PAUSE_SENT))
                subs = more
            for si, (x, p) in enumerate(subs):
                last_sub = si == len(subs) - 1
                if last_sub:
                    if li < len(lines) - 1:
                        p = PAUSE_LINE
                    elif bi < len(blocks) - 1:
                        p = PAUSE_PARA
                    else:
                        p = 0
                cleaned = _clean_piece(x)
                if not cleaned:
                    if pieces and last_sub:
                        pieces[-1][1] = max(pieces[-1][1], p)
                    continue
                pieces.append([cleaned, p])
    if pieces:
        pieces[-1][1] = 0
    if len(pieces) > MAX_PIECES and fine:             # too many cuts: drop the colon / dash ones first
        return plan(text, sentences=sentences, fine=False)
    return _merge(pieces) if len(pieces) > MAX_PIECES else _cap([tuple(p) for p in pieces])


def _merge(pieces):
    pieces = [list(p) for p in pieces]
    while len(pieces) > MAX_PIECES:                   # join the two neighbours with the shortest pause between them
        i = min(range(len(pieces) - 1), key=lambda k: pieces[k][1])
        pieces[i] = [pieces[i][0] + " " + pieces[i + 1][0], pieces[i + 1][1]]
        del pieces[i + 1]
    return _cap([tuple(p) for p in pieces])


def _cap(pieces):
    out, total = [], 0
    for t, p in pieces:
        room = MAX_CHARS - total
        if room <= 0:
            break
        if len(t) > room:
            cut = t[:room]
            end = max(cut.rfind(". "), cut.rfind("! "), cut.rfind("? "))
            t = cut[: end + 1] if end > room * 0.5 else cut
            out.append((t, 0))
            break
        out.append((t, p))
        total += len(t)
    if out:
        out[-1] = (out[-1][0], 0)
    return out


def synthesize(text, voice=None, timeout=45):
    """MP3 bytes for `text`, with natural pauses. Raises TTSError with a message that is safe to show."""
    pieces = plan(text)
    if not pieces:
        raise TTSError("There's nothing to read aloud in that message.")
    voice = voice or VOICE
    if len(pieces) == 1:
        return synth_piece(pieces[0][0], voice, timeout)
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=2) as ex:
        clips = list(ex.map(lambda p: synth_piece(p[0], voice, timeout), pieces))
    return b"".join(c + silence(p[1]) for c, p in zip(clips, pieces))


def synth_piece(spoken, voice=None, timeout=45):
    """MP3 bytes for one already-cleaned piece of text (cached)."""
    voice = voice or VOICE
    key = hashlib.sha1((voice + "\n" + spoken).encode("utf-8")).hexdigest()
    with _cache_lock:
        if key in _cache:
            _cache.move_to_end(key)
            return _cache[key]
    if not _slots.acquire(timeout=20):
        raise TTSError("The voice is busy reading something else - try again in a moment.")
    try:
        loop = asyncio.new_event_loop()
        try:
            data = loop.run_until_complete(asyncio.wait_for(_stream(spoken, voice), timeout))
        finally:
            loop.close()
    except ImportError:
        raise TTSError("The voice engine (edge-tts) isn't installed on the server.")
    except asyncio.TimeoutError:
        raise TTSError("The voice took too long to answer. Try again.")
    except Exception as e:
        raise TTSError("The voice service couldn't be reached (%s)." % type(e).__name__)
    finally:
        _slots.release()
    if not data:
        raise TTSError("The voice service sent back no audio. Try again.")
    with _cache_lock:
        _cache[key] = data
        while len(_cache) > CACHE_LIMIT:
            _cache.popitem(last=False)
    return data
