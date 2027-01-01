/* Eigenständige Version: Speicher auf dem Gerät, direkte Verbindung zwischen zwei Geräten (WebRTC), Sicherung. Ersetzt die Claude-Datenbank. */
window.Local = (() => {
  const KEY = 'dart.db', CFG = Object.assign({ host: '0.peerjs.com', port: 443, secure: true, path: '/' }, window.DART_PEER || {});
  const ls = { get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set(k, v) { localStorage.setItem(k, JSON.stringify(v)); } };
  /* Datenbank: {Pfad: {t: Zeit, d: Inhalt oder null (gelöscht)}}. Bei zwei Ständen gewinnt der neuere. */
  let data = ls.get(KEY, {}); const subs = new Set(), KEEP = ['match/current', 'settings/players', 'round/side'], TYPES = ['x01', 'cricket', 'clock', 'bob27', 'countup', 'shanghai', 'halve', 'killer', 'checkout'];
  const clean = v => typeof v === 'string' ? v.replace(/[<>"]/g, '').slice(0, 200000) : Array.isArray(v) ? v.map(clean) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [clean(k), clean(x)]).filter(([k]) => k !== '__proto__')) : typeof v === 'number' && !Number.isFinite(v) ? 0 : v;
  const str = (v, n = 60) => typeof v === 'string' && v.length <= n, arr = (v, n) => Array.isArray(v) && v.length <= n, num = v => v === undefined || v === null || typeof v === 'number';
  // Fremde Daten nur annehmen, wenn sie wirklich wie ein Spiel, Ergebnis oder Spielerliste aussehen
  function valid(p, d) {
    if (d === null) return /^games\/[\w-]{1,60}$/.test(p);
    if (typeof d !== 'object' || Array.isArray(d)) return false;
    if (p === 'settings/players') return arr(d.names, 200) && d.names.every(n => str(n));
    if (p === 'round/side') return str(d.id, 40);
    if (p === 'match/current') { const m = d.m; if (typeof d.ts !== 'number') return false; if (m === null) return true; if (!m || !str(m.id) || !TYPES.includes(m.type) || !arr(m.players, 8) || !m.players.length || !m.players.every(n => str(n)) || !arr(m.turns, 5000) || !m.turns.every(t => typeof t === 'string' && /^[SDTMB0-9,]*$/.test(t)) || m.online && !(str(m.online.code, 8) && arr(m.online.p, 8) && m.online.p.length === m.players.length && m.online.p.every(x => str(x, 40)))) return false; try { Engine.derive(m); return true; } catch { return false; } }
    if (/^games\/[\w-]{1,60}$/.test(p)) { if (d.id !== p.slice(6) || !arr(d.players, 8) || !d.players.length || !d.players.every(x => x && str(x.name)) || !num(d.winner)) return false; try { Engine.totals([d]); return true; } catch { return false; } }
    return false;
  }
  function save() { try { ls.set(KEY, data); return true; } catch { return false; } }
  const fire = ps => subs.forEach(s => ps.some(p => p === s.p || p.startsWith(s.p + '/')) && s.f());
  function put(p, d) { const t = Math.max(Date.now(), (data[p]?.t || 0) + 1); data[p] = { t, d }; if (!save()) throw Error('Speicher voll'); queueMicrotask(() => fire([p])); send({ k: 'set', e: { [p]: data[p] } }); }
  function merge(e) {
    const hit = []; if (!e || typeof e !== 'object') return hit;
    for (const [p, v] of Object.entries(e)) {
      if (!v || typeof v.t !== 'number' || v.t > Date.now() + 864e5) continue; const d = clean(v.d ?? null);
      if (!valid(p, d) || data[p] && (data[p].t > v.t || data[p].t === v.t && JSON.stringify(data[p].d) >= JSON.stringify(d))) continue;
      data[p] = { t: v.t, d }; hit.push(p);
    }
    if (hit.length) { save(); fire(hit); } return hit;
  }
  const snap = p => ({ id: p.split('/').pop(), exists: !!data[p] && data[p].d !== null, data: () => JSON.parse(JSON.stringify(data[p]?.d ?? null)), metadata: { fromCache: false } });
  const listen = (p, f) => { const s = { p, f }; subs.add(s); queueMicrotask(f); return () => subs.delete(s); };
  const doc = p => ({ get: async () => snap(p), set: async d => put(p, JSON.parse(JSON.stringify(d))), delete: async () => put(p, null), onSnapshot: n => listen(p, () => n(snap(p))) });
  const collection = c => { let by = null, dir = 1, max = 1e9; const q = { orderBy(k, d) { by = k; dir = d === 'desc' ? -1 : 1; return q; }, limit(n) { max = n; return q; }, onSnapshot: n => listen(c, () => { let d = Object.keys(data).filter(p => p.startsWith(c + '/') && data[p].d !== null).map(snap); if (by) d.sort((a, b) => { const x = a.data()[by], y = b.data()[by]; return (x < y ? -1 : x > y ? 1 : 0) * dir; }); n({ docs: d.slice(0, max), metadata: { fromCache: false } }); }) }; return q; };
  window.claude = { use: async n => n === 'db' ? { doc, collection } : null };

  /* ---------- Verbindung ---------- */
  const ABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => ABC[b % ABC.length]).join('');
  const norm = s => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '');
  /* Eine dauerhafte Verbindung: Ein Gerät (host) ist unter dem Code erreichbar, die anderen (guest) melden sich dort. Bricht sie ab, wird sie von allein neu aufgebaut.
     o: key = Speicherplatz, prefix, open(c), data(c, m), gone(c), change(Zustand) */
  function Link(o) {
    let link = ls.get(o.key, null), peer = null, state = link ? 'wait' : 'none', timer = 0, seen = 0; const conns = new Set();
    const pid = c => o.prefix + c, setState = s => { if (s !== state) { state = s; o.change(s); } }, live = () => [...conns].some(c => c.open);
    function send(m, c) { for (const x of c ? [c] : conns) if (x.open) try { x.send(JSON.stringify(m)); } catch {} }
    function wire(c) {
      c.on('open', () => { if (!link) return c.close(); conns.add(c); c.last = Date.now(); o.open(c); setState('live'); });
      c.on('data', raw => { c.last = Date.now(); let m; try { m = JSON.parse(raw); } catch { return; } if (m && typeof m === 'object' && m.k !== 'ping') o.data(c, m); });
      const gone = () => { if (!conns.delete(c)) return; o.gone?.(c); if (!conns.size && link) { setState('wait'); retry(); } }; c.on('close', gone); c.on('error', gone); c.drop = () => { c.close(); gone(); };
    }
    function retry(ms = 3000) { clearTimeout(timer); if (link) timer = setTimeout(start, ms); }
    function start() {
      clearTimeout(timer); if (!link || !window.Peer) return;
      if (live()) { if (link.role === 'host' && peer?.disconnected && !peer.destroyed) try { peer.reconnect(); } catch {} return; }
      if (peer && !peer.destroyed && !peer.disconnected && peer.open) { if (link.role === 'guest') dial(); return; }
      try { peer?.destroy(); } catch {}
      const p = peer = link.role === 'host' ? new Peer(pid(link.code), { ...CFG, debug: 0 }) : new Peer({ ...CFG, debug: 0 });
      p.on('open', () => { if (p === peer && link?.role === 'guest') dial(); });
      p.on('connection', c => p === peer && wire(c));
      p.on('error', e => { if (p !== peer) return; seen++; if (['network', 'server-error', 'socket-error', 'socket-closed', 'unavailable-id'].includes(e.type) && !conns.size) { try { p.destroy(); } catch {} } retry(e.type === 'peer-unavailable' ? 2500 : Math.min(12000, 2500 * seen)); });
      p.on('disconnected', () => { if (p === peer && !p.destroyed) retry(); });
      if (link.role === 'guest') retry(12000);
    }
    function dial() { const c = peer.connect(pid(link.code), { reliable: true }); wire(c); retry(9000); }
    function stop() { clearTimeout(timer); conns.forEach(c => c.close()); conns.clear(); try { peer?.destroy(); } catch {} peer = null; }
    function pair(role, code, extra = {}) { stop(); seen = 0; link = { role, code, ...extra }; ls.set(o.key, link); state = ''; setState('wait'); start(); }
    function unpair() { link = null; stop(); localStorage.removeItem(o.key); setState('none'); }
    setInterval(() => { send({ k: 'ping' }); for (const c of [...conns]) if (Date.now() - c.last > 15000) { c.drop(); retry(500); } }, 4000);
    addEventListener('online', () => { seen = 0; start(); }); document.addEventListener('visibilitychange', () => { if (!document.hidden) { seen = 0; conns.forEach(c => c.last = Math.max(c.last, Date.now() - 9000)); start(); } });
    setTimeout(start, 300);
    return { send, pair, unpair, conns, get state() { return state; }, get link() { return link; } };
  }

  /* Eigene Geräte: gleichen alles miteinander ab */
  let onchange = () => {};
  const share = () => Object.fromEntries(Object.entries(data).filter(([p]) => KEEP.includes(p) || p.startsWith('games/')));
  const own = Link({
    key: 'dart.link', prefix: 'dartz-', change: s => onchange(s), open: c => own.send({ k: 'all', e: share() }, c),
    data(c, m) { const hit = merge(m.e); if (hit.length) for (const x of own.conns) if (x !== c) own.send({ k: 'set', e: Object.fromEntries(hit.map(p => [p, data[p]])) }, x); }   // weitere Geräte
  });
  const send = m => own.send(m);

  /* Online-Runde mit Freunden: überträgt nur Namen und den Stand des gemeinsamen Spiels, keine Statistik. Der Gastgeber verteilt an alle. */
  const round = (() => {
    let room = ls.get('dart.room', []), on = { change() {}, state() {}, left() {}, end() {}, hello() {} };
    const MAX = 8, short = (v, n) => typeof v === 'string' ? clean(v).trim().slice(0, n) : '', host = () => L.link?.role === 'host';
    const setRoom = r => { room = r; ls.set('dart.room', room); on.change(); };
    const tell = () => { L.send({ k: 'room', p: room }); on.change(); };
    const L = Link({
      key: 'dart.round', prefix: 'dartzr-', change: () => on.change(),
      open(c) { if (!host()) L.send({ k: 'hi', id: L.link.id, name: L.link.name }, c); },
      gone(c) { if (!host()) return setRoom(room.map(p => p.id === L.link?.id ? p : { ...p, on: false })); if (c.who && ![...L.conns].some(x => x.who === c.who)) { setRoom(room.map(p => p.id === c.who ? { ...p, on: false } : p)); tell(); } },
      data(c, m) {
        if (host()) {
          if (m.k === 'hi') {
            const id = short(m.id, 40), name = short(m.name, 18) || 'Gast', old = room.find(p => p.id === id); if (!id || id === L.link.id) return c.drop();
            if (!old && room.length >= MAX) { L.send({ k: 'full' }, c); return setTimeout(() => c.drop(), 500); }
            c.who = id; for (const x of [...L.conns]) if (x !== c && x.who === id) { L.conns.delete(x); x.close(); }
            setRoom(old ? room.map(p => p.id === id ? { id, name, on: true } : p) : [...room, { id, name, on: true }]); tell(); return on.hello(old ? '' : name);
          }
          if (!c.who) return;
          if (m.k === 'bye') { const p = room.find(x => x.id === c.who); setRoom(room.filter(x => x.id !== c.who)); c.who = ''; tell(); return on.left(p?.name || 'Gast', null); }
        } else {
          if (m.k === 'room' && arr(m.p, MAX)) return setRoom(m.p.map(p => ({ id: short(p?.id, 40), name: short(p?.name, 18) || 'Gast', on: p?.on === true })).filter(p => p.id)), on.hello('');
          if (m.k === 'bye' || m.k === 'full') { L.unpair(); setRoom([]); return on.end(m.k); }
        }
        if (m.k === 'left') { const who = host() ? room.find(x => x.id === c.who)?.name : short(m.who, 18); if (host()) for (const x of L.conns) if (x !== c) L.send({ k: 'left', id: short(m.id, 60), who }, x); return on.left(who || 'Gast', short(m.id, 60)); }
        if (m.k === 'st') { const s = clean(m.s); if (s && s.m && s.ts < Date.now() + 864e5 && valid('match/current', s) && s.m.online?.code === L.link?.code) on.state(s, c.who || ''); }
      }
    });
    return {
      on, get active() { return !!L.link; }, get role() { return L.link?.role; }, get code() { return L.link?.code; }, get live() { return L.state === 'live'; }, get room() { return room; }, get id() { return L.link?.id; },
      create(id, name) { room = [{ id, name, on: true }]; ls.set('dart.room', room); L.pair('host', newCode(), { id, name }); },
      join(code, id, name) { room = [{ id, name, on: true }]; ls.set('dart.room', room); L.pair('guest', code, { id, name }); },
      leave() { L.send({ k: 'bye' }); setTimeout(() => { L.unpair(); setRoom([]); }, 150); },
      state: s => L.send({ k: 'st', s }), left: id => L.send({ k: 'left', id, who: L.link?.name })
    };
  })();
  const invited = () => { const m = /[#&]d=([A-Za-z0-9]{8})\b/.exec(location.hash); if (m) { window.history.replaceState(null, '', location.pathname + location.search); return norm(m[1]); } return ''; };
  function qr(text) { const q = qrcode(0, 'M'); q.addData(text); q.make(); const n = q.getModuleCount(); let d = ''; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`; return `<svg class="qr" viewBox="-3 -3 ${n + 6} ${n + 6}" role="img" aria-label="QR-Code"><path fill="#fff" d="M-3-3h${n + 6}v${n + 6}H-3z"/><path d="${d}"/></svg>`; }

  /* ---------- Sicherung ---------- */
  async function backup() {
    const f = new File([JSON.stringify({ app: 'dart-zaehler', v: 1, e: share() })], `dart-sicherung-${new Date().toISOString().slice(0, 10)}.json`, { type: 'application/json' });
    if (navigator.canShare?.({ files: [f] }) && matchMedia('(pointer:coarse)').matches) { try { await navigator.share({ files: [f] }); return true; } catch (e) { if (e.name === 'AbortError') return false; } }
    const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 9000); return true;
  }
  function restore(text) { const j = JSON.parse(text); if (j.app !== 'dart-zaehler') throw Error('fremd'); const e = { ...j.e }; delete e['match/current']; delete e['round/side']; const hit = merge(e); send({ k: 'all', e: share() }); return hit.filter(p => p.startsWith('games/')).length; }

  navigator.storage?.persist?.().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol !== 'file:') addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  return { qr, newCode, norm, pair: own.pair, unpair: own.unpair, round, backup, restore, invited, get state() { return own.state; }, get link() { return own.link; }, set onchange(f) { onchange = f; }, installed: navigator.standalone === true || matchMedia('(display-mode: standalone)').matches, _data: () => data, _merge: merge };
})();
