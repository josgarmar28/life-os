#!/usr/bin/env python3
"""Genera public/bg-topo.svg: curvas de nivel (mapa topográfico) de un relieve inventado, solo con numpy.
Se usa como máscara CSS (body::after) y se tiñe con --topo en cada tema. Uso: python3 tools/make-topo.py"""
import numpy as np, math, random

W, H = 600, 900           # viewBox
NX, NY = 150, 225         # rejilla de muestreo (4 unidades por celda)
rng = np.random.default_rng(7)

xs = np.linspace(0, W, NX + 1); ys = np.linspace(0, H, NY + 1)
X, Y = np.meshgrid(xs, ys)
Z = np.zeros_like(X)
# Picos y valles: sumas de gaussianas anisótropas + una ondulación suave.
for _ in range(14):
    cx, cy = rng.uniform(-60, W + 60), rng.uniform(-60, H + 60)
    sx, sy = rng.uniform(70, 190), rng.uniform(90, 260)
    a = rng.uniform(0.5, 1.4) * rng.choice([1, 1, -0.6])
    th = rng.uniform(0, math.pi)
    dx, dy = X - cx, Y - cy
    u = dx * math.cos(th) + dy * math.sin(th); v = -dx * math.sin(th) + dy * math.cos(th)
    Z += a * np.exp(-(u / sx) ** 2 - (v / sy) ** 2)
Z += 0.12 * np.sin(X / 70 + 1.3) * np.cos(Y / 95) + 0.06 * np.sin((X + Y) / 40)

LEVELS = np.linspace(Z.min() + 0.08, Z.max() - 0.05, 30)

def contour(level):
    # marching squares; devuelve polilíneas
    segs = []
    def interp(p, q, zp, zq):
        t = (level - zp) / (zq - zp)
        return (p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1]))
    for j in range(NY):
        for i in range(NX):
            z = [Z[j, i], Z[j, i + 1], Z[j + 1, i + 1], Z[j + 1, i]]
            p = [(xs[i], ys[j]), (xs[i + 1], ys[j]), (xs[i + 1], ys[j + 1]), (xs[i], ys[j + 1])]
            idx = sum((1 << k) for k in range(4) if z[k] > level)
            if idx in (0, 15): continue
            e = {}
            for k in range(4):
                a, b = k, (k + 1) % 4
                if (z[a] > level) != (z[b] > level):
                    e[k] = interp(p[a], p[b], z[a], z[b])
            ks = sorted(e)
            if len(ks) == 2: segs.append((e[ks[0]], e[ks[1]]))
            elif len(ks) == 4:   # silla: se resuelve con el centro
                c = sum(z) / 4
                if (c > level) == (z[0] > level): segs += [(e[0], e[3]), (e[1], e[2])]
                else: segs += [(e[0], e[1]), (e[2], e[3])]
    # unir segmentos en polilíneas
    key = lambda pt: (round(pt[0], 3), round(pt[1], 3))
    adj = {}
    for a, b in segs:
        adj.setdefault(key(a), []).append((b)); adj.setdefault(key(b), []).append((a))
    seen = set(); lines = []
    for a, b in segs:
        ka, kb = key(a), key(b)
        if (ka, kb) in seen: continue
        line = [a, b]; seen.add((ka, kb)); seen.add((kb, ka))
        for end in (0, 1):
            while True:
                tip = line[-1] if end == 0 else line[0]
                nxt = None
                for c in adj.get(key(tip), []):
                    if (key(tip), key(c)) not in seen: nxt = c; break
                if nxt is None: break
                seen.add((key(tip), key(nxt))); seen.add((key(nxt), key(tip)))
                if end == 0: line.append(nxt)
                else: line.insert(0, nxt)
        lines.append(line)
    return lines

def path(line):
    pts = line[::2] if len(line) > 12 else line
    if line[-1] not in pts: pts.append(line[-1])
    d = f"M{pts[0][0]:.1f} {pts[0][1]:.1f}"
    for i in range(1, len(pts) - 1):
        mx, my = (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2
        d += f"Q{pts[i][0]:.1f} {pts[i][1]:.1f} {mx:.1f} {my:.1f}"
    d += f"L{pts[-1][0]:.1f} {pts[-1][1]:.1f}"
    return d

fine, index = [], []
for n, lv in enumerate(LEVELS):
    for ln in contour(lv):
        if len(ln) < 6: continue
        (index if n % 5 == 0 else fine).append(path(ln))

svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" preserveAspectRatio="xMidYMid slice">
<defs><linearGradient id="f" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="{H}"><stop offset="0" stop-color="#fff" stop-opacity="1"/><stop offset="1" stop-color="#fff" stop-opacity=".55"/></linearGradient></defs>
<g fill="none" stroke="url(#f)" stroke-linecap="round" stroke-linejoin="round">
<path stroke-width="1" d="{''.join(fine)}"/>
<path stroke-width="1.9" d="{''.join(index)}"/>
</g></svg>
'''
open('public/bg-topo.svg', 'w').write(svg)
print(len(svg) // 1024, 'KB', len(fine), len(index))
