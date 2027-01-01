/* Bilderkennung: Board ausrichten, Darts per Bildvergleich finden, Spitze in Punkte umrechnen.
   Koordinaten auf dem Board: Millimeter, Mittelpunkt Bull, x nach rechts, y nach unten. */
(function (root) {
  const ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
  const R = { bull: 6.35, outer: 15.9, t1: 99, t2: 107, d1: 162, d2: 170 };
  const S = 920, PX = 2, HALF = S / 2;            // entzerrtes Bild: 920 px, 2 px je mm
  const polar = (r, deg) => { const a = deg * Math.PI / 180; return [r * Math.sin(a), -r * Math.cos(a)]; };
  // Vier Ausricht-Punkte: Außenkante des Double-Rings an den Drähten 20|1, 6|10, 3|19, 11|14
  const CAL = [9, 99, 189, 279].map(d => polar(R.d2, d));

  /* ---------- Projektive Abbildung ---------- */
  function solve(A, b) {
    const n = b.length;
    for (let i = 0; i < n; i++) {
      let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
      if (Math.abs(A[p][i]) < 1e-12) return null;
      [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]];
      for (let r = i + 1; r < n; r++) {
        const f = A[r][i] / A[i][i];
        for (let c = i; c < n; c++) A[r][c] -= f * A[i][c];
        b[r] -= f * b[i];
      }
    }
    const x = Array(n);
    for (let i = n - 1; i >= 0; i--) { let s = b[i]; for (let c = i + 1; c < n; c++) s -= A[i][c] * x[c]; x[i] = s / A[i][i]; }
    return x;
  }
  function homography(src, dst) {
    const A = [], b = [];
    src.forEach(([x, y], i) => {
      const [u, v] = dst[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    });
    const h = solve(A, b); return h && [...h, 1];
  }
  const map = (H, x, y) => { const w = H[6] * x + H[7] * y + H[8]; return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w]; };
  const fromPoints = pts => homography(CAL, pts);

  /* Fußpunkt der Kamera auf der Boardebene. Ein Dart zeigt im entzerrten Bild von dort weg. */
  function cameraFoot(H, w, h, lens) {
    // lens: Bildmitte und lange Seite des ganzen Kamerabilds, falls nur ein Ausschnitt ausgewertet wird
    const { cx, cy, L } = lens || { cx: w / 2, cy: h / 2, L: Math.max(w, h) };
    const a = [H[0] - cx * H[6], H[3] - cy * H[6], H[6]], b = [H[1] - cx * H[7], H[4] - cy * H[7], H[7]], c = [H[2] - cx * H[8], H[5] - cy * H[8], H[8]];
    let f = 0.75 * L;
    if (Math.abs(a[2] * b[2]) > 1e-9) { const f2 = -(a[0] * b[0] + a[1] * b[1]) / (a[2] * b[2]); if (f2 > (0.5 * L) ** 2 && f2 < (1.6 * L) ** 2) f = Math.sqrt(f2); }
    const k = v => [v[0] / f, v[1] / f, v[2]], n = v => Math.hypot(...v), dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
    let r1 = k(a), r2 = k(b), t = k(c); const s = 2 / (n(r1) + n(r2));
    r1 = r1.map(v => v * s); r2 = r2.map(v => v * s); t = t.map(v => v * s);
    const r3 = [r1[1] * r2[2] - r1[2] * r2[1], r1[2] * r2[0] - r1[0] * r2[2], r1[0] * r2[1] - r1[1] * r2[0]];
    return { x: -dot(r1, t), y: -dot(r2, t), z: Math.abs(dot(r3, t)) || 1 };
  }

  /* ---------- Punkte ---------- */
  function score(x, y) {
    const r = Math.hypot(x, y); let a = Math.atan2(x, -y) * 180 / Math.PI; if (a < 0) a += 360;
    const n = ORDER[Math.floor(((a + 9) % 360) / 18)];
    const code = r <= R.bull ? 'DB' : r <= R.outer ? 'SB' : r > R.d2 ? 'M' : (r >= R.d1 ? 'D' : r >= R.t1 && r <= R.t2 ? 'T' : 'S') + n;
    let wire = Math.min(...Object.values(R).map(v => Math.abs(v - r)));
    if (r > R.outer && r < R.d2 + 3) { const m = ((a + 9) % 18); wire = Math.min(wire, Math.min(m, 18 - m) * Math.PI / 180 * r); }
    return { code, wire };
  }

  /* ---------- Automatisch ausrichten ---------- */
  function shrink(img, target) {
    const k = Math.max(1, Math.round(Math.max(img.width, img.height) / target)), w = Math.floor(img.width / k), h = Math.floor(img.height / k);
    const o = new Float32Array(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0;
      for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) { const p = ((y * k + j) * img.width + x * k + i) * 4; r += img.data[p]; g += img.data[p + 1]; b += img.data[p + 2]; }
      const q = (y * w + x) * 3, n = k * k; o[q] = r / n; o[q + 1] = g / n; o[q + 2] = b / n;
    }
    return { w, h, k, d: o };
  }
  // Prüfpunkte mit erwarteter Farbe: +1 hell/rot, -1 dunkel/grün
  function samples(margin, dm) {
    const P = [];
    ORDER.forEach((_, i) => {
      const light = i % 2, c = i * 18;
      for (const da of [-9 + margin, 0, 9 - margin]) {
        for (const r of [45, 70, R.t1 - dm, R.t2 + dm, 135, R.d1 - dm]) P.push([...polar(r, c + da), 0, light ? 1 : -1]);
        for (const r of [103, 166]) P.push([...polar(r, c + da), 1, light ? -1 : 1]);
        P.push([...polar(R.d2 + dm, c + da), 2, -1]);
      }
    });
    return P;
  }
  function fit(H, s, P) {
    let bw = 0, rg = 0, out = 0; const { w, h, d, k } = s;
    for (const [x, y, t, e] of P) {
      const m = map(H, x, y), u = (m[0] / k) | 0, v = (m[1] / k) | 0;
      if (u < 0 || v < 0 || u >= w || v >= h) continue;
      const q = (v * w + u) * 3, r = d[q], g = d[q + 1], b = d[q + 2], l = (r + g + b) / 3;
      if (t === 1) rg += e * Math.max(-1, Math.min(1, 4 * (r - g) / (r + g + b + 30)));
      else if (t === 0) bw += e * Math.min(1, l / 170);
      else out -= Math.min(1, l / 170);
    }
    return bw / 180 + rg / 120 + out / 120;
  }
  function climb(pts, s, P, steps) {
    let best = pts.map(p => [...p]), H = fromPoints(best), f = H ? fit(H, s, P) : -9;
    for (let st of steps) for (let it = 0; it < 14; it++) {
      let up = false;
      const cx = best.reduce((a, p) => a + p[0], 0) / 4, cy = best.reduce((a, p) => a + p[1], 0) / 4, rad = Math.hypot(best[0][0] - cx, best[0][1] - cy) || 1;
      const moves = [];
      for (const q of [-st, st]) {
        moves.push(p => [p[0] + q, p[1]], p => [p[0], p[1] + q]);
        moves.push(p => [p[0] + (p[0] - cx) * q / rad, p[1]], p => [p[0], p[1] + (p[1] - cy) * q / rad]);
        moves.push(p => [p[0] - (p[1] - cy) * q / rad, p[1] + (p[0] - cx) * q / rad]);
        for (let i = 0; i < 4; i++) for (const ax of [0, 1]) moves.push((p, j) => j === i ? (ax ? [p[0], p[1] + q] : [p[0] + q, p[1]]) : p);
      }
      for (const m of moves) { const t = best.map(m), h = fromPoints(t); if (!h) continue; const g = fit(h, s, P); if (g > f + 1e-6) { f = g; best = t; up = true; } }
      if (!up) break;
    }
    return { pts: best, fit: f };
  }
  const refine = (img, pts) => {
    const u = Math.max(img.width, img.height) / 1920;
    const a = climb(pts, shrink(img, 640), samples(3, 7), [16, 8, 4, 2].map(v => v * u));
    return climb(a.pts, shrink(img, 1280), samples(1.6, 3.5), [4, 2, 1, .5].map(v => v * u));
  };
  // Farbringe suchen: erst Grün, dann Rot, dann blasses Grün (z. B. bei grüner Wand hilft Rot)
  const MASKS = [
    (r, g, b) => g > 35 && g > r * 1.25 && g > b * 1.06 && g - r > 18,
    (r, g, b) => r > 55 && r > g * 1.7 && r > b * 1.5,
    (r, g, b) => g > 28 && g > r * 1.12 && g > b * 1.02 && g - r > 8
  ];
  function autoCalibrate(img) {
    const s = shrink(img, 480); let best = null;
    for (const m of MASKS) { const r = locate(img, s, m); if (r && (!best || r.fit > best.fit)) best = r; if (best && best.fit > 1.1) break; }
    return best;
  }
  function locate(img, s, mask) {
    const G = [];
    for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) { const q = (y * s.w + x) * 3; if (mask(s.d[q], s.d[q + 1], s.d[q + 2])) G.push([x, y]); }
    if (G.length < 60) return null;
    const med = a => a.sort((p, q) => p - q)[a.length >> 1];
    let mx = med(G.map(p => p[0])), my = med(G.map(p => p[1])), sxx = 0, syy = 0, sxy = 0, set = G;
    for (let it = 0; it < 12; it++) {
      if (it) { const D = sxx * syy - sxy * sxy; set = G.filter(([x, y]) => { const a = x - mx, b = y - my; return (syy * a * a - 2 * sxy * a * b + sxx * b * b) / D < 4.4; }); }
      if (set.length < 40) return null;
      mx = my = sxx = syy = sxy = 0;
      for (const [x, y] of set) { mx += x; my += y; } mx /= set.length; my /= set.length;
      for (const [x, y] of set) { sxx += (x - mx) ** 2; syy += (y - my) ** 2; sxy += (x - mx) * (y - my); }
      sxx /= set.length; syy /= set.length; sxy /= set.length;
      if (sxx * syy - sxy * sxy < 1) return null;
    }
    // Außenrand des Double-Rings: je Winkel den äußersten grünen Punkt, daraus eine Ellipse
    const det = Math.sqrt(sxx * syy - sxy * sxy), t = Math.sqrt(sxx + syy + 2 * det), W = [(sxx + det) / t, sxy / t, (syy + det) / t], wd = W[0] * W[2] - W[1] * W[1];
    const bins = Array.from({ length: 90 }, () => []);
    for (const [x, y] of set) { const a = x - mx, b = y - my, u = (W[2] * a - W[1] * b) / wd, v = (W[0] * b - W[1] * a) / wd; bins[Math.min(89, ((Math.atan2(v, u) / Math.PI + 1) * 45) | 0)].push([Math.hypot(u, v), u, v]); }
    let E = bins.filter(b => b.length > 2).map(b => b.sort((p, q) => q[0] - p[0])[1]).filter(e => e[0] > .9), con = null;
    for (let it = 0; it < 6 && E.length >= 12; it++) {
      const A = Array.from({ length: 5 }, () => Array(5).fill(0)), B = Array(5).fill(0);
      for (const [, u, v] of E) { const r = [u * u, u * v, v * v, u, v]; for (let i = 0; i < 5; i++) { B[i] += r[i]; for (let j = 0; j < 5; j++) A[i][j] += r[i] * r[j]; } }
      con = solve(A, B); if (!con) return null;
      const err = E.map(([, u, v]) => Math.abs(con[0] * u * u + con[1] * u * v + con[2] * v * v + con[3] * u + con[4] * v - 1)), lim = Math.max(.05, 2.5 * med([...err]));
      const keep = E.filter((_, i) => err[i] < lim); if (keep.length === E.length || keep.length < 12) break; E = keep;
    }
    if (!con) return null;
    const [ca, cb, cc, cd, ce] = con, dd = 4 * ca * cc - cb * cb; if (dd <= 0) return null;
    const u0 = (cb * ce - 2 * cc * cd) / dd, v0 = (cb * cd - 2 * ca * ce) / dd, k0 = 1 + ca * u0 * u0 + cb * u0 * v0 + cc * v0 * v0;
    // Kreis -> Ellipse: inverse Wurzel der Formmatrix
    const qa = ca / k0, qb = cb / 2 / k0, qc = cc / k0, qd = Math.sqrt(Math.max(1e-9, qa * qc - qb * qb)), qt = Math.sqrt(qa + qc + 2 * qd), F = [(qa + qd) / qt, qb / qt, (qc + qd) / qt], fd = F[0] * F[2] - F[1] * F[1];
    const toImg = (x, y) => { const u = u0 + (F[2] * x - F[1] * y) / fd, v = v0 + (F[0] * y - F[1] * x) / fd; return [(mx + W[0] * u + W[1] * v) * s.k, (my + W[1] * u + W[2] * v) * s.k]; };
    const P = samples(3, 7), c = [];
    // Alle Perspektiven, die diese Ellipse erhalten: Lage des Bulls (be, ph) und Drehung
    for (const be of [0, .1, .2, .3, .4, .5]) for (let ph = 0; ph < (be ? 360 : 1); ph += 30) for (let deg = -72; deg <= 72; deg += 4) {
      const p = ph * Math.PI / 180, a = deg * Math.PI / 180;
      const pts = CAL.map(([X, Y]) => {
        const x = (Math.cos(a) * X - Math.sin(a) * Y) / 170, y = (Math.sin(a) * X + Math.cos(a) * Y) / 170, m = x * Math.cos(p) + y * Math.sin(p), n = -x * Math.sin(p) + y * Math.cos(p), w = 1 + be * m, M = (m + be) / w, N = n * Math.sqrt(1 - be * be) / w;
        return toImg(M * Math.cos(p) - N * Math.sin(p), M * Math.sin(p) + N * Math.cos(p));
      });
      const H = fromPoints(pts); if (H) c.push({ pts, f: fit(H, s, P) });
    }
    c.sort((a, b) => b.f - a.f);
    let best = null;
    for (const k of c.slice(0, 12)) {
      const r = climb(k.pts, s, P, [16, 8, 4].map(v => v * Math.max(img.width, img.height) / 1920));
      // Muster wiederholt sich alle 36 Grad: bei Gleichstand gewinnt „20 oben“
      const H = fromPoints(r.pts), o = map(H, 0, 0), u = map(H, 0, -100), tilt = Math.abs(Math.atan2(u[0] - o[0], o[1] - u[1]));
      r.rank = r.fit - tilt * 0.6; if (!best || r.rank > best.rank) best = r;
    }
    const out = refine(img, best.pts);
    return out.fit > 0.75 ? out : null;
  }

  /* ---------- Entzerren ---------- */
  function makeWarp(H, w, h) {
    const idx = new Int32Array(S * S), fx = new Uint8Array(S * S), fy = new Uint8Array(S * S);
    for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) {
      const X = (x - HALF) / PX, Y = (y - HALF) / PX;
      if (X * X + Y * Y > 225 * 225) { idx[i] = -1; continue; }
      const m = map(H, X, Y), u = m[0], v = m[1];
      if (!(u >= 0 && v >= 0 && u < w - 1 && v < h - 1)) { idx[i] = -1; continue; }
      const a = u | 0, b = v | 0; idx[i] = (b * w + a) * 4; fx[i] = (u - a) * 32; fy[i] = (v - b) * 32;
    }
    return { idx, fx, fy, stride: w * 4 };
  }
  function warp(W, data) {
    const o = new Uint8Array(S * S * 3), { idx, fx, fy, stride } = W;
    for (let i = 0, q = 0; i < idx.length; i++, q += 3) {
      const p = idx[i]; if (p < 0) continue;
      const a = fx[i], b = fy[i], w00 = (32 - a) * (32 - b), w10 = a * (32 - b), w01 = (32 - a) * b, w11 = a * b;
      for (let c = 0; c < 3; c++) o[q + c] = (data[p + c] * w00 + data[p + 4 + c] * w10 + data[p + stride + c] * w01 + data[p + stride + 4 + c] * w11) >> 10;
    }
    return o;
  }

  /* Wackelt oder rutscht das Handy leicht, wird das neue Bild auf die Referenz zurückgerechnet (affin, robust) */
  function affineShift(ref, cur, d) {
    const lum = (a, i) => a[i * 3] * .3 + a[i * 3 + 1] * .59 + a[i * 3 + 2] * .11;
    const A = Array.from({ length: 6 }, () => Array(6).fill(0)), B = Array(6).fill(0), P = [], ds = [];
    for (let y = 24; y < S - 24; y += 7) for (let x = 24 + (y % 5); x < S - 24; x += 7) {
      const X = (x - HALF) / HALF, Y = (y - HALF) / HALF; if (X * X + Y * Y > .8) continue;
      const i = y * S + x, r = lum(ref, i), c = lum(cur, i); if (!r || !c) continue;
      const gx = (lum(ref, i + d) - lum(ref, i - d) + lum(cur, i + d) - lum(cur, i - d)) / (4 * d), gy = (lum(ref, i + d * S) - lum(ref, i - d * S) + lum(cur, i + d * S) - lum(cur, i - d * S)) / (4 * d);
      P.push([X, Y, gx, gy, c - r]); ds.push(c - r);
    }
    if (P.length < 800) return null;
    ds.sort((a, b) => a - b); const m = ds[ds.length >> 1];
    for (const [X, Y, gx, gy, e0] of P) {
      const e = e0 - m, g = Math.hypot(gx, gy); if (g < 1.5) continue;
      const w = 1 / (1 + (e / 25) ** 2), v = [gx, gx * X, gx * Y, gy, gy * X, gy * Y];
      for (let i = 0; i < 6; i++) { B[i] += w * v[i] * e; for (let j = 0; j < 6; j++) A[i][j] += w * v[i] * v[j]; }
    }
    for (let i = 0; i < 6; i++) A[i][i] *= 1.0001;
    return solve(A, B);
  }

  /* ---------- Bildvergleich ---------- */
  // Referenz mit lokalem Minimum/Maximum (3x3): kleine Erschütterungen lösen so nichts aus
  function prepare(rgb) {
    const run = f => {
      const a = new Uint8Array(rgb.length), b = new Uint8Array(rgb.length), n = rgb.length;
      for (let i = 3; i < n - 3; i++) a[i] = f(rgb[i], f(rgb[i - 3], rgb[i + 3]));
      const r = S * 3; for (let i = r; i < n - r; i++) b[i] = f(a[i], f(a[i - r], a[i + r]));
      return b;
    };
    return { rgb, lo: run((p, q) => p < q ? p : q), hi: run((p, q) => p > q ? p : q) };
  }
  function diff(ref, cur) {
    const gain = [1, 1, 1];
    for (let c = 0; c < 3; c++) {
      const h = [];
      for (let i = c; i < cur.length; i += 3 * 331) { const a = ref.rgb[i], b = cur[i]; if (a > 35 && a < 225 && b > 20 && b < 245) h.push(a / b); }
      if (h.length > 60) { h.sort((p, q) => p - q); gain[c] = Math.max(.6, Math.min(1.7, h[h.length >> 1])); }
    }
    const lut = gain.map(g => Uint8Array.from({ length: 256 }, (_, i) => Math.min(255, i * g)));
    const D = new Uint8Array(S * S), { lo, hi } = ref; let area = 0;
    for (let i = 0, q = 0; i < D.length; i++, q += 3) {
      let m = 0;
      for (let c = 0; c < 3; c++) { const v = lut[c][cur[q + c]], a = v - hi[q + c], b = lo[q + c] - v; if (a > m) m = a; if (b > m) m = b; }
      D[i] = m; if (m > 30) area++;
    }
    return { D, area: area / (PX * PX) };
  }

  /* Wo liegt die Feldgrenze wirklich? Gleicht kleine Fehler der Ausrichtung aus: Im Bild des leeren Boards wird der Farbwechsel quer zum Draht gesucht. */
  const RING = [6.35, 15.9, 99, 107, 162, 170];
  function edge(rgb, at, span) { // at(s, k): Punkt s mm quer zur Grenze, k = -3..3 entlang; liefert die Verschiebung in mm oder null
    const P = [], far = span * .6;
    for (let s = -span; s <= span + .01; s += .5) { const c = [0, 0, 0]; let n = 0; for (let k = -3; k <= 3; k++) { const q = at(s, k), u = Math.round(q[0] * PX + HALF - .5), v = Math.round(q[1] * PX + HALF - .5); if (u < 0 || v < 0 || u >= S || v >= S) continue; const i = (v * S + u) * 3; c[0] += rgb[i]; c[1] += rgb[i + 1]; c[2] += rgb[i + 2]; n++; } if (!n) return null; P.push([s, c.map(x => x / n)]); }
    const mean = f => { const L = P.filter(([s]) => f(s)), m = [0, 0, 0]; for (const [, c] of L) for (let i = 0; i < 3; i++) m[i] += c[i] / L.length; return m; };
    const A = mean(s => s <= -far), B = mean(s => s >= far), d = B.map((v, i) => v - A[i]), dd = d.reduce((a, v) => a + v * v, 0); if (dd < 45 * 45) return null;
    const q = P.map(([s, c]) => [s, Math.max(-.4, Math.min(1.4, c.reduce((a, v, i) => a + (v - A[i]) * d[i], 0) / dd))]);
    let best = null; for (let z = -far; z <= far; z += .25) { let e = 0; for (const [s, v] of q) e += s < z ? v * v : (1 - v) ** 2; if (!best || e < best.e - 1e-9 || Math.abs(e - best.e) < 1e-9 && Math.abs(z) < Math.abs(best.z)) best = { e, z }; }
    return best.e / q.length < .09 ? best.z : null;
  }
  function field(rgb, x, y) {
    let r = Math.hypot(x, y), a = (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360;
    const rad = Math.PI / 180, aw = Math.round((a - 9) / 18) * 18 + 9, arc = (a - aw) * rad * r;
    let b = RING[0]; for (const v of RING) if (Math.abs(v - r) < Math.abs(b - r)) b = v;
    const lim = [0, ...RING, 999], i = lim.findIndex((v, j) => r >= v && r < lim[j + 1]), lo = lim[i] + 1.3, hi = Math.min(lim[i + 1] - 1.3, 175), dr = r - b;
    let da = null, db = null;
    if (r > 20 && r < 172 && Math.abs(arc) < 6) da = edge(rgb, (s, k) => { const q = Math.max(lo, Math.min(hi, r + k * 2)), [X, Y] = polar(q, aw); return [X + s * Math.cos(aw * rad), Y + s * Math.sin(aw * rad)]; }, Math.min(6, r * .15));
    if (Math.abs(dr) < 5) { const c = Math.round(a / 18) * 18, w = Math.max(0, 9 - 2.5 / Math.max(b, 1) / rad); db = edge(rgb, (s, k) => polar(Math.max(0, b + s), b < 20 ? a + k * 5 : Math.max(c - w, Math.min(c + w, a + k * 2 / b / rad))), 4); }
    if (da !== null) a -= da / r / rad; if (db !== null) r -= db;
    const [X, Y] = polar(Math.max(0, r), a), o = score(X, Y); let alt = '', far = 99;   // alt: nächstes Nachbarfeld
    for (let t = 0; t < 360; t += 15) for (const d of [1, 2, 3, 4]) { if (d >= far) continue; const q = polar(d, t), z = score(X + q[0], Y + q[1]); if (z.code !== o.code) { far = d; alt = z.code; } }
    return { ...o, alt };
  }

  /* Feinausrichtung am leeren Board: an rund 160 Stellen die echte Grenze messen und die Abbildung daran anpassen */
  function tune(H, w, h, data) {
    const rad = Math.PI / 180;
    for (let it = 0; it < 3; it++) {
      const rgb = warp(makeWarp(H, w, h), data), L = [];
      for (let i = 0; i < 20; i++) {
        const a = i * 18 + 9, n = [Math.cos(a * rad), Math.sin(a * rad)], m = i * 18, q = [Math.sin(m * rad), -Math.cos(m * rad)];
        for (const r0 of [45, 75, 125, 148]) { const p = polar(r0, a), d = edge(rgb, (s, k) => { const o = polar(r0 + k * 2, a); return [o[0] + s * n[0], o[1] + s * n[1]]; }, Math.min(6, r0 * .13)); if (d !== null) L.push([p, n, d]); }
        for (const r0 of [99, 107, 162, 170]) { const p = polar(r0, m), d = edge(rgb, (s, k) => polar(r0 + s, m + k * 2), 4); if (d !== null) L.push([p, q, d]); }
      }
      if (L.length < 60) return H;
      let x = null, use = L;
      for (let t = 0; t < 3; t++) {
        const A = Array.from({ length: 8 }, () => Array(8).fill(0)), B = Array(8).fill(0);
        const row = ([[X, Y], [nx, ny]]) => { const u = X / 170, v = Y / 170; return [nx, nx * u, nx * v, ny, ny * u, ny * v, u * (nx * u + ny * v), v * (nx * u + ny * v)]; };
        for (const e of use) { const g = row(e); for (let i = 0; i < 8; i++) { B[i] += g[i] * e[2]; for (let j = 0; j < 8; j++) A[i][j] += g[i] * g[j]; } }
        for (let i = 0; i < 8; i++) A[i][i] += .01; x = solve(A, B); if (!x) return H;
        const err = L.map(e => Math.abs(row(e).reduce((z, v, i) => z + v * x[i], 0) - e[2])), lim = Math.max(.6, 2.5 * [...err].sort((p, q) => p - q)[err.length >> 1]); use = L.filter((_, i) => err[i] < lim);
      }
      const N = fromPoints(CAL.map(([X, Y]) => { const u = X / 170, v = Y / 170, z = x[6] * u + x[7] * v; return map(H, X + x[0] + x[1] * u + x[2] * v + u * z, Y + x[3] + x[4] * u + x[5] * v + v * z); }));
      if (!N || Math.max(...x.map(Math.abs)) > 12) return H; H = N; if (Math.max(...x.map(Math.abs)) < .15) break;
    }
    return H;
  }

  const CELL = 4, C = S / CELL;
  function components(D, thr) {
    const cnt = new Uint8Array(C * C), lab = new Int16Array(C * C), out = [];
    for (let y = 0, i = 0; y < S; y++) for (let x = 0; x < S; x++, i++) if (D[i] > thr) cnt[((y >> 2) * C) + (x >> 2)]++;
    for (let s = 0; s < cnt.length; s++) if (cnt[s] > 2 && !lab[s]) {
      const id = out.length + 1, st = [s], cells = []; let area = 0; lab[s] = id;
      while (st.length) {
        const c = st.pop(), y = (c / C) | 0, x = c % C; cells.push(c); area += cnt[c];
        for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) { const X = x + i, Y = y + j, n = Y * C + X; if (X >= 0 && Y >= 0 && X < C && Y < C && cnt[n] > 2 && !lab[n]) { lab[n] = id; st.push(n); } }
      }
      out.push({ cells, area: area / (PX * PX) }); if (out.length > 3000) break;
    }
    return out.sort((a, b) => b.area - a.area);
  }

  function findDart(D, comp, foot) {
    const pts = [];
    for (const c of comp.cells) { const y0 = ((c / C) | 0) * CELL, x0 = (c % C) * CELL; for (let j = 0; j < CELL; j++) for (let i = 0; i < CELL; i++) { const v = D[(y0 + j) * S + x0 + i]; if (v > 30) pts.push([(x0 + i + .5 - HALF) / PX, (y0 + j + .5 - HALF) / PX]); } }
    const mx = pts.reduce((a, p) => a + p[0], 0) / pts.length, my = pts.reduce((a, p) => a + p[1], 0) / pts.length;
    const ax = mx - foot.x, ay = my - foot.y, obl = Math.hypot(ax, ay) / foot.z, dir = Math.atan2(ay, ax);
    const span = obl < .38 ? Math.PI : Math.max(.4, Math.atan(.4 / obl)), stepA = Math.PI / 120, sub = Math.max(1, Math.floor(pts.length / 2500));
    let best = null; const NT = 460, NS = 400;
    for (let a = dir - span; a <= dir + span; a += stepA) {
      const co = Math.cos(a), si = Math.sin(a), occ = new Uint8Array(NT * NS), len = new Uint16Array(NS);
      for (let i = 0; i < pts.length; i += sub) { const x = pts[i][0] - mx, y = pts[i][1] - my, t = Math.round((x * co + y * si) / 1.5 + NT / 2), s = Math.round((-x * si + y * co) / 1.5 + NS / 2); if (t >= 0 && t < NT && s > 0 && s < NS - 1 && !occ[s * NT + t]) { occ[s * NT + t] = 1; len[s]++; } }
      for (let s = 1; s < NS - 1; s++) { const v = len[s] + .25 * (len[s - 1] + len[s + 1]); if (!best || v > best.v) best = { v, a, s: (s - NS / 2) * 1.5 }; }
    }
    // Achse als Punkt + Richtung, Richtung zeigt vom Board weg (zum Flight)
    let co = Math.cos(best.a), si = Math.sin(best.a), ox = mx - si * best.s, oy = my + co * best.s;
    const at = (x, y) => { const u = Math.round(x * PX + HALF - .5), v = Math.round(y * PX + HALF - .5); return u >= 0 && v >= 0 && u < S && v < S ? D[v * S + u] : 0; };
    const slice = (t, half) => { let m = 0; for (let s = -half; s <= half; s += .5) { const v = at(ox + co * t - si * s, oy + si * t + co * s); if (v > m) m = v; } return m; };
    const width = t => { let n = 0; for (let s = -25; s <= 25; s++) if (at(ox + co * t - si * s, oy + si * t + co * s) > 30) n++; return n; };
    const ends = () => {
      let runs = [], cur = null;
      for (let t = -250; t <= 250; t += .5) { if (slice(t, 2) > 20) { if (!cur || t - cur[1] > 7) { cur = [t, t]; runs.push(cur); } else cur[1] = t; } }
      return runs.sort((p, q) => (q[1] - q[0]) - (p[1] - p[0]))[0];
    };
    let e = ends(); if (!e) return null;
    if (obl < .38) { // fast frontal: das dünnere Ende ist die Spitze
      const w = (a, b) => { let s = 0; for (let i = 0; i < 15; i++) s += width(a + (b - a) * i / 15); return s; };
      if (w(e[1] - 20, e[1]) < w(e[0], e[0] + 20) * .8) { co = -co; si = -si; e = ends(); }
    }
    for (let it = 0; it < 3; it++) { // Achse an Spitze und Barrel nachziehen
      const L = Math.min(75, (e[1] - e[0]) * .6); let sw = 0, st = 0, ss = 0, stt = 0, sts = 0;
      for (let t = e[0]; t < e[0] + L; t++) {
        let w = 0, m = 0, n = 0;
        for (let s = -6; s <= 6; s += .5) { const v = at(ox + co * t - si * s, oy + si * t + co * s); if (v > 24) { w += v; m += v * s; n++; } }
        if (!n || n > 20) continue; m /= w; sw++; st += t; ss += m; stt += t * t; sts += t * m;
      }
      if (sw < 12) break;
      const k = (sw * sts - st * ss) / (sw * stt - st * st), b = (ss - k * st) / sw; if (Math.abs(k) > .3) break;
      ox += -si * b; oy += co * b; const a = Math.atan2(si, co) + Math.atan(k); co = Math.cos(a); si = Math.sin(a);
      e = ends(); if (!e) return null;
    }
    const w = []; for (let t = e[0] + 1; t < e[0] + 18; t += 2) w.push(width(t)); w.sort((a, b) => a - b);
    // Unschärfe verlängert die Spitze je nach Kontrast: Sie endet dort, wo noch der halbe Unterschied zu sehen ist
    const lev = []; for (let t = e[0] + 1; t < e[0] + 4.5; t += .5) lev.push(slice(t, 1.5)); lev.sort((a, b) => a - b);
    const half = Math.max(20, lev[lev.length >> 1] * .5); let t0 = e[0]; while (t0 < e[0] + 2.5 && slice(t0, 1.5) < half) t0 += .25;
    const x = ox + co * t0, y = oy + si * t0;
    return { x, y, len: e[1] - t0, tipWidth: w[w.length >> 1], ox, oy, co, si, area: comp.area };
  }

  // Zeigt der Strich vom Board weg, wie es ein steckender Dart aus Sicht der Kamera tun muss?
  const outward = (d, foot) => { const x = d.x - foot.x, y = d.y - foot.y; return d.co * x + d.si * y > Math.hypot(x, y) * .97; };
  function detect(ref, cur, foot, max = 3, given, old, empty, like) {
    const { D, area } = given || diff(ref, cur), all = [];
    for (const c of components(D, 30).slice(0, 5)) {
      if (c.area < 110) break;
      if (c.area > 14000) continue;
      // Wackelt nur ein schon steckender Dart, liegt die Änderung überwiegend auf ihm
      if (old) { let hit = 0; for (const k of c.cells) if (old[(((k / C) | 0) * CELL + 2) * S + (k % C) * CELL + 2] > 30) hit++; hit /= c.cells.length; if (hit > .85 || hit > .6 && c.area < 900 || hit > .3 && c.area < 500) continue; }
      const d = findDart(D, c, foot);
      if (d) { d.mx = c.cells.reduce((a, k) => a + (k % C), 0) / c.cells.length * 2 + 1 - 230; d.my = c.cells.reduce((a, k) => a + ((k / C) | 0), 0) / c.cells.length * 2 + 1 - 230; d.cells = c.cells; all.push(d); }
    }
    // Barrel und Flight können als getrennte Flecken erscheinen: was hinter einer Spitze auf derselben Achse liegt, gehört dazu
    const good = all.filter(d => d.len >= 32 && (d.tipWidth <= 22 || like && d.area > d.len * 18));
    for (const a of good) for (const b of all) if (a !== b && !a.gone && !b.gone) {
      const x = b.mx - a.x, y = b.my - a.y, t = x * a.co + y * a.si, s = Math.abs(-x * a.si + y * a.co), t2 = (b.x - a.x) * a.co + (b.y - a.y) * a.si;
      if (t > 0 && t2 > 5 && t < 240 && s < 35) { b.gone = true; a.area += b.area; a.cells = a.cells.concat(b.cells); a.len = Math.max(a.len, t); }
    }
    const main = Math.max(0, ...good.filter(d => !d.gone).map(d => d.area));
    // Kein Dart: nur ein Strich an einer verschobenen Kante oder ein breiter Fleck wie eine Hand
    const darts = good.filter(d => !d.gone && d.area >= main * .3 && (d.area > d.len * 2.5 || d.area > d.len * 1.6 && d.len > 60 && d.tipWidth < 6 && outward(d, foot)) && (d.area < d.len * 40 || like && d.area < like.a * 1.3)).slice(0, max).map(d => {
      // Vordere Hälfte hinter einem anderen Dart versteckt: vom sichtbaren Flight auf die Spitze schließen. like = { h: Höhe des Dart-Endes über dem Board, a: Fläche } aus den bisherigen Würfen
      let part = false;
      if (like && d.area > d.len * 18) {
        const k = like.h / foot.z, X = d.x + d.co * d.len, Y = d.y + d.si * d.len, px = X * (1 - k) + foot.x * k, py = Y * (1 - k) + foot.y * k;   // Ende des Darts auf seinen Fußpunkt zurückgerechnet
        const L = Math.hypot(X - px, Y - py);
        if (L > 60 && d.len < L * .75) {
          part = true; const co = (X - px) / L, si = (Y - py) / L; let x = px, y = py, b = 1e9;   // ist neben dem vorderen Dart doch ein Stück der Spitze zu sehen?
          for (let v = -18; v <= 18; v++) for (let u = -18; u <= 18; u++) { const i = Math.round(HALF + (py + v) * PX) * S + Math.round(HALF + (px + u) * PX); if (D[i] > 30 && !(old && old[i] > 24)) { const t = u * co + v * si, s = Math.abs(-u * si + v * co); if (s < 12 && t < b && D[i + 1] > 30 && D[i + S] > 30) { b = t; x = px + u; y = py + v; } } }
          d = { ...d, x, y, co, si, len: L, tipWidth: 9 };
        }
      }
      const s = field((empty || ref).rgb, d.x, d.y);
      if (part) return { ...d, part, code: s.code, alt: s.alt, wire: s.wire, sure: false };
      return { ...d, code: s.code, alt: s.alt, wire: s.wire, sure: s.wire > 1.6 && d.len > 45 && d.tipWidth < 14 };
    });
    return { darts, area };
  }

  // Liegt die Spitze d an einer gemerkten Dartfläche?
  const near = (p, d) => p.some(i => Math.hypot((i % S + .5 - HALF) / PX - d.x, ((i / S | 0) + .5 - HALF) / PX - d.y) < 12);
  /* ---------- Ablauf: Ruhe, Bewegung, Dart, Board leer ---------- */
  class Tracker {
    constructor(pts, w, h, lens) {
      this.H0 = this.H = fromPoints(pts); this.w = w; this.h = h; this.W = makeWarp(this.H, w, h); this.foot = cameraFoot(this.H, w, h, lens);
      this.drift = 0; this.log = []; this.sizes = []; this.like = null; this.reset();
    }
    /* Bild des Board-Ausschnitts (RGBA); wird auf 64er-Raster gemittelt, damit Rauschen und Flimmern nicht als Bewegung gelten.
       true = jetzt ein volles Bild auswerten */
    motion(img) {
      const N = 64, g = new Float32Array(N * N), n = new Uint16Array(N * N);
      for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) { const c = ((y * N / img.height) | 0) * N + ((x * N / img.width) | 0), i = (y * img.width + x) * 4; g[c] += img.data[i] * .3 + img.data[i + 1] * .59 + img.data[i + 2] * .11; n[c]++; }
      let mean = 0; for (let i = 0; i < g.length; i++) { g[i] /= n[i] || 1; mean += g[i]; } mean /= g.length;
      const p = this.prev, pm = this.pmean; this.prev = g; this.pmean = mean; if (!p) return false;
      let ch = 0; const q = pm / (mean || 1);
      for (let i = 0; i < g.length; i++) if (Math.abs(g[i] * q - p[i]) > 9) ch++;
      this.level = ch / g.length;
      // Grundunruhe (Flimmern, zitternder Halter) lernen: ruhig ist, was nicht über dem üblichen Maß liegt
      this.hist.push(this.level); if (this.hist.length > 60) this.hist.shift();
      const base = [...this.hist].sort((a, b) => a - b)[this.hist.length >> 2];
      const calm = this.level <= Math.max(.002, Math.min(.05, base * 1.8));
      this.since++;
      if (!calm) { this.calm = 0; this.moved = true; } else { this.calm++; this.wait++; }
      const need = this.moved && this.calm >= 4 || this.calm >= 4 && this.wait > 25 || this.since > (base > .03 ? 10 : 30) && this.level < Math.max(.12, base * 1.6);
      if (!need && this.parts.length && this.moved && this.calm === 2) return 'peek';
      if (need) { this.moved = false; this.wait = this.since = 0; }
      return need;
    }
    reset() { this.ref = this.clean = this.prev = null; this.parts = []; this.seen = []; this.n = this.n || 0; this.pend = null; this.count = this.blocked = this.calm = this.wait = this.since = 0; this.moved = true; this.hist = []; }
    /* Entzerren und an einem Vergleichsbild ausrichten */
    align(data, ref, tries) {
      let best = null;
      for (const H0 of tries) {
        let H = H0, W = makeWarp(H, this.w, this.h), cur = warp(W, data), e = this.fit(cur, ref); const first = e; if (!best || e < best.e * .97) best = { cur, H, W, e };
        for (const d of [8, 5, 3, 2, 1, 1]) {
          const v = affineShift(ref, cur, d)?.map(q => -q); if (!v) break; const m = Math.max(...v.map(Math.abs)); if (m > 30 || m < .15 && d < 3) break; if (m < .15) continue;
          // Verschiebung in Pixeln -> Abbildung in Millimetern
          const k = 1 / PX, r = 1 / HALF, a = 1 + v[1] * r, b = v[2] * r, c = v[4] * r, f = 1 + v[5] * r, tx = v[0] * k, ty = v[3] * k;
          H = [H[0] * a + H[1] * c, H[0] * b + H[1] * f, H[0] * tx + H[1] * ty + H[2], H[3] * a + H[4] * c, H[3] * b + H[4] * f, H[3] * tx + H[4] * ty + H[5], H[6] * a + H[7] * c, H[6] * b + H[7] * f, H[6] * tx + H[7] * ty + H[8]];
          W = makeWarp(H, this.w, this.h); cur = warp(W, data); e = this.fit(cur, ref); if (e < best.e && e < first * .97) best = { cur, H, W, e }; else if (e > best.e * 1.5) break;
        }
      }
      return best;
    }
    take(data) {
      if (!this.ref) return warp(this.W, data);
      const b = this.align(data, this.ref.rgb, [this.H]); this.H = b.H; this.W = b.W; this.e = b.e;
      const o = map(this.H0, 0, 0), n = map(this.H, 0, 0); this.drift = Math.hypot(o[0] - n[0], o[1] - n[1]);
      return b.cur;
    }
    fit(cur, r) { let s = 0, n = 0; for (let i = 1; i < cur.length; i += 3 * 37) if (cur[i] && r[i]) { s += Math.min(40, Math.abs(cur[i] - r[i])); n++; } return s / (n || 1); }
    /* Steckende Darts, die in diesem Bild nicht mehr zu sehen sind: An ihrer Stelle sieht es wieder aus wie auf dem leeren Board */
    pulled(d) { return this.parts.filter(p => { let n = 0; for (const i of p) if (d[i] <= 30) n++; return n > p.length * .8; }); }
    remember(D, n) { // Fläche der neuen Darts merken
      const p = []; for (const c of components(D, 30).slice(0, n + 1)) if (c.area >= 110) for (const k of c.cells) { const o = ((k / C) | 0) * CELL * S + (k % C) * CELL; for (const q of [S + 1, 3 * S + 2]) if (D[o + q] > 30) p.push(o + q); }
      if (p.length) this.parts.push(p);
    }
    /* Für die Kontrolle beim Ziehen: Punkte entlang des Darts. free = lag beim Einschlag frei, die Messung ist also verlässlich */
    see(d, D, free) {
      const px = []; for (let t = 2; t < Math.min(d.len, 60); t += .5) { const i = (Math.round(HALF + (d.y + d.si * t) * PX) * S + Math.round(HALF + (d.x + d.co * t) * PX)); if (D[i] > 30) px.push(i); }
      if (free && !d.part && d.sure && d.len > 70 && d.area > d.len * 9) { // Maße der Darts lernen
        const X = d.x + d.co * d.len, Y = d.y + d.si * d.len, a = Math.hypot(d.x - this.foot.x, d.y - this.foot.y), b = Math.hypot(X - this.foot.x, Y - this.foot.y), h = this.foot.z * (1 - a / b);
        if (b > a && h > 60 && h < 220) { this.sizes.push([h, d.area]); if (this.sizes.length > 15) this.sizes.shift(); const m = k => this.sizes.map(z => z[k]).sort((p, q) => p - q)[this.sizes.length >> 1]; this.like = { h: m(0), a: m(1) }; }
      }
      d.id = ++this.n; this.seen.push({ id: d.id, x: d.x, y: d.y, code: d.code, px, free: free && !d.part, part: d.part });
    }
    /* Beim Ziehen geben die Darts den Blick auf verdeckte frei: übersehene nachtragen (add), verdeckt gemessene berichtigen (fix) */
    late(c, cur) {
      for (const s of this.seen) if (!s.gone && s.px.length > 8 && s.px.filter(i => c.D[i] <= 30).length > s.px.length * .66) s.gone = true;
      if (!this.seen.some(s => s.gone) || c.area > 9000) return null;
      const out = { add: [], fix: [] };
      for (const d of detect(this.clean, cur, this.foot, 3, c, null, this.clean).darts) {
        if (d.len < 50 || d.tipWidth > 12 || d.area < 300 || d.area > d.len * 26) continue;
        const far = s => Math.hypot(s.x - d.x, s.y - d.y), same = this.seen.find(s => far(s) < 5);
        if (same) {   // jetzt steht er allein: die neue Messung ist besser als die verdeckte
          if (!same.gone && !same.free && !this.seen.some(s => s !== same && !s.gone && far(s) < 30)) { same.free = true; if (d.code !== same.code && d.sure) { out.fix.push({ ...d, id: same.id, was: same.code }); same.code = d.code; } }
          continue;
        }
        const w = this.seen.filter(s => !s.free && !s.gone && far(s) < (s.part ? 120 : 60)).sort((a, b) => far(a) - far(b))[0];
        if (w) { w.x = d.x; w.y = d.y; w.free = true; if (w.code !== d.code) { out.fix.push({ ...d, id: w.id, was: w.code }); w.code = d.code; } }
        else if (this.seen.length < 3) {
          this.see(d, c.D, true); this.count++; const p = []; for (const k of d.cells) { const o = ((k / C) | 0) * CELL * S + (k % C) * CELL; for (const q of [S + 1, 3 * S + 2]) if (c.D[o + q] > 30) p.push(o + q); } if (p.length) this.parts.push(p);
          out.add.push(d);
        }
      }
      return out.add.length || out.fix.length ? out : null;
    }
    /* Wie gut steht die Kamera? light = Helligkeit der hellen Felder, tilt = 1 von vorn bis 0 von der Seite, px = Bildpunkte je mm */
    quality() {
      const L = []; let lo = 1e9, hi = 0; for (let a = 0; a < 180; a += 6) { const p = map(this.H, ...polar(170, a)), q = map(this.H, ...polar(170, a + 180)), d = Math.hypot(p[0] - q[0], p[1] - q[1]); lo = Math.min(lo, d); hi = Math.max(hi, d); }
      for (let a = 0; a < 360; a += 18) { const [x, y] = polar(135, a), i = (Math.round(HALF + y * PX) * S + Math.round(HALF + x * PX)) * 3, c = this.clean.rgb; L.push((c[i] + c[i + 1] + c[i + 2]) / 3); }
      return { light: L.sort((a, b) => b - a)[5], tilt: lo / (hi || 1), px: lo / 340 };
    }
    empty(cur) { this.ref = this.clean = prepare(cur); this.count = this.blocked = 0; this.parts = []; this.seen = []; this.pend = null; }
    /* peek: kurzer ruhiger Moment beim Ziehen, nur auf gezogene und verdeckte Darts schauen */
    process(data, peek) {
      if (!this.ref) { this.H = this.H0 = tune(this.H, this.w, this.h, data); this.W = makeWarp(this.H, this.w, this.h); this.empty(warp(this.W, data)); return { type: 'ready' }; }
      if (this.count) { // Sind alle Darts gezogen? Dabei kann sich das Board etwas gedreht haben, also eigens am leeren Board ausrichten.
        const b = this.align(data, this.clean.rgb, [this.H]), c = diff(this.clean, b.cur), gone = this.pulled(c.D); this.lb = b; this.lc = c;
        const all = this.parts.flat(), back = all.length ? all.filter(i => c.D[i] <= 30).length / all.length : 0;   // Anteil der Dartflächen, auf denen wieder Board zu sehen ist
        if (c.area < 170 || back > .6 && c.area < 9000 && (gone.length === this.parts.length || c.area < 1500 && !detect(this.clean, b.cur, this.foot, 3, c, null, this.clean).darts.some(d => d.len > 45 && d.tipWidth < 16 && this.parts.some(p => !gone.includes(p) && near(p, d))))) {
          const use = () => { this.H = b.H; this.W = b.W; };
          if (c.area < 170) { use(); this.empty(b.cur); return { type: 'clear' }; }
          const old = this.pend, d = old && diff(old, b.cur), dart = (ref, df) => detect(ref, b.cur, this.foot, 3, df, null, this.clean).darts.filter(d => d.len > 45 && d.tipWidth < 16 && d.area > 300);
          const next = (ref, darts, df) => { // schon der nächste Dart: das Ziehen dazwischen war nicht zu sehen
            use(); this.empty(ref.rgb); this.ref = prepare(b.cur); this.count = darts.length; this.remember(df.D, darts.length); for (const d of darts) this.see(d, df.D, true); return { type: 'darts', cleared: true, darts, before: ref.rgb, after: b.cur, area: df.area };
          };
          const big = components(c.D, 30)[0]?.area || 0;
          if (big < 600) { use(); this.empty(b.cur); return { type: 'clear' }; }   // nur Löcher, Schatten, Kanten
          if (peek) return { type: 'none' };
          if (d) { // der Rest war vorhin schon so: dann ist es anderes Licht und kein Dart
            if (d.area < 400) { use(); this.empty(b.cur); return { type: 'clear' }; }
            const g = d.area < 9000 ? dart(old, d) : []; if (g.length === 1) return next(old, g, d);
          } else { const g = dart(this.clean, c); if (g.length === 1 && g[0].sure && c.area < g[0].area * 1.15 && g[0].area > 600) return next(this.clean, g, c); }
          this.pend = prepare(b.cur); this.wait = 20;
          return { type: 'blocked', long: false };
        }
      }
      if (this.count) {
        const l = this.late(this.lc, this.lb.cur); if (l) { this.H = this.lb.H; this.W = this.lb.W; this.ref = prepare(this.lb.cur); this.blocked = 0; return { type: 'removed', late: l, before: this.clean.rgb, after: this.lb.cur }; }
      }
      if (peek) return { type: 'none' };
      this.pend = null;
      const cur = this.take(data), df = diff(this.ref, cur);
      if (this.count) {
        const c = diff(this.clean, cur), gone = this.pulled(c.D);
        if (gone.length && c.area < 9000) { this.parts = this.parts.filter(p => !gone.includes(p)); this.ref = prepare(cur); this.blocked = 0; return { type: 'removed' }; }
      }
      if (df.area < 110) { this.ref = prepare(cur); if (!this.count) this.clean = this.ref; this.blocked = 0; return { type: 'none' }; }
      if (df.area > 26000) { this.blocked++; return { type: 'blocked', long: this.blocked > 3 }; }
      const before = this.ref.rgb, old = this.count ? diff(this.clean, this.ref.rgb).D : null, r = detect(this.ref, cur, this.foot, 3, df, old, this.clean, old && this.like);
      if (!r.darts.length) {
        this.blocked++;
        if (df.area < 900 || this.blocked > 3 && df.area < 3000) { this.ref = prepare(cur); if (!this.count) this.clean = this.ref; this.blocked = 0; }
        return { type: 'unknown', area: df.area, long: this.blocked > 3 };
      }
      // Wer schon zieht, wirft nicht: dann ist es eine Hand oder ein bekannter Dart
      if (this.seen.some(s => s.gone)) return { type: 'unknown', area: df.area, long: false };
      this.blocked = 0; this.ref = prepare(cur); this.count += r.darts.length; this.remember(df.D, r.darts.length);
      for (const d of r.darts) { let n = 0; if (old) for (const k of d.cells) if (old[(((k / C) | 0) * CELL + 2) * S + (k % C) * CELL + 2] > 30) n++; this.see(d, df.D, r.darts.length === 1 && n < 3 && !this.seen.some(s => Math.hypot(s.x - d.x, s.y - d.y) < 30)); }
      return { type: 'darts', darts: r.darts, before, after: cur, area: df.area };
    }
  }

  const api = { ORDER, R, CAL, S, PX, HALF, polar, homography, map, fromPoints, cameraFoot, score, field, tune, autoCalibrate, refine, makeWarp, warp, prepare, diff, detect, affineShift, Tracker };
  if (typeof module !== 'undefined') module.exports = api; else root.Vision = api;
})(this);
