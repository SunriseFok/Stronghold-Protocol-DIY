#!/usr/bin/env python3
"""
Convert any raw character headshot/avatar PNG into an official-style 180x180 RGBA
Stronghold Protocol holographic CRT band icon (matching public/assets/band/band_*.png).

Usage:
  python3 tools/stylize-band-icon.py <input.png> <output.png> [--scale 0.87] [--gamma 1.10] [--accent 1.25]
"""
import argparse
import glob
import math
import os
import random
import statistics as st
from collections import deque
from PIL import Image, ImageFilter

W = 180
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def load_official_crt_profile():
  files = sorted(glob.glob(os.path.join(ROOT, 'public', 'assets', 'band', 'band_*.png')))
  ims = [Image.open(f).convert('RGBA') for f in files]
  row_ratios = [[] for _ in range(W)]
  rad_alphas = [[] for _ in range(300)]
  for im in ims:
    p = im.load()
    row_l = []
    for y in range(W):
      ls = [0.299 * p[x, y][0] + 0.587 * p[x, y][1] + 0.114 * p[x, y][2] for x in range(52, 128) if p[x, y][3] > 210]
      row_l.append(st.mean(ls) if len(ls) >= 12 else None)
      for x in range(W):
        d = math.hypot(x + 0.5 - 90.0, y + 0.5 - 90.0)
        rad_alphas[int(d * 2)].append(p[x, y][3])
    for y in range(W):
      neigh = [row_l[yy] for yy in range(max(0, y - 3), min(W, y + 4)) if row_l[yy] is not None]
      if row_l[y] is not None and len(neigh) >= 3 and st.mean(neigh) > 15:
        row_ratios[y].append(row_l[y] / st.mean(neigh))

  scan_wave = [
    st.median(row_ratios[y]) if len(row_ratios[y]) >= 8 else [1.11, 0.95, 0.91, 1.03][y % 4]
    for y in range(W)
  ]
  rad_curve = []
  last_val = 1.0
  for idx, v in enumerate(rad_alphas):
    if v:
      last_val = st.median(v) / 255.0
    elif idx > 150:
      last_val = 0.0
    rad_curve.append(last_val)

  pxs = [im.load() for im in ims]
  bg_base = {}
  for y in range(W):
    for x in range(W):
      by_a = sorted((p[x, y][3], p[x, y][0], p[x, y][1], p[x, y][2]) for p in pxs)
      bg_base[(x, y)] = by_a[2] if len(by_a) > 2 else (0, 0, 0, 0)

  hud_text = Image.new('RGBA', (W, W), (0, 0, 0, 0))
  ht_px = hud_text.load()
  for (x0, y0, x1, y1) in [(8, 10, 82, 42), (8, 156, 106, 176)]:
    for y in range(y0, y1):
      for x in range(x0, x1):
        a, r, g, b = bg_base[(x, y)]
        mx = W - 1 - x if x < 84 else 179 - 65
        ma, mr, mg, mb = bg_base[(mx, y)]
        pr, pg, pb = r * a / 255.0, g * a / 255.0, b * a / 255.0
        mpr, mpg, mpb = mr * ma / 255.0, mg * ma / 255.0, mb * ma / 255.0
        dg = max(0.0, pg - mpg)
        da = max(0, a - ma)
        alpha_out = int(round(max(da, dg * 1.15)))
        if alpha_out >= 3:
          cr = int(round(min(255.0, max(95.0, (pr - mpr) * 255.0 / max(1.0, alpha_out))))) if da > 2 else 125
          cg = int(round(min(255.0, max(185.0, (pg - mpg) * 255.0 / max(1.0, alpha_out))))) if da > 2 else 218
          cb = int(round(min(255.0, max(165.0, (pb - mpb) * 255.0 / max(1.0, alpha_out))))) if da > 2 else 198
          ht_px[x, y] = (cr, cg, cb, min(130, alpha_out))

  return scan_wave, rad_curve, bg_base, hud_text


def remove_corner_white_bg(src_im, white_floor=220, tol=24):
  im = src_im.convert('RGBA')
  w, h = im.size
  px = im.load()
  visited = [[False] * h for _ in range(w)]
  bg_mask = Image.new('L', (w, h), 0)
  mp = bg_mask.load()
  seeds = [(0, 0), (w - 1, 0), (w // 3, 0), (2 * w // 3, 0), (0, h // 5), (w - 1, h // 5)]
  q = deque()
  for sx, sy in seeds:
    sr, sg, sb, sa = px[sx, sy]
    if sa > 0 and min(sr, sg, sb) >= white_floor and (max(sr, sg, sb) - min(sr, sg, sb)) <= 18:
      visited[sx][sy] = True
      q.append((sx, sy, sr, sg, sb))
  while q:
    x, y, br, bg, bb = q.popleft()
    mp[x, y] = 255
    for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
      if 0 <= nx < w and 0 <= ny < h and not visited[nx][ny]:
        r, g, b, a = px[nx, ny]
        if a > 0 and min(r, g, b) >= white_floor and (max(r, g, b) - min(r, g, b)) <= 18:
          if abs(r - br) + abs(g - bg) + abs(b - bb) <= tol:
            visited[nx][ny] = True
            q.append((nx, ny, r, g, b))
  soft = bg_mask.filter(ImageFilter.GaussianBlur(radius=1.1))
  sp = soft.load()
  out = Image.new('RGBA', (w, h))
  op = out.load()
  for y in range(h):
    for x in range(w):
      r, g, b, a = px[x, y]
      op[x, y] = (r, g, b, int(round(a * (1.0 - sp[x, y] / 255.0))))
  return out


def stylize(in_path, out_path, scale=0.87, y_offset=2, white_floor=220, contrast=1.18, gamma_mid=1.10, dark_lift=0.02, accent_mul=1.25):
  scan_wave, rad_curve, bg_base, hud_text = load_official_crt_profile()

  def radial_alpha(d):
    if d <= 36.0:
      return 1.0
    idx = d * 2.0
    i0 = max(0, min(len(rad_curve) - 1, int(idx)))
    i1 = max(0, min(len(rad_curve) - 1, i0 + 1))
    t = idx - int(idx)
    return rad_curve[i0] * (1.0 - t) + rad_curve[i1] * t

  rng = random.Random(20261224)
  row_wisp = [0.0] * W
  acc = 0.0
  for y in range(W):
    acc = 0.55 * acc + 0.45 * rng.uniform(-1.0, 1.0)
    row_wisp[y] = acc * 4.5 + (scan_wave[y] - 1.0) * 22.0

  raw = Image.open(in_path).convert('RGBA')
  cleaned = remove_corner_white_bg(raw, white_floor=white_floor)
  rw, rh = cleaned.size
  side = min(rw, rh)
  cx0 = (rw - side) // 2
  cy0 = max(0, (rh - side) // 3)
  tw = int(round(W * scale))
  resized = cleaned.crop((cx0, cy0, cx0 + side, cy0 + side)).resize((tw, tw), Image.LANCZOS)

  canvas = Image.new('RGBA', (W, W), (0, 0, 0, 0))
  ox = (W - tw) // 2
  oy = (W - tw) // 2 + y_offset
  rp = resized.load()
  cp = canvas.load()
  for y in range(W):
    sy = max(0, min(tw - 1, y - oy))
    wisp = row_wisp[y]
    for x in range(W):
      sx = max(0, min(tw - 1, x - ox))
      r, g, b, a = rp[sx, sy]
      dx = x + 0.5 - 90.0
      dy = (y + 0.5 - (90.0 + y_offset)) * 0.96
      hw = abs(dx) / (math.hypot(dx, dy) + 1e-4)
      d_eff = math.hypot(dx, dy) - wisp * (hw ** 1.4)
      rfade = 1.0 if d_eff <= 43.0 else (0.0 if d_eff >= 79.0 else 1.0 - ((d_eff - 43.0) / 36.0) ** 2 * (3.0 - 2.0 * ((d_eff - 43.0) / 36.0)))
      d_out = math.hypot(max(0, ox - x, x - (ox + tw - 1)), max(0, oy - y, y - (oy + tw - 1)))
      cp[x, y] = (r, g, b, int(round(a * rfade * max(0.0, 1.0 - d_out / 14.0))))

  sil = canvas.getchannel('A')
  bp_r = sil.filter(ImageFilter.GaussianBlur(radius=9.0)).load()
  bp_w = sil.resize((W // 4, W), Image.BILINEAR).filter(ImageFilter.GaussianBlur(radius=3.2)).resize((W, W), Image.BILINEAR).load()

  out = Image.new('RGBA', (W, W), (0, 0, 0, 0))
  op = out.load()
  for y in range(W):
    sw = scan_wave[y]
    char_scan = 0.955 * (sw ** 1.28)
    haze_scan = 0.54 + 0.46 * ((sw - 0.85) / 0.30)
    for x in range(W):
      d = math.hypot(x + 0.5 - 90.0, y + 0.5 - 90.0)
      rad_a = radial_alpha(d)
      if rad_a <= 0.002:
        continue
      r, g, b, a = cp[x, y]
      char_a = a / 255.0
      rf, gf, bf = r / 255.0, g / 255.0, b / 255.0
      raw_luma = 0.299 * rf + 0.587 * gf + 0.114 * bf
      luma = raw_luma ** gamma_mid
      luma_c = max(0.0, min(1.0, 0.5 + (luma - 0.5) * contrast))
      if dark_lift > 0:
        luma_c = luma_c + dark_lift * (1.0 - luma_c)
      luma_c *= 1.0 - 0.24 * max(0.0, min(1.0, (d - 34.0) / 44.0))

      maxc, minc = max(rf, gf, bf), min(rf, gf, bf)
      sat = (maxc - minc) / (maxc + 1e-5)
      is_warm_skin = (rf > gf >= bf) and (luma > 0.44) and (sat < 0.42)
      accent_keep = 0.12 if is_warm_skin else min(0.80, (0.16 + 0.88 * (sat ** 1.18)) * accent_mul)

      lg = luma_c ** 0.96
      cr = ((4.0 + 160.0 * (lg ** 1.08)) / 255.0 + accent_keep * (rf - raw_luma)) * (0.96 * char_scan)
      cg = ((10.0 + 225.0 * (lg ** 0.95)) / 255.0 + accent_keep * (gf - raw_luma)) * (1.015 * char_scan)
      cb = ((13.0 + 211.0 * (lg ** 0.97)) / 255.0 + accent_keep * (bf - raw_luma)) * (1.00 * char_scan)

      b_val = (0.55 * bp_r[x, y] + 0.45 * bp_w[x, y]) / 255.0
      bg_glow = (0.24 + 0.76 * b_val) * haze_scan
      hr, hg, hb = (38.0 / 255.0) * bg_glow, (134.0 / 255.0) * bg_glow, (116.0 / 255.0) * bg_glow

      base_a_px = bg_base[(W - 1 - x if x < 90 else x, y)][0] / 255.0
      haze_a = min(1.0, max(base_a_px, (0.15 + 0.55 * b_val) * rad_a))
      fg_a = char_a * rad_a
      final_a = fg_a + haze_a * (1.0 - fg_a)
      if final_a <= 0.003:
        continue

      op[x, y] = (
        max(0, min(255, int(round(((cr * fg_a + hr * haze_a * (1.0 - fg_a)) / final_a) * 255.0)))),
        max(0, min(255, int(round(((cg * fg_a + hg * haze_a * (1.0 - fg_a)) / final_a) * 255.0)))),
        max(0, min(255, int(round(((cb * fg_a + hb * haze_a * (1.0 - fg_a)) / final_a) * 255.0)))),
        max(0, min(255, int(round(final_a * 255.0)))),
      )

  Image.alpha_composite(out, hud_text).save(out_path)


if __name__ == '__main__':
  ap = argparse.ArgumentParser()
  ap.add_argument('input')
  ap.add_argument('output')
  ap.add_argument('--scale', type=float, default=0.87)
  ap.add_argument('--gamma', type=float, default=1.10)
  ap.add_argument('--contrast', type=float, default=1.18)
  ap.add_argument('--dark-lift', type=float, default=0.02)
  ap.add_argument('--accent', type=float, default=1.25)
  ap.add_argument('--white-floor', type=int, default=220)
  args = ap.parse_args()
  stylize(
    args.input, args.output,
    scale=args.scale, gamma_mid=args.gamma, contrast=args.contrast,
    dark_lift=args.dark_lift, accent_mul=args.accent, white_floor=args.white_floor,
  )
