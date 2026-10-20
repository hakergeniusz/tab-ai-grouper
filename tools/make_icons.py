#!/usr/bin/env python3
"""Generate flat PNG icons for the Tab AI Grouper extension (no deps)."""
import struct, zlib, os, math

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "icons")
os.makedirs(OUT, exist_ok=True)

BG_TOP = (0x5B, 0x7C, 0xFA)
BG_BOT = (0x8B, 0x5C, 0xF6)
FG = (0xFF, 0xFF, 0xFF)
SS = 4  # supersampling


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def rounded_rect(x, y, w, h, r, px, py):
    if px < x or px > x + w or py < y or py > y + h:
        return False
    cx = min(max(px, x + r), x + w - r)
    cy = min(max(py, y + r), y + h - r)
    return (px - cx) ** 2 + (py - cy) ** 2 <= r * r


def render(size):
    s = size * SS
    u = s / 16.0  # design grid is 16x16
    acc = [[(0, 0, 0, 0.0) for _ in range(size)] for _ in range(size)]

    # background: rounded square with vertical gradient
    bg = (0.5 * u, 0.5 * u, 15 * u, 15 * u, 4 * u)
    # glyph: tab strip with three group blocks
    bar = (2 * u, 3.2 * u, 14 * u, 8.2 * u, 1.2 * u)
    blocks = [
        (2.8 * u, 5.0 * u, 6.2 * u, 7.6 * u),
        (6.9 * u, 5.0 * u, 9.1 * u, 7.6 * u),
        (9.8 * u, 5.0 * u, 13.2 * u, 7.6 * u),
    ]
    # small accent dot (AI sparkle)
    dots = [(12.0 * u, 10.4 * u, 1.5 * u), (8.6 * u, 11.2 * u, 1.0 * u)]

    for yy in range(size):
        for xx in range(size):
            r_sum = g_sum = b_sum = a_sum = 0.0
            for sy in range(SS):
                for sx in range(SS):
                    px = xx * SS + sx + 0.5
                    py = yy * SS + sy + 0.5
                    if not rounded_rect(*bg, px, py):
                        continue
                    t = py / s
                    col = lerp(BG_TOP, BG_BOT, max(0.0, min(1.0, t)))
                    if rounded_rect(*bar, px, py):
                        col = FG
                    for bx, by, bw, bh in blocks:
                        if bx <= px <= bx + bw and by <= py <= by + bh:
                            col = BG_BOT if blocks.index((bx, by, bw, bh)) % 2 else BG_TOP
                    for dx, dy, dr in dots:
                        if (px - dx) ** 2 + (py - dy) ** 2 <= dr * dr:
                            col = FG
                    r_sum += col[0]
                    g_sum += col[1]
                    b_sum += col[2]
                    a_sum += 255
            n = SS * SS
            if a_sum:
                acc[yy][xx] = (round(r_sum / (a_sum / 255)), round(g_sum / (a_sum / 255)),
                               round(b_sum / (a_sum / 255)), round(a_sum / n))

    return acc


def write_png(path, pixels):
    size = len(pixels)
    raw = b"".join(b"\x00" + b"".join(struct.pack("4B", *px) for px in row) for row in pixels)

    def chunk(tag, data):
        body = tag + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(raw, 9))
    png += chunk(b"IEND", b"")
    with open(path, "wb") as fh:
        fh.write(png)


for size in (16, 32, 48, 128):
    path = os.path.join(OUT, f"icon{size}.png")
    write_png(path, render(size))
    print("wrote", path, os.path.getsize(path), "bytes")
