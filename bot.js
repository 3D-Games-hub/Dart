/* Computergegner: zielt wie ein Mensch und streut je nach Stufe (Streuung in Millimetern). */
(function (root) {
  const E = root.Engine || require('./engine.js'), V = root.Vision || require('./vision.js');
  // Stufe -> Streuung; die Schnitte daneben sind mit 501 Double Out simuliert
  const LEVELS = [{ s: 25.5, avg: 30 }, { s: 20, avg: 40 }, { s: 16, avg: 50 }, { s: 12.8, avg: 60 }, { s: 10.7, avg: 70 }, { s: 9.2, avg: 80 }, { s: 7.3, avg: 88 }];
  function point(c) {
    if (/B$/.test(c)) return [0, 0]; const i = V.ORDER.indexOf(+c.slice(1));
    return V.polar({ S: 135, D: 166, T: 103 }[c[0]], i * 18);
  }
  function aim(m) {
    const d = E.derive(m), p = d.P[d.cur];
    if (d.cricket) {
      const mine = E.FIELDS.find(f => p.m[f] < 3), pts = E.FIELDS.find(f => p.m[f] >= 3 && d.P.some(o => o !== p && o.m[f] < 3));
      const behind = m.variant !== 'none' && d.P.some(o => o !== p && (m.variant === 'cut' ? o.cr < p.cr : o.cr > p.cr)), f = behind && pts ? pts : mine || pts || 'B';
      return f === 'B' ? 'DB' : 'T' + f;
    }
    if (d.hint) return d.hint[0];
    if (!p.inn) return 'D20';
    if (p.rem > 180) return 'T20';
    for (const left of [40, 32, 36, 24, 20, 16, 8, 4, 2]) { const v = p.rem - left; if (v >= 1 && v <= 20) return 'S' + v; }
    return p.rem > 62 ? 'T20' : 'S1';
  }
  const gauss = r => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  function dart(m, level, rnd = Math.random) { const s = LEVELS[level].s, [x, y] = point(aim(m)); return V.score(x + gauss(rnd) * s, y + gauss(rnd) * s).code; }
  const api = { LEVELS, dart, aim }; if (typeof module !== 'undefined') module.exports = api; else root.Bot = api;
})(this);
