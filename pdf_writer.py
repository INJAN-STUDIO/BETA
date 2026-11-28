"""
A small, dependency-free PDF maker for B.E.T.A.'s write_file (so a .pdf can be made without installing anything).

Text only, on A4 pages, in Helvetica: "# " / "## " / "### " lines become headings, "- " / "* " lines become bullets,
"1. " lines keep their numbers, blank lines are paragraph gaps, long lines wrap, and pages break by themselves.
Characters outside Windows-1252 (Latin letters, accents, curly quotes, dashes, bullets) are shown as "?".
"""
import re

PAGE_W, PAGE_H = 595, 842
MARGIN = 56
_W = (  # Helvetica widths for characters 32..126, in 1/1000 of the font size
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
    1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
    333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
    556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584)


def _clean(text):
    text = str(text or "").replace("\t", "    ")
    return text.encode("cp1252", "replace").decode("cp1252")


def _width(s, size, bold):
    total = 0
    for ch in s:
        o = ord(ch)
        total += _W[o - 32] if 32 <= o <= 126 else 556
    return total * size / 1000.0 * (1.07 if bold else 1.0)


def _wrap(text, size, bold, max_w):
    words, lines, cur = text.split(" "), [], ""
    for w in words:
        trial = (cur + " " + w) if cur else w
        if _width(trial, size, bold) <= max_w:
            cur = trial
            continue
        if cur:
            lines.append(cur)
            cur = ""
        while _width(w, size, bold) > max_w and len(w) > 1:        # a single very long word: break it
            k = len(w)
            while k > 1 and _width(w[:k], size, bold) > max_w:
                k -= 1
            lines.append(w[:k])
            w = w[k:]
        cur = w
    lines.append(cur)
    return lines


def _esc(s):
    return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def build_pdf(text, title=""):
    """The PDF file (bytes) for `text`."""
    pages, ops, y = [], [], PAGE_H - MARGIN

    def new_page():
        nonlocal ops, y
        if ops:
            pages.append(ops)
        ops, y = [], PAGE_H - MARGIN

    def put(line, x, size, bold):
        nonlocal y
        font = "F2" if bold else "F1"
        ops.append("BT /%s %.1f Tf %.1f %.1f Td (%s) Tj ET" % (font, size, x, y, _esc(line)))

    def emit(text_line, size, bold=False, indent=0, bullet=None, gap_before=0, gap_after=0):
        nonlocal y
        lead = size * 1.38
        lines = _wrap(text_line, size, bold, PAGE_W - 2 * MARGIN - indent)
        y -= gap_before
        for i, ln in enumerate(lines):
            if y - lead < MARGIN:
                new_page()
            y -= lead
            if i == 0 and bullet:
                put(bullet, MARGIN + max(0, indent - 14), size, bold)
            put(ln, MARGIN + indent, size, bold)
        y -= gap_after

    for raw in _clean(text).splitlines():
        line = raw.rstrip()
        if not line.strip():
            y -= 7
            continue
        m = re.match(r"^(#{1,3})\s+(.*)$", line)
        if m:
            lvl = len(m.group(1))
            emit(m.group(2).strip(), {1: 20, 2: 16, 3: 13}[lvl], bold=True, gap_before=8 if lvl > 1 else 4, gap_after=3)
        elif re.match(r"^\s*[-*]\s+", line):
            emit(re.sub(r"^\s*[-*]\s+", "", line), 11, indent=22, bullet="-")
        elif re.match(r"^\s*\d+[.)]\s+", line):
            mm = re.match(r"^\s*(\d+[.)])\s+(.*)$", line)
            emit(mm.group(2), 11, indent=26, bullet=mm.group(1))
        else:
            emit(line.strip(), 11)
    new_page()
    if not pages:
        pages.append([])

    objs = []          # object bodies, numbered from 1
    objs.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    kids = " ".join("%d 0 R" % (5 + 2 * i) for i in range(len(pages)))
    objs.append(("<< /Type /Pages /Kids [%s] /Count %d >>" % (kids, len(pages))).encode())
    objs.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
    objs.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>")
    for i, p in enumerate(pages):
        page_no, content_no = 5 + 2 * i, 6 + 2 * i
        objs.append(("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %d %d] /Contents %d 0 R "
                     "/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> >>" % (PAGE_W, PAGE_H, content_no)).encode())
        stream = "\n".join(p).encode("cp1252", "replace")
        objs.append(b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream")

    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = []
    for n, body in enumerate(objs, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % n + body + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)
    for off in offsets:
        out += b"%010d 00000 n \n" % off
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)
    return bytes(out)
