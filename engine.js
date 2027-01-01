/* Spielregeln. Ein Match besteht aus Einstellungen und Aufnahmen ("T20,S5,M"); alles andere wird daraus berechnet.
   Die letzte Aufnahme in m.turns ist immer die offene. */
(function (root) {
  const value = c => c === 'M' ? 0 : c === 'SB' ? 25 : c === 'DB' ? 50 : ({ S: 1, D: 2, T: 3 })[c[0]] * +c.slice(1);
  const label = c => c === 'M' ? '0' : c === 'SB' ? '25' : c === 'DB' ? 'Bull' : c[0] === 'S' ? c.slice(1) : c;
  const isDouble = c => c[0] === 'D';
  const okOut = (c, out) => out === 'S' || isDouble(c) || (out === 'M' && c[0] === 'T');
  const list = t => t ? t.split(',') : [];
  const FIELDS = ['20', '19', '18', '17', '16', '15', 'B'];

  const ALL = []; for (let n = 20; n; n--) ALL.push('S' + n, 'T' + n, 'D' + n); ALL.push('SB', 'DB');
  const FAV = [20, 16, 18, 12, 10, 8, 14, 6, 4, 2];
  const lastCost = c => { if (c === 'DB') return 9; const n = +c.slice(1), i = FAV.indexOf(n); return c[0] === 'D' ? (i < 0 ? 12 : i) : c[0] === 'T' ? 6 + (20 - n) * .5 : 3 + (20 - n) * .1; };
  const setCost = c => c === 'SB' ? 6 : c === 'DB' ? 8 : ({ S: 0, T: 2, D: 9 })[c[0]] + (20 - +c.slice(1)) * .35;
  const memo = {};
  function checkout(rem, darts, out) {
    const k = rem + '/' + darts + out; if (k in memo) return memo[k];
    if (rem < 1 || rem > 180) return memo[k] = null;
    for (let n = 1; n <= darts; n++) {
      let best = null;
      const go = (r, left, path, cost) => {
        for (const c of ALL) {
          const v = value(c);
          if (left === 1) { if (v === r && okOut(c, out)) { const t = cost + lastCost(c); if (!best || t < best.t) best = { t, p: [...path, c] }; } }
          else if (v < r) go(r - v, left - 1, [...path, c], cost + setCost(c));
        }
      };
      go(rem, n, [], 0); if (best) return memo[k] = best.p;
    }
    return memo[k] = null;
  }

  function derive(m) {
    if (m.type !== 'x01' && m.type !== 'cricket') return modes(m);
    const cricket = m.type === 'cricket', N = m.players.length;
    const P = m.players.map(name => ({ name, seg: {}, legs: 0, sets: 0, won: 0, inn: false, rem: m.start, points: 0, darts: 0, s180: 0, s140: 0, s100: 0, s60: 0, f9p: 0, f9d: 0, dt: 0, dh: 0, high: 0, finish: 0, best: 0, marks: 0, legDarts: 0, m: {}, cr: 0, last: null }));
    const fresh = () => P.forEach(p => { p.rem = m.start; p.inn = m.in !== 'D'; p.legDarts = 0; p.cr = 0; p.m = Object.fromEntries(FIELDS.map(f => [f, 0])); p.last = null; });
    fresh();
    let leg = 0, cur = 0, winner = -1, open = null;
    m.turns.forEach((t, i) => {
      const p = P[cur], D = list(t), done = i < m.turns.length - 1; let sum = 0, bust = false, won = false, used = 0, marks = 0; const rem0 = p.rem;
      for (const c of D) {
        if (bust || won) break; used++; p.seg[c] = (p.seg[c] || 0) + 1;
        if (!p.inn && isDouble(c)) p.inn = true;
        const v = p.inn || cricket ? value(c) : 0;
        if (cricket) {
          const f = c === 'M' ? null : /B$/.test(c) ? 'B' : c.slice(1); if (!f || !(f in p.m)) continue;
          for (let k = c === 'SB' ? 1 : c === 'DB' ? 2 : ({ S: 1, D: 2, T: 3 })[c[0]]; k; k--) {
            if (p.m[f] < 3) { p.m[f]++; marks++; }
            else if (m.variant !== 'none' && P.some(o => o !== p && o.m[f] < 3)) { const w = f === 'B' ? 25 : +f; if (m.variant === 'cut') P.forEach(o => { if (o !== p && o.m[f] < 3) o.cr += w; }); else p.cr += w; sum += w; marks++; }
          }
          won = FIELDS.every(f => p.m[f] >= 3) && P.every(o => o === p || (m.variant === 'cut' ? p.cr <= o.cr : p.cr >= o.cr));
        } else {
          const r = p.rem - v; sum += v;
          // Doppelversuch: Rest ist mit einem Doppel fertig (Bull nur, wenn auch dort getroffen wurde)
          if (m.out === 'D' && (p.rem <= 40 && p.rem % 2 === 0 || p.rem === 50 && /B$/.test(c))) { p.dt++; if (r === 0 && isDouble(c)) p.dh++; }
          if (!p.inn) continue;
          if (r < 0 || (r === 0 && !okOut(c, m.out)) || (r === 1 && m.out !== 'S')) { bust = true; sum = 0; p.rem = rem0; }
          else { p.rem = r; won = r === 0; }
        }
      }
      const n = won ? used : done ? 3 : used;
      const early = Math.min(n, Math.max(0, 9 - p.legDarts)); if (early) { p.f9p += sum; p.f9d += early; }
      p.darts += n; p.legDarts += n; p.points += sum; p.marks += marks;
      if (done || won) { if (sum === 180) p.s180++; else if (sum >= 140) p.s140++; else if (sum >= 100) p.s100++; else if (sum >= 60) p.s60++; p.high = Math.max(p.high, sum); }
      if (won) { p.legs++; p.won++; if (!cricket) p.finish = Math.max(p.finish, rem0); if (!p.best || p.legDarts < p.best) p.best = p.legDarts; if (p.legs >= m.legs) { p.sets++; if (p.sets >= (m.sets || 1)) winner = cur; } }
      const info = { player: cur, darts: D, sum, bust, won, used, rem: p.rem, full: bust || won || D.length >= 3 };
      if (!done) { open = info; return; }
      p.last = info;
      if (won && winner < 0) { if (p.legs >= m.legs) P.forEach(o => { o.legs = 0; }); leg++; cur = leg % N; fresh(); } else if (winner < 0) cur = (cur + 1) % N;
    });
    P.forEach(p => { p.avg = p.darts ? (cricket ? p.marks : p.points) * 3 / p.darts : 0; });
    const hint = !cricket && !open.full && P[cur].inn ? checkout(P[cur].rem, 3 - open.darts.length, m.out) : null;
    return { P, cur, leg, open, winner, hint, cricket };
  }

  /* Ergebnis zum Speichern und Summen über mehrere Spiele */
  const KEYS = ['darts', 'points', 'marks', 'f9p', 'f9d', 'dt', 'dh', 's180', 's140', 's100', 's60'], MAXI = ['high', 'finish'];
  const result = m => { const d = derive(m); return { id: m.id, date: Date.now(), type: m.type, game: title(m), out: m.out, winner: d.tie ? -1 : d.winner, tie: !!d.tie, players: d.P.map((p, i) => ({ name: p.name, seg: p.seg, bot: !!(m.bots || {})[i], show: d.mode ? p.show : 0, legs: (m.sets || 1) > 1 ? p.sets : p.legs, won: p.won, best: p.best, avg: +p.avg.toFixed(2), ...Object.fromEntries([...KEYS, ...MAXI].map(k => [k, p[k] || 0])) })) }; };
  function totals(games) {
    const T = new Map();
    for (const g of games) g.players.forEach((p, i) => {
      if (p.bot) return;
      const id = String(p.name).trim().toLowerCase(); if (!T.has(id)) T.set(id, { name: p.name, games: 0, wins: 0, legs: 0, best: 0, high: 0, finish: 0, cd: 0, cm: 0, bests: {}, seg: { all: {}, x01: {}, cricket: {}, other: {} }, ...Object.fromEntries(KEYS.map(k => [k, 0])) });
      const t = T.get(id); t.games++; t.legs += p.won ?? p.legs ?? 0; if (g.winner === i) t.wins++;
      const grp = !g.type ? (/Cricket/.test(g.game) ? 'cricket' : 'x01') : g.type === 'x01' || g.type === 'cricket' ? g.type : 'other';
      for (const [c, n] of Object.entries(p.seg || {})) for (const k of ['all', grp]) t.seg[k][c] = (t.seg[k][c] || 0) + n;
      if (g.type && g.type !== 'x01' && g.type !== 'cricket') { // Clock: wenigste Darts, sonst höchster Stand
        const v = g.type === 'clock' ? (g.winner === i ? p.darts : 0) : g.type === 'killer' ? 0 : p.show, o = t.bests[g.game];
        if (v && (o === undefined || (g.type === 'clock' ? v < o : v > o))) t.bests[g.game] = v; return;
      }
      if (/Cricket/.test(g.game)) { t.cd += p.darts || 0; t.cm += p.marks || 0; return; }
      for (const k of KEYS) t[k] += p[k] || 0; for (const k of MAXI) t[k] = Math.max(t[k], p[k] || 0);
      if (p.best && g.game === '501' && (!t.best || p.best < t.best)) t.best = p.best;
    });
    return [...T.values()].sort((a, b) => b.games - a.games || b.wins - a.wins);
  }

  /* ---------- Trainings- und Partyspiele ---------- */
  const HALVE = ['15', '16', 'D', '17', '18', 'T', '19', '20', 'B'], ROUNDS = { bob27: 21, countup: 8, shanghai: 7, halve: 9, checkout: 10 };
  const num = c => c === 'M' ? 0 : /B$/.test(c) ? 25 : +c.slice(1), mult = c => c === 'M' ? 0 : c === 'SB' ? 1 : c === 'DB' ? 2 : ({ S: 1, D: 2, T: 3 })[c[0]];
  const tname = t => t === 'B' || t === 25 ? 'Bull' : t === 'D' ? 'beliebiges Double' : t === 'T' ? 'beliebiges Triple' : String(t);
  function modes(m) {
    const N = m.players.length, ty = m.type, max = ROUNDS[ty] || 0;
    const P = m.players.map((name, i) => ({ name, seg: {}, legs: 0, sets: 0, won: 0, darts: 0, legDarts: 0, score: ty === 'bob27' ? 27 : ty === 'halve' ? 40 : 0, pos: 1, hits: 0, out: false, lives: 3, killer: false, num: (m.nums || [])[i], turns: 0, last: null, best: 0 }));
    let cur = 0, winner = -1, tie = false, open = null; const T = m.turns.length;
    const over = () => { // Rundenspiele: höchster Stand gewinnt
      const top = Math.max(...P.filter(p => !p.out || ty !== 'bob27').map(p => p.score), -1e9), w = P.map((p, i) => p.score === top && !p.out ? i : -1).filter(i => i >= 0);
      winner = w.length ? w[0] : 0; tie = w.length > 1;
    };
    m.turns.forEach((t, i) => {
      const p = P[cur], D = list(t), done = i < T - 1, r = p.turns; let sum = 0, won = false, used = 0, hit = 0, rem = ty === 'checkout' ? m.list[r] : 0, bust = false; const kinds = {};
      for (const c of D) {
        if (won || bust) break; used++; p.seg[c] = (p.seg[c] || 0) + 1; const n = num(c), k = mult(c), v = value(c);
        if (ty === 'clock') { if (n === (p.pos === 21 ? 25 : p.pos)) { p.pos++; hit++; if (p.pos > 21) won = true; } }
        else if (ty === 'bob27') { if (k === 2 && n === (r === 20 ? 25 : r + 1)) { hit++; sum += v; p.score += v; } }
        else if (ty === 'countup') { sum += v; p.score += v; }
        else if (ty === 'shanghai') { if (n === r + 1) { hit++; sum += v; p.score += v; kinds[k] = 1; if (kinds[1] && kinds[2] && kinds[3]) won = true; } }
        else if (ty === 'halve') { const g = HALVE[r]; if (g === 'D' ? k === 2 : g === 'T' ? k === 3 : g === 'B' ? n === 25 : n === +g) { hit++; sum += v; p.score += v; } }
        else if (ty === 'checkout') { rem -= v; if (rem === 0 && isDouble(c)) { won = true; hit++; p.score++; } else if (rem < 2) bust = true; }
        else if (ty === 'killer' && k === 2) {
          if (n === p.num) { hit++; if (!p.killer) p.killer = true; else if (--p.lives <= 0) { p.out = true; bust = true; } }
          else if (p.killer) { const o = P.find(q => q.num === n && !q.out); if (o) { hit++; if (--o.lives <= 0) o.out = true; } }
          if (P.filter(q => !q.out).length === 1) { winner = P.findIndex(q => !q.out); won = true; }
        }
      }
      p.darts += done ? (won ? used : 3) : used; p.hits += hit;
      if (ty === 'clock' && won || ty === 'shanghai' && won) winner = cur;
      const info = { player: cur, darts: D, sum, bust, won: won && winner >= 0, used, full: won || bust || D.length >= 3, rem, hit };
      if (!done) { open = info; return; }
      if (winner >= 0) return;
      if (ty === 'bob27' && !hit) { const v = r === 20 ? 50 : 2 * (r + 1); p.score -= v; info.sum = -v; if (p.score <= 0) p.out = true; }
      if (ty === 'halve' && !hit) { const h = Math.ceil(p.score / 2); info.sum = h - p.score; p.score = h; }
      p.last = info; p.turns++;
      const can = q => !q.out && (!max || q.turns < max);
      if (!P.some(can)) { over(); return; }
      do cur = (cur + 1) % N; while (!can(P[cur]));
    });
    if (!open || winner >= 0 && !open.darts.length) open = open || { player: cur, darts: [], sum: 0, full: true };
    const p = P[cur], r = Math.min(p.turns, (max || 1) - 1);
    P.forEach(q => { q.avg = q.darts ? q.score * 3 / q.darts : 0; q.show = ty === 'clock' ? (q.pos > 21 ? 'Fertig' : q.pos === 21 ? 'Bull' : q.pos) : ty === 'killer' ? q.lives : q.score; });
    const target = { clock: () => 'Ziel: ' + (p.pos > 20 ? 'Bull' : p.pos), bob27: () => 'Ziel: ' + (r === 20 ? 'Bull' : 'D' + (r + 1)), countup: () => 'So viele Punkte wie möglich', shanghai: () => `Ziel: ${r + 1} als Single, Double und Triple`, halve: () => 'Ziel: ' + tname(HALVE[r]), checkout: () => 'Rest ' + open.rem, killer: () => p.killer ? 'Killer: triff die Doubles der anderen' : `Triff dein Double: D${p.num}` }[ty]();
    const hint = ty === 'checkout' && !open.full ? checkout(open.rem, 3 - open.darts.length, 'D') : null;
    return { P, cur, leg: 0, open, winner, tie, hint, cricket: false, mode: ty, text: (max ? `Runde ${r + 1} von ${max}. ` : '') + target };
  }

  // Änderungen geben ein neues Match zurück
  const withLast = (m, D) => ({ ...m, turns: [...m.turns.slice(0, -1), D.join(',')] });
  const last = m => list(m.turns[m.turns.length - 1]);
  const add = (m, c) => derive(m).open.full ? m : withLast(m, [...last(m), c]);
  const replace = (m, i, c) => { const D = last(m); D[i] = c; return withLast(m, D); };
  const remove = (m, i) => { const D = last(m); D.splice(i, 1); return withLast(m, D); };
  const next = m => derive(m).winner >= 0 ? m : { ...m, turns: [...m.turns, ''] };
  function undo(m) {
    const D = last(m);
    if (D.length) return withLast(m, D.slice(0, -1));
    return m.turns.length > 1 ? { ...m, turns: m.turns.slice(0, -1) } : m;   // vorige Aufnahme wieder öffnen
  }
  const create = o => ({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), type: o.type, start: o.start, out: o.out, legs: o.legs, players: o.players, sets: o.sets || 1, in: o.in || 'S', variant: o.variant || 'std', bots: o.bots || {}, host: o.host || '', ...(o.type === 'killer' ? { nums: shuffle(Array.from({ length: 20 }, (_, i) => i + 1)).slice(0, o.players.length) } : {}), ...(o.type === 'checkout' ? { list: Array.from({ length: 10 }, () => { let n; do n = 2 + Math.floor(Math.random() * 119); while (!checkout(n, 3, 'D')); return n; }) } : {}), turns: [''] });
  const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const TITLES = { clock: 'Around the Clock', bob27: 'Bob’s 27', countup: 'Count Up', shanghai: 'Shanghai', halve: 'Halve It', killer: 'Killer', checkout: 'Checkout-Training' };
  const title = m => m.type === 'x01' ? String(m.start) : m.type === 'cricket' ? ({ none: 'Cricket ohne Punkte', cut: 'Cut-Throat Cricket' })[m.variant] || 'Cricket' : TITLES[m.type];

  const api = { value, label, checkout, derive, add, replace, remove, next, undo, create, result, totals, title, shuffle, FIELDS };
  if (typeof module !== 'undefined') module.exports = api; else root.Engine = api;
})(this);
