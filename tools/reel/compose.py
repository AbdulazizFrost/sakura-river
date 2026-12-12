"""
Builds the vertical reel: the game on top, its own source code being "typed" below.

    python tools/reel/compose.py <capture_dir> [out_dir]

<capture_dir> is what tools/reel/capture.js wrote: frames/*.jpg, meta.json and audio.wav.
Writes <out_dir>/reel.mp4 (1080x1920, 30 fps, H.264 + AAC) and <out_dir>/cover.jpg.
"""
import json
import os
import re
import subprocess
import sys
from multiprocessing import Pool

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
W, H = 1080, 1920
GAME_H = 1170                        # the game fills the top 1080 x 1170
PAGE = (7, 8, 11)
FONT = "C:/Windows/Fonts/consola.ttf"
FONT_B = "C:/Windows/Fonts/consolab.ttf"

# first visible line (1-based) of the excerpt typed during each shot
EXCERPT = {
    "world/flora.js": 24,           # the leaning riverside cherry that builds the tunnel
    "world/water.js": 110,          # water shader: hull wake, petals on the surface
    "world/boatmanRig.js": 296,     # pole constraints and arm IK
    "world/boat.js": 483,           # boat motion driven by the pole
    "world/chunks.js": 241,         # planting the blossom tunnel along the banks
}
LINES_PER_S = 22.0
CUR_ROW = 9                          # the line being typed sits on this row of the editor

C = dict(default=(190, 197, 210), kw=(198, 120, 221), str=(152, 195, 121), num=(209, 154, 102),
         com=(98, 106, 120), op=(150, 160, 175), fn=(97, 175, 239), defn=(229, 192, 123), bi=(86, 182, 194))
KW = set("""break case catch class const continue debugger default delete do else export extends finally for
function if import in instanceof let new of return super switch this throw try typeof var void while with yield
async await static get set from as null undefined true false
uniform varying attribute precision highp mediump lowp float int bool vec2 vec3 vec4 mat2 mat3 mat4 sampler2D
samplerCube discard inout out""".split())
BUILTIN = set("""Math THREE Float32Array Uint8Array Uint16Array Uint32Array Int32Array Array Object JSON Number String
Boolean Map Set Promise window document console performance gl_FragColor gl_Position gl_FragCoord Infinity NaN""".split())
TOK = re.compile(r"""
 (?P<com>//.*)
|(?P<bcs>/\*)
|(?P<str>'(?:\\.|[^'\\])*'?|"(?:\\.|[^"\\])*"?)
|(?P<num>\b0x[0-9a-fA-F]+\b|\b\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+)
|(?P<id>[A-Za-z_$][\w$]*)
|(?P<op>[-+*/%=<>!&|^~?:.,;()\[\]{}`])
|(?P<ws>\s+)
|(?P<other>.)
""", re.X)


def highlight(src):
    """Colour runs per line for JavaScript with GLSL inside template strings."""
    lines = src.replace("\t", "  ").split("\n")
    runs, in_bc = [], False
    for line in lines:
        cols, i = [], 0
        while i < len(line):
            if in_bc:
                j = line.find("*/", i)
                if j < 0:
                    j = len(line)
                else:
                    j += 2
                    in_bc = False
                cols.append((i, j, C["com"]))
                i = j
                continue
            m = TOK.match(line, i)
            kind, s, j = m.lastgroup, m.group(), m.end()
            if kind == "bcs":
                in_bc = True
                cols.append((i, j, C["com"]))
            elif kind == "id":
                rest = line[j:].lstrip()
                if s in KW:
                    c = C["kw"]
                elif s in BUILTIN:
                    c = C["bi"]
                elif rest.startswith("("):
                    c = C["defn"] if re.match(r"\s*" + re.escape(s) + r"\(.*\)\s*\{\s*$", line) else C["fn"]
                elif s.isupper() and len(s) > 1:
                    c = C["bi"]
                elif s[0].isupper():
                    c = C["defn"]
                else:
                    c = C["default"]
                cols.append((i, j, c))
            elif kind != "ws":
                cols.append((i, j, C.get(kind, C["default"]) if kind != "other" else C["default"]))
            i = j
        runs.append(cols)
    return lines, runs


G = {}


def init(meta_path, cap_dir):
    G["meta"] = json.load(open(meta_path))
    G["cap"] = cap_dir
    G["code"] = {}
    for seg in G["meta"]["segments"]:
        f = seg["file"]
        if f not in G["code"]:
            G["code"][f] = highlight(open(os.path.join(ROOT, "js", f), encoding="utf-8").read())
    G["f_code"] = ImageFont.truetype(FONT, 21)
    G["f_tab"] = ImageFont.truetype(FONT, 19)
    G["f_info"] = ImageFont.truetype(FONT, 19)
    G["f_js"] = ImageFont.truetype(FONT_B, 11)
    # footage melts into the page at its lower edge
    a = (np.linspace(0, 1, 70) ** 1.6 * 235).astype(np.uint8)
    ov = np.zeros((70, W, 4), np.uint8)
    ov[..., :3] = PAGE
    ov[..., 3] = a[:, None]
    G["melt"] = Image.fromarray(ov, "RGBA")


def segment_at(k):
    for i, s in enumerate(G["meta"]["segments"]):
        if s["start"] <= k < s["start"] + s["frames"]:
            return i, s
    return len(G["meta"]["segments"]) - 1, G["meta"]["segments"][-1]


def draw_ui(img, k):
    meta = G["meta"]
    fps, nf = meta["fps"], meta["frames"]
    t = k / fps
    si, seg = segment_at(k)
    tl = (k - seg["start"]) / fps
    d = ImageDraw.Draw(img)
    fi = G["f_info"]
    name = os.path.basename(seg["file"])

    # status line under the game
    yi = GAME_H + 24
    d.text((26, yi), name, font=fi, fill=(200, 205, 215), anchor="lm")
    x = 26 + fi.getlength(name) + 22
    tris = meta["tris"][k] / 1e6
    info = f"frame {k + 1:04d}/{nf}   draws {meta['calls'][k]:3d}   tris {tris:4.2f}M   t {t:05.2f}s   {fps} fps"
    d.text((x, yi), info, font=fi, fill=(105, 113, 128), anchor="lm")
    blink = 1.0 if (t * 2) % 2 < 1.4 else 0.35
    d.ellipse((1030, yi - 6, 1042, yi + 6), fill=tuple(int(c * blink) for c in (235, 80, 70)))

    # editor window with one tab per file of the reel
    py0 = GAME_H + 50
    d.rounded_rectangle((12, py0, W - 12, H + 30), 14, fill=(14, 16, 22), outline=(32, 36, 46))
    d.rounded_rectangle((12, py0, W - 12, py0 + 46), 14, fill=(10, 12, 16))
    d.rectangle((12, py0 + 30, W - 12, py0 + 46), fill=(10, 12, 16))
    files = []
    for s in meta["segments"]:
        if s["file"] not in files:
            files.append(s["file"])
    tx = 13
    for f in files:
        nm = os.path.basename(f)
        tw = int(G["f_tab"].getlength(nm)) + 66
        active = f == seg["file"]
        if active:
            d.rectangle((tx, py0 + 1, tx + tw, py0 + 46), fill=(14, 16, 22))
            d.rectangle((tx, py0 + 1, tx + tw, py0 + 3), fill=(255, 140, 70))
        icon = (247, 223, 30) if active else (120, 110, 40)
        d.rectangle((tx + 14, py0 + 15, tx + 30, py0 + 31), fill=icon)
        d.text((tx + 29, py0 + 30), "JS", font=G["f_js"], fill=(20, 20, 20), anchor="rb")
        d.text((tx + 40, py0 + 24), nm, font=G["f_tab"], fill=(225, 228, 235) if active else (110, 116, 130), anchor="lm")
        tx += tw + 1
        d.line((tx - 1, py0 + 10, tx - 1, py0 + 38), fill=(32, 36, 46))

    lines, runs = G["code"][seg["file"]]
    f = G["f_code"]
    chw = f.getlength("M")
    lh = 29
    ly0 = py0 + 66
    nl = len(lines)
    pos = (EXCERPT[seg["file"]] - 1) + LINES_PER_S * tl
    top = int(pos)
    frac = pos - top
    cur = top + CUR_ROW
    gx = 84
    maxch = int((W - 44 - gx) / chw)
    for i in range(0, CUR_ROW + 2):
        ln = top + i
        if ln >= nl or ln > cur:
            break
        y = ly0 + i * lh - frac * lh
        if y < py0 + 50:
            continue
        if ln == cur:
            d.rectangle((13, y - 3, W - 14, y + lh - 5), fill=(24, 28, 38))
        d.text((gx - 16, y + 11), str(ln + 1), font=f, fill=(185, 190, 200) if ln == cur else (68, 75, 90), anchor="rm")
        lim = len(lines[ln]) if ln < cur else int(len(lines[ln]) * frac)
        lim = min(lim, maxch)
        for a, b, c in runs[ln]:
            if a >= lim:
                break
            d.text((gx + a * chw, y + 11), lines[ln][a:min(b, lim)], font=f, fill=c, anchor="lm")
        if ln == cur and (t * 2.2) % 1 < 0.6:
            cx = gx + lim * chw + 1
            d.rectangle((cx, y - 1, cx + 2, y + lh - 7), fill=(230, 232, 240))
    th = max(60, int((H - ly0) * 22 / nl))
    ty = ly0 + int((H - ly0 - th - 40) * min(top / max(nl - 12, 1), 1))
    d.rounded_rectangle((W - 24, ty, W - 18, ty + th), 3, fill=(48, 54, 68))


def game_frame(k):
    im = Image.open(os.path.join(G["cap"], "frames", f"{k:05d}.jpg")).convert("RGB")
    if im.size != (W, GAME_H):
        im = im.resize((W, GAME_H), Image.LANCZOS)
    return im


def render_frame(k):
    meta = G["meta"]
    img = Image.new("RGB", (W, H), PAGE)
    img.paste(game_frame(k), (0, 0))
    img.paste(G["melt"], (0, GAME_H - 70), G["melt"])
    draw_ui(img, k)
    t, dur = k / meta["fps"], meta["frames"] / meta["fps"]
    fade = min(1.0, (k + 1) / 8, (dur - t) / 0.45)
    if fade < 1:
        img = Image.fromarray((np.asarray(img, np.float32) * max(fade, 0) + 0.5).astype(np.uint8))
    return img.tobytes()


def make_cover(path, k):
    img = Image.new("RGB", (W, H), PAGE)
    y0 = (H - GAME_H) // 2
    img.paste(game_frame(k), (0, y0))
    for y, flip in ((y0, True), (y0 + GAME_H - 70, False)):
        m = G["melt"].transpose(Image.FLIP_TOP_BOTTOM) if flip else G["melt"]
        img.paste(m, (0, y), m)
    d = ImageDraw.Draw(img)
    f = ImageFont.truetype(FONT, 28)
    d.text((W / 2, y0 - 70), "$ python serve.py", font=f, fill=(120, 128, 142), anchor="mm")
    d.text((W / 2, y0 + GAME_H + 62), "S A K U R A", font=ImageFont.truetype(FONT_B, 46), fill=(255, 196, 206), anchor="mm")
    d.text((W / 2, y0 + GAME_H + 122), "a river journey written in code", font=f, fill=(170, 176, 190), anchor="mm")
    img.save(path, quality=95)


def loudnorm(src, dst, dur):
    """Two-pass EBU R128 normalisation to -16 LUFS with short fades."""
    af = f"afade=t=in:d=0.3,afade=t=out:st={dur - 0.6:.3f}:d=0.6"
    p = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", src, "-af",
                        af + ",loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json", "-f", "null", "-"],
                       capture_output=True, text=True)
    m = json.loads(p.stderr[p.stderr.rindex("{"):p.stderr.rindex("}") + 1])
    ln = (f"loudnorm=I=-16:TP=-1.5:LRA=11:measured_I={m['input_i']}:measured_TP={m['input_tp']}:"
          f"measured_LRA={m['input_lra']}:measured_thresh={m['input_thresh']}:offset={m['target_offset']}:linear=true")
    subprocess.run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", src, "-af", af + "," + ln,
                    "-ar", "48000", "-t", f"{dur:.3f}", dst], check=True)
    return float(m["input_i"])


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    cap = os.path.abspath(sys.argv[1])
    out = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else os.path.join(ROOT, "export")
    os.makedirs(out, exist_ok=True)
    meta_path = os.path.join(cap, "meta.json")
    meta = json.load(open(meta_path))
    fps, nf = meta["fps"], meta["frames"]
    dur = nf / fps

    if len(sys.argv) > 3 and sys.argv[3] == "--still":       # debug: one composed frame
        init(meta_path, cap)
        k = int(sys.argv[4])
        Image.frombytes("RGB", (W, H), render_frame(k)).save(os.path.join(out, f"still_{k:04d}.png"))
        return

    wav_in = os.path.join(cap, "audio.wav")
    wav = os.path.join(out, "soundtrack.wav")
    has_audio = os.path.exists(wav_in)
    if has_audio:
        print(f"audio: {loudnorm(wav_in, wav, dur):.1f} LUFS before normalising", flush=True)
    mp4 = os.path.join(out, "reel.mp4")
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
           "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(fps), "-i", "-"]
    if has_audio:
        cmd += ["-i", wav, "-map", "0:v", "-map", "1:a"]
    cmd += ["-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
            "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-maxrate", "16M", "-bufsize", "32M",
            "-profile:v", "high", "-level", "4.2",
            "-x264-params", "keyint=60:min-keyint=30:bframes=2:aq-mode=3:colorprim=bt709:transfer=bt709:colormatrix=bt709",
            "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"]
    if has_audio:
        cmd += ["-c:a", "aac", "-b:a", "256k", "-ar", "48000", "-ac", "2"]
    cmd += ["-movflags", "+faststart", "-t", f"{dur}", mp4]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    with Pool(4, initializer=init, initargs=(meta_path, cap)) as pool:
        for k, buf in enumerate(pool.imap(render_frame, range(nf), chunksize=4)):
            proc.stdin.write(buf)
            if k % 60 == 0:
                print(f"frame {k}/{nf}", flush=True)
    proc.stdin.close()
    proc.wait()
    init(meta_path, cap)
    seg = meta["segments"][0]
    make_cover(os.path.join(out, "cover.jpg"), seg["start"] + seg["frames"] // 2)
    print("done:", mp4, flush=True)


if __name__ == "__main__":
    main()
