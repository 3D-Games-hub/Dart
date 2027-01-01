{
const L = window.Local;   // nur in der eigenständigen Version vorhanden
const E = window.Engine, B = window.Bot, V = window.Vision, $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const store = { get(k, d) { try { return JSON.parse(localStorage.getItem('dart.' + k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem('dart.' + k, JSON.stringify(v)); } catch {} } };
const nf = v => v.toFixed(1).replace('.', ','), av = v => nf(unit === 'ppd' ? v / 3 : v);   // av: X01-Schnitt in der gewählten Einheit
const NAMES = { D: 'Double Out', S: 'Single Out', M: 'Master Out' };

/* ---------- Zustand und Übertragung ---------- */
let state = store.get('state', { ts: 0, m: null });      // m = laufendes Match, ts = letzte Änderung
let set = Object.assign({ start: '501', in: 'S', out: 'D', legs: 2, sets: 1, order: 'fix', players: [{ name: 'Spieler 1' }, { name: 'Spieler 2' }] }, store.get('setup', {}));
set.players = set.players.slice(0, set.n || 8).map(p => typeof p === 'string' ? { name: p } : p); delete set.n;
const me = store.get('device', '') || Math.random().toString(36).slice(2); store.set('device', me);
let view0 = 'home', game = null, unit = store.get('unit', 'ppr'), roster = store.get('roster', []);   // Seite im Startbereich, gewähltes Spiel, Schnitt je Dart/Aufnahme, gespeicherte Spieler
let db = null, assets = null, synced = false, saving = false, history = store.get('history', []);
let mult = 'S', sel = -1, pad = ['keys', 'board', 'none'].includes(store.get('pad')) ? store.get('pad') : 'keys', voice = store.get('voice', false), keepShots = store.get('shots', false), lastShot = {};

/* Automatisch weiter: full = Sekunden nach voller Aufnahme, idle = Sekunden ohne neuen Dart (0 = aus) */
let auto = { on: true, full: 5, idle: 30, ...store.get('auto', {}) }, mine = false, hold = false, reopened = false;   // mine: letzte Eingabe kam von diesem Gerät; hold: nach „Zurück“ erst wieder zählen, wenn etwas eingegeben wird
const stepBack = m => { if (!mayUndo(m)) return toast('Du kannst nur deine eigenen Darts zurücknehmen'); hold = true; change(E.undo(m)); };
function change(m) { const old = state.m; state = { ts: Math.max(Date.now(), state.ts + 1), m }; sel = -1; mine = true; changed(old); push(); }
// Stand von einem anderen Gerät übernehmen
function take(r) { const old = state.m; state = JSON.parse(JSON.stringify(r)); sel = -1; mine = false; hold = old?.id === state.m?.id && state.m?.turns.join(',').length < old.turns.join(',').length; reopened = false; changed(old); }
function changed(old) { store.set('state', state); roundSync(old); speak(old, state.m); render(); }
async function push() {
  if (!db || !synced || saving) return;
  saving = true;
  try { let ts; do { ts = state.ts; await db.doc('match/current').set(JSON.parse(JSON.stringify(state))); } while (ts !== state.ts); net('live'); }
  catch (e) { net('off'); setTimeout(push, 4000); }
  saving = false;
}
let netState = 'wait';
function net(s) { if (s !== netState) { netState = s; render(); } }
async function connect() {
  const c = window.claude; if (!c?.use) return net('off');
  c.use('assets').then(a => { assets = a; }).catch(() => {});
  db = await c.use('db').catch(() => null); if (!db) return net('off');
  const t = setTimeout(() => net('off'), 10000);
  db.doc('match/current').onSnapshot(s => {
    if (s.metadata.fromCache) return;
    clearTimeout(t); const first = !synced; synced = true; net('live');
    const r = s.exists ? s.data() : null;
    if (r && r.ts > state.ts) { take(r); }
    else if (first && state.ts > (r ? r.ts : 0)) push();
  }, () => { clearTimeout(t); db = null; net('off'); });
  db.doc('settings/players').onSnapshot(s => { if (s.exists && Array.isArray(s.data().names)) { roster = s.data().names.map(String); store.set('roster', roster); if (view0 === 'players' && !$('t-page').contains(document.activeElement)) renderPage(); } }, () => {});
  if (L) db.doc('round/side').onSnapshot(s => { if (s.exists && s.data().id) { side = s.data().id; store.set('side', side); render(); } });
  db.collection('games').orderBy('date', 'desc').limit(500).onSnapshot(s => { if (s.metadata.fromCache && !s.docs.length) return; history = s.docs.map(d => d.data()); store.set('history', history); renderHist(); }, () => {});
}

/* ---------- Online gegen Freunde (nur eigenständige Version) ----------
   Ein Online-Spiel trägt m.online = {code, p: [Kennung je Spieler]}. Jede Seite gibt nur für ihre eigenen Spieler ein.
   side = Kennung dieser Seite; das gekoppelte iPad übernimmt sie vom iPhone und darf deshalb dasselbe. */
const R = L?.round; let side = store.get('side', me), gone = store.get('left', ''), offer = null, echo = 0;   // gone = verlassenes Spiel, offer = Spiel, in das man einsteigen kann
const owns = (m, i) => !m.online || m.online.p[i] === side;
const roomOf = (m, i) => R?.active && m.online?.code === R.code ? R.room.find(p => p.id === m.online.p[i]) : null;
const away = (m, i) => !owns(m, i) && roomOf(m, i)?.on === false;
function mayUndo(m) { if (!m.online) return true; const d = E.derive(m); return d.open.darts.length || d.winner >= 0 ? owns(m, d.cur) : !!lastTurn(m, d); }
const guests = () => R?.active ? R.room.filter(p => p.on) : [];
// Mitspieler der laufenden Runde; gleiche Namen bekommen eine Nummer, damit die Statistik sie trennt
const party = () => { const G = guests(); if (G.length < 2) return null; const seen = {}; return G.map(p => { const k = p.name.toLowerCase(); seen[k] = (seen[k] || 0) + 1; return { name: seen[k] > 1 ? p.name + ' ' + seen[k] : p.name, side: p.id }; }); };
function roundSync(old) {
  if (!R?.active) return; const m = state.m;
  if (m?.online?.code === R.code) { if (state.ts !== echo || R.role === 'host') R.state(state); }
  else if (!m && old?.online?.code === R.code) { gone = old.id; store.set('left', gone); R.left(gone); }
}
function fromFriend(s) {
  const m = state.m, n = s.m;
  if (m && m.id === n.id) {
    if (s.ts <= state.ts) return;
    // Späte Korrektur des anderen, während hier schon weitergeworfen wurde: der eigene Stand bleibt und geht noch einmal raus
    const d = E.derive(m); if (n.turns.length < m.turns.length && owns(m, d.cur) && d.open.darts.length) { state.ts = s.ts + 1; store.set('state', state); push(); return R.state(state); }
  } else if (n.id === gone) { offer = s; return renderHome(); }
  else if (m && m.online?.code !== R.code) { if (offer?.m.id !== n.id) toast('Deine Freunde spielen schon. Beende dein Spiel, um einzusteigen'); offer = s; return; }
  else if (m) { if (s.ts <= state.ts) return; if (m.turns.some(t => t)) saveGame(E.derive(m).open.full && E.derive(m).winner < 0 ? E.next(m) : m); }
  offer = null; echo = s.ts; take(s); push();
}
if (R) Object.assign(R.on, {
  change() { if (state.m) render(); else { renderHome(); } },
  state: fromFriend,
  hello(name) { if (name) toast(name + ' ist dabei'); if (state.m?.online?.code === R.code) R.state(state); },
  left(who, id) { if (offer?.m.id === id) offer = null; if (!id || state.m?.id === id) toast(id ? who + ' hat das Spiel verlassen' : who + ' hat die Online-Runde verlassen'); render(); },
  end(k) { offer = null; toast(k === 'full' ? 'Die Runde ist schon voll' : 'Die Online-Runde wurde beendet'); render(); }
});
const roomText = () => { const o = R.room.filter(p => p.id !== R.id), n = o.map(p => p.name + (p.on ? '' : ' (nicht verbunden)')).join(', '); return !o.length ? (R.role === 'host' ? 'Noch niemand da. Schick die Einladung los.' : 'Verbindung wird aufgebaut.') : 'Mit ' + n; };
function renderOnline() {
  const P = $('t-page'), name = store.get('myname', names()[0] && !/^Spieler \d$/.test(names()[0]) ? names()[0] : '');
  const hostBox = `<section><h2>Freunde einladen</h2><button type="button" data-a="host" class="${invite ? '' : 'go'}">Einladung erstellen</button></section>`, joinBox = `<section><h2>Einladung annehmen</h2><label for="rcode">Code von deinem Freund</label><input id="rcode" class="codein" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="9" placeholder="ABCD EFGH" value="${esc(invite)}"><button class="${invite ? 'go' : ''}">Beitreten</button></section>`;
  if (!R.active) { P.innerHTML = bar('Online spielen') + `<p class="note">Jeder wirft an seiner eigenen Scheibe, alle sehen denselben Spielstand. Konten braucht ihr nicht. Übertragen werden nur die Namen und der Spielstand.</p>
    <form id="online"><label for="myname">Dein Name</label><input id="myname" maxlength="18" autocomplete="off" value="${esc(name)}">${invite ? joinBox + hostBox : hostBox + joinBox}</form>`; return; }
  const host = R.role === 'host', k = R.code;
  P.innerHTML = bar('Online spielen') + (host ? `<p>Schick diesen Code oder den Link an deine Freunde. Lass die App dabei offen.</p><p class="code">${k.slice(0, 4)} ${k.slice(4)}</p><button class="go wideb" data-a="share">Link teilen</button>` : '')
    + `<section class="list"><h2>In der Runde</h2>${R.room.map(p => `<div class="row"><span>${esc(p.name)}${p.id === R.id ? ' (du)' : ''}</span><span class="st8 ${p.on ? 'on' : ''}">${p.on ? 'verbunden' : 'nicht verbunden'}</span></div>`).join('')}</section>
    ${party() ? '<p class="note">Jetzt kann jeder von euch ein Spiel starten. Es öffnet sich bei allen.</p><button class="go wideb" data-v0="home">Spiel aussuchen</button>' : `<p class="note">${host ? 'Sobald jemand beitritt, könnt ihr ein Spiel aussuchen.' : 'Die Verbindung wird aufgebaut. Dein Freund muss die App geöffnet haben.'}</p>`}<button class="wideb" data-a="leave">Online-Runde verlassen</button>`;
}
// Runde eröffnen oder mit dem Code beitreten
function openRound(join) {
  const n = $('myname').value.trim(), c = L.norm($('rcode').value); if (!n) { $('myname').focus(); return toast('Gib zuerst deinen Namen ein'); }
  if (join && c.length !== 8) return toast('Der Code hat 8 Zeichen');
  store.set('myname', n); document.activeElement?.blur(); invite = ''; side = me; store.set('side', me); if (db) db.doc('round/side').set({ id: me }).catch(() => {});
  if (join) R.join(c, me, n); else R.create(me, n); renderOnline(); scrollTo(0, 0);
}
let invite = '';
function openInvite() { const c = L?.invited(); if (!c) return; if (R.active && R.code === c) return state.m ? 0 : go('online'); invite = c; if (state.m) return toast('Beende erst dein laufendes Spiel. Die Einladung findest du dann unter „Online spielen“'); go('online'); }
async function shareInvite() {
  const url = location.origin + location.pathname + '#d=' + R.code, t = `Spiel mit mir Darts! Code: ${R.code.slice(0, 4)} ${R.code.slice(4)}`;
  if (navigator.share && matchMedia('(pointer:coarse)').matches) { try { return await navigator.share({ title: 'Dart-Zähler', text: t, url }); } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(t + ' ' + url); toast('Link kopiert'); } catch { toast('Gib deinem Freund den Code weiter'); }
}

/* ---------- Startbereich ---------- */
const wedge = (r1, r2, i, f) => { const [a, b] = [i * 18 - 9, i * 18 + 9], p = (r, d) => V.polar(r, d).map(v => v.toFixed(1)).join(' '); return `<path fill="${f}" d="M${p(r1, a)}A${r1} ${r1} 0 0 1 ${p(r1, b)}L${p(r2, b)}A${r2} ${r2} 0 0 0 ${p(r2, a)}Z"/>`; };
const text = (n, r, i, size) => { const [x, y] = V.polar(r, i * 18); return `<text x="${x.toFixed(1)}" y="${(y + size / 3).toFixed(1)}" text-anchor="middle" font-size="${size}" font-weight="600" font-family="Rokkitt,serif" fill="#eee9d8">${n}</text>`; };
// rings: [Double außen, Double innen, Triple außen, Triple innen, Bull außen, Bull innen]; lit(n, ring) = Feld hervorheben
function drawBoard([d2, d1, t2, t1, b2, b1], lit, numbers) {
  let s = `<circle r="226" fill="#16201f"/>`;
  V.ORDER.forEach((n, i) => {
    const l = i % 2, q = l ? '#0c7f4f' : '#c4202c', b = l ? '#eee9d8' : '#22292a', c = (k, on, off) => lit ? (lit(n, k) ? '#f5c84b' : off) : on;
    s += wedge(d2, d1, i, c('D', q, '#40534f')) + wedge(d1, t2, i, c('S', b, l ? '#33433f' : '#2b3937')) + wedge(t2, t1, i, c('T', q, '#40534f')) + wedge(t1, b2, i, c('S', b, l ? '#33433f' : '#2b3937')); if (numbers) s += text(n, numbers, i, 27);
  });
  s += `<circle r="${b2}" fill="${lit ? (lit(25, 'S') ? '#f5c84b' : '#40534f') : '#0c7f4f'}"/><circle r="${b1}" fill="${lit ? (lit(25, 'D') ? '#f5c84b' : '#22292a') : '#c4202c'}"/>`;
  if (!lit) { let g = [d2, d1, t2, t1, b2].map(r => `<circle r="${r}"/>`).join(''); for (let i = 0; i < 20; i++) g += `<path d="M${V.polar(b2, i * 18 + 9)}L${V.polar(d2, i * 18 + 9)}"/>`; s += `<g fill="none" stroke="#c9d1cb" stroke-width="1.1">${g}</g>`; }
  return `<svg viewBox="-230 -230 460 460" aria-hidden="true">${s}</svg>`;
}
// Zeichen der App: vereinfachte Scheibe in den Farben der Kreidetafel, ohne Zahlen
const logo = () => `<svg viewBox="-104 -104 208 208" aria-hidden="true">${V.ORDER.map((n, i) => { const l = i % 2, q = l ? '#e0573f' : '#f5c84b', b = l ? '#40534f' : '#eef1e6'; return wedge(100, 82, i, q) + wedge(82, 56, i, b) + wedge(56, 41, i, q) + wedge(41, 19, i, b); }).join('')}<circle r="20" fill="#1f2b2a"/><circle r="16" fill="#f5c84b"/><circle r="7.5" fill="#e0573f"/></svg>`;
const REAL = [170, 162, 107, 99, 15.9, 6.35], BIG = [190, 160, 118, 92, 34, 16];   // BIG: breitere Ringe zum Antippen
const GAMES = [
  { id: 'x01', group: 'Gegeneinander', name: 'X01', info: '170 bis 1001, Legs und Sätze', lit: n => n === 20, max: 8, bot: true, help: 'Vom Startwert genau auf null spielen. Wer überwirft, beginnt die nächste Aufnahme mit dem alten Rest.' },
  { id: 'cricket', group: 'Gegeneinander', name: 'Cricket', info: 'Standard, ohne Punkte, Cut-Throat', lit: n => n >= 15, max: 4, bot: true, help: 'Triff 20 bis 15 und Bull je dreimal. Danach bringt das Feld Punkte, bis alle es geschlossen haben. Bei Cut-Throat bekommen die anderen die Punkte, und der niedrigste Stand gewinnt.' },
  { id: 'clock', group: 'Allein üben', name: 'Around the Clock', info: 'Von 1 bis 20, dann Bull', lit: (n, k) => k === 'S' && n < 21, max: 8, help: 'Triff die Zahlen 1 bis 20 der Reihe nach, zum Schluss Bull. Single, Double und Triple zählen gleich.' },
  { id: 'bob27', group: 'Allein üben', name: 'Bob’s 27', info: 'Doubles unter Druck', lit: (n, k) => k === 'D', max: 8, help: 'Du startest mit 27 Punkten und wirfst je drei Darts auf D1 bis D20 und Bull. Jeder Treffer bringt den Wert, drei Fehlwürfe ziehen ihn einmal ab. Bei null oder weniger ist Schluss.' },
  { id: 'checkout', group: 'Allein üben', name: 'Checkout-Training', info: '10 zufällige Finishes', lit: (n, k) => n === 16 && k === 'D' || n === 20 && k === 'T', max: 8, help: 'Zehn zufällige Reste bis 120. Mache sie mit drei Darts und Double Out aus. Jedes Finish zählt einen Punkt.' },
  { id: 'countup', group: 'Allein üben', name: 'Count Up', info: '8 Runden Punkte sammeln', lit: (n, k) => k === 'T', max: 8, help: 'Acht Aufnahmen, alles zählt. Der höchste Stand gewinnt.' },
  { id: 'shanghai', group: 'In der Runde', name: 'Shanghai', info: 'Runde 1 bis 7', lit: n => n <= 7, max: 8, help: 'In Runde 1 zählt nur die 1, in Runde 2 nur die 2 und so weiter bis 7. Single, Double und Triple in einer Aufnahme gewinnen sofort.' },
  { id: 'halve', group: 'In der Runde', name: 'Halve It', info: 'Treffen oder halbieren', lit: n => n >= 15 && V.ORDER.indexOf(n) < 10, max: 8, help: 'Alle starten mit 40. Ziele: 15, 16, beliebiges Double, 17, 18, beliebiges Triple, 19, 20, Bull. Wer in einer Aufnahme das Ziel verfehlt, verliert die Hälfte.' },
  { id: 'killer', group: 'In der Runde', name: 'Killer', info: 'Jeder gegen jeden, 3 Leben', lit: (n, k) => k === 'D' && [20, 6, 3, 11].includes(n), max: 8, min: 2, help: 'Jeder bekommt eine Zahl. Triff dein Double und du bist Killer. Danach nimmt jeder Treffer auf ein fremdes Double ein Leben, dein eigenes kostet dich selbst eins.' }
];
const saveSetup = () => store.set('setup', set);
function startMatch(id, cfg = set) {
  const g = GAMES.find(x => x.id === id); let P = cfg.players.slice(0, g.max).filter(p => g.bot || p.bot === undefined);
  const on = party(); if (on) P = on.slice(0, g.max); else if (R?.active && R.room.length > 1) return toast('Deine Freunde sind gerade nicht verbunden');
  if (!P.length) P = [{ name: 'Spieler 1' }]; if (P.length < (g.min || 1)) return toast('Dafür braucht es mindestens 2 Spieler');
  if (P.every(p => p.bot !== undefined)) return toast('Mindestens ein Mensch muss mitspielen');
  if (cfg.order === 'random') P = E.shuffle([...P]);
  const last = store.get('last', {}); store.set('last', { ...last, id, cfg: JSON.parse(JSON.stringify({ ...set, ...cfg })) });
  hold = reopened = false; const c = id === 'cricket', x = id === 'x01';
  change({ auto, ...(on ? { online: { code: R.code, p: P.map(p => p.side) } } : {}), ...E.create({ type: id, start: x ? +cfg.start : 0, in: x ? cfg.in : 'S', out: x || id === 'checkout' ? (x ? cfg.out : 'D') : 'S', variant: c ? cfg.variant || 'std' : 'std', legs: x || c ? +cfg.legs : 1, sets: x || c ? +cfg.sets : 1, host: me,
    players: P.map((p, i) => p.bot !== undefined ? `Bot ${B.LEVELS[p.bot].avg}` : p.name.trim() || 'Spieler ' + (i + 1)), bots: Object.fromEntries(P.map((p, i) => [i, p.bot]).filter(([, b]) => b !== undefined)) }) });
}
const desc = (id, c) => id === 'x01' ? `${c.start}, ${c.in === 'D' ? 'Double In, ' : ''}${NAMES[c.out]}` : GAMES.find(g => g.id === id).name;
const bar = (title, back = true) => `<div class="bar">${back ? '<button type="button" data-a="back">Zurück</button>' : ''}<h1>${title}</h1></div>`;
const TABS = [['home', 'Spielen', 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8'], ['statistik', 'Statistik', 'M4 20V11M10 20V4M16 20v-7M21 20H2'], ['players', 'Spieler', 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M2.5 20c.4-4 3-6 6.500-6s6.100 2 6.500 6M16 4.500a3.500 3.500 0 0 1 0 6.300M18 14.500c2 .8 3.200 2.600 3.500 5.500'], ['more', 'Mehr', 'M4 7h9M19 7h1M4 17h1M11 17h9M16 4.500v5M8 14.500v5']];
const PARENT = { online: 'home', rules: 'more', tips: 'more' };
const go = v => { view0 = v; game = null; renderHome(); scrollTo(0, 0); };
function renderHome() {
  $('t-home').hidden = !!game || view0 !== 'home'; $('t-game').hidden = !game; $('t-statistik').hidden = !!game || view0 !== 'statistik';
  const page = !game && !['home', 'statistik'].includes(view0); $('t-page').hidden = !page;
  $('tabs').hidden = !!game; $('setup').className = game ? '' : 'tabbed';
  for (const b of $('tabs').children) b.setAttribute('aria-current', b.dataset.v0 === (PARENT[view0] || view0) ? 'page' : 'false');
  if (game) return renderGame(); if (page) return renderPage();
  const n = nextUp(), on = party(), P = on || n.cfg.players;
  if (R) $('online-card').innerHTML = offer && !state.m ? `<div><b>Online-Spiel läuft</b><span>${esc(offer.m.players.join(', '))}</span></div><button class="go" data-a="rejoin">Einsteigen</button>` : R.active ? `<div><b>Online-Runde</b><span>${esc(roomText())}</span></div><button data-v0="online">Ansehen</button>` : '<div><b>Online gegen Freunde</b><span>Jeder wirft an seiner eigenen Scheibe</span></div><button data-v0="online">Einladen</button>';
  $('again').innerHTML = `<h2>${n.again ? 'Zuletzt gespielt' : 'Schnell loslegen'}</h2><p>${esc(n.id === 'x01' ? 'X01' : desc(n.id, n.cfg))}${n.id === 'x01' ? ', ' + NAMES[n.cfg.out] : ''}</p><ul>${P.slice(0, 4).map(p => `<li><span>${esc(p.bot !== undefined ? 'Bot ' + B.LEVELS[p.bot].avg : p.name)}</span>${n.id === 'x01' ? `<b>${esc(n.cfg.start)}</b>` : ''}</li>`).join('')}${P.length > 4 ? `<li><span>und ${P.length - 4} weitere</span></li>` : ''}</ul><div><button class="go" data-a="start">Spiel starten</button><button data-a="edit">Ändern</button></div>`;
}
// Vorschlag ganz oben: das letzte Spiel, sonst 501
function nextUp() { const l = store.get('last', null); return l && GAMES.some(g => g.id === l.id) ? { id: l.id, cfg: l.cfg, again: true } : { id: 'x01', cfg: set }; }
const names = () => [...new Map([...roster, ...E.totals(history).map(t => t.name)].map(n => [n.trim().toLowerCase(), n])).values()];
function renderPage() {
  const P = $('t-page');
  if (view0 === 'more') return renderMore(); if (view0 === 'online') { if (!(P.contains(document.activeElement) && document.activeElement.tagName === 'INPUT' && !R.active)) renderOnline(); return; }
  if (view0 === 'players') P.innerHTML = bar('Spieler', false) + `<p class="note">Diese Namen kannst du beim Start eines Spiels antippen.</p><form id="addname" class="pl"><input id="newname" aria-label="Neuer Spieler" placeholder="Name" maxlength="18" autocomplete="off"><button class="go">Hinzufügen</button></form>${roster.map((n, i) => `<div class="row"><span>${esc(n)}</span><button data-rm="${i}">Entfernen</button></div>`).join('')}`;
  if (view0 === 'rules') P.innerHTML = bar('Regeln') + GAMES.map(g => `<section class="st"><h3>${g.name}</h3><p>${g.help}</p></section>`).join('');
  if (view0 === 'tips') P.innerHTML = bar('Checkout-Tipps') + `<p class="note">Vorschläge für drei Darts und Double Out. Nicht möglich sind 169, 168, 166, 165, 163, 162 und 159.</p><div class="tips">${Array.from({ length: 169 }, (_, i) => 170 - i).map(n => [n, E.checkout(n, 3, 'D')]).filter(x => x[1]).map(([n, p]) => `<div><b>${n}</b>${p.map(E.label).join('  ')}</div>`).join('')}</div>`;
}
function buildHome() {
  $('logo').innerHTML = logo();
  const groups = [...new Set(GAMES.map(g => g.group))];
  if (R) $('games').insertAdjacentHTML('beforebegin', '<section id="online-card"></section>');
  $('games').innerHTML = groups.map(k => `<section><h2>${k}</h2>${GAMES.filter(g => g.group === k).map(g => `<button data-g="${g.id}">${drawBoard(BIG, g.lit)}<span><b>${g.name}</b>${g.info}</span></button>`).join('')}</section>`).join('');
  $('tabs').innerHTML = TABS.map(([v, l, d]) => `<button data-v0="${v}"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="${d}"/></svg>${l}</button>`).join('');
}
const opt = (key, legend, opts) => `<fieldset><legend>${legend}</legend><div class="seg" data-k="${key}">${opts.map(([v, l]) => `<button type="button" data-v="${v}" aria-pressed="${String(set[key] ?? 'std') === String(v)}">${l}</button>`).join('')}</div></fieldset>`;
function renderGame() {
  const g = GAMES.find(x => x.id === game), P = set.players, x = game === 'x01', c = game === 'cricket', on = party(), used = P.map(p => p.name.trim().toLowerCase());
  const known = names().filter(n => !used.includes(n.trim().toLowerCase())).slice(0, 12);
  $('t-game').innerHTML = `${bar(g.name)}<p class="note">${g.help}</p>
    ${x ? opt('start', 'Startwert', ['170', '301', '501', '701', '1001'].map(v => [v, v])) : ''}${c ? opt('variant', 'Variante', [['std', 'Standard'], ['none', 'Ohne Punkte'], ['cut', 'Cut-Throat']]) : ''}
    ${on ? `<fieldset><legend>Online-Runde</legend>${on.slice(0, g.max).map(p => `<div class="row"><span>${esc(p.name)}</span></div>`).join('')}${on.length > g.max ? `<p class="note">Hier spielen höchstens ${g.max} mit, die anderen schauen zu.</p>` : ''}</fieldset>` : `<fieldset><legend>Spieler, in Wurfreihenfolge (höchstens ${g.max})</legend><div id="players">${P.map((p, i) => p.bot !== undefined ? `<div class="pl ${g.bot && i < g.max ? '' : 'no'}"><select id="bot${i}" aria-label="Stärke des Bots">${B.LEVELS.map((L, j) => `<option value="${j}" ${j === p.bot ? 'selected' : ''}>Bot, Schnitt ${L.avg}</option>`).join('')}</select><button type="button" data-del="${i}" aria-label="Entfernen">✕</button></div>` : `<div class="pl ${i < g.max ? '' : 'no'}"><input id="player${i}" aria-label="Name Spieler ${i + 1}" maxlength="18" value="${esc(p.name)}" autocomplete="off"><button type="button" data-del="${i}" aria-label="Entfernen">✕</button></div>`).join('')}</div>
    ${P.length < g.max ? `<div class="add"><button type="button" data-a="addp">+ Spieler</button>${g.bot ? '<button type="button" data-a="addb">+ Bot</button>' : ''}${known.map(n => `<button type="button" class="chip" data-name="${esc(n)}">${esc(n)}</button>`).join('')}</div>` : ''}</fieldset>`}
    ${(on || P).length > 1 ? opt('order', 'Wer beginnt', [['fix', 'Wie oben'], ['random', 'Zufällig']]) : ''}
    ${x ? opt('in', 'Beginnen mit', [['S', 'Beliebig'], ['D', 'Double In']]) + opt('out', 'Beenden mit', [['D', 'Double'], ['M', 'Master'], ['S', 'Beliebig']]) : ''}
    ${x || c ? opt('legs', 'Legs pro Satz', [1, 2, 3, 4, 5, 7].map(n => [n, n])) + opt('sets', 'Sätze zum Sieg', [1, 2, 3, 4, 5].map(n => [n, n])) : ''}
    <button class="go">Spiel starten</button>`;
}
$('tabs').onclick = e => { const v = e.target.closest('[data-v0]')?.dataset.v0; if (v) go(v); };
$('t-home').onclick = e => {
  const v = e.target.closest('[data-v0]')?.dataset.v0; if (v) return go(v);
  const g = e.target.closest('[data-g]')?.dataset.g, a = e.target.closest('[data-a]')?.dataset.a, n = nextUp();
  if (a === 'rejoin' && offer) { const s = offer; gone = ''; store.set('left', ''); offer = null; echo = s.ts; take(s); return push(); }
  if (a === 'start') return startMatch(n.id, n.cfg);
  if (a === 'edit') { set = { ...set, ...JSON.parse(JSON.stringify(n.cfg)) }; saveSetup(); }
  if (g || a === 'edit') { game = g || n.id; renderHome(); return scrollTo(0, 0); }
  if (a) act(a);
};
const saveRoster = () => { store.set('roster', roster); if (db && synced) db.doc('settings/players').set({ names: roster }).catch(() => {}); };
$('t-page').onsubmit = e => { e.preventDefault();
  if (e.target.id === 'online') return openRound(true);
  const n = $('newname').value.trim(); if (!n) return; if (names().some(x => x.toLowerCase() === n.toLowerCase()) && roster.some(x => x.toLowerCase() === n.toLowerCase())) return toast('Den Namen gibt es schon'); roster = [...roster, n]; saveRoster(); renderPage(); $('newname').focus(); };
$('setup').addEventListener('click', e => { if (e.target.closest('[data-a=back]')) go(game ? 'home' : PARENT[view0] || 'home'); });
$('t-page').onclick = e => {
  const r = e.target.dataset.rm, b = e.target.closest('button'); if (view0 === 'online' && b && b.type === 'submit' && b.form) return; if (view0 === 'online' && b) { const a = b.dataset.a; if (b.dataset.v0) return go(b.dataset.v0); if (a === 'host') openRound(false); if (a === 'share') shareInvite(); if (a === 'leave') { R.leave(); offer = null; go('home'); } return; }
  if (view0 === 'more' && b) { if (b.dataset.v0) return go(b.dataset.v0); if (b.dataset.sec) { const [k, v] = b.dataset.sec.split(' '); setAuto({ [k]: +v }); } act(b.dataset.a); return renderMore(); }
  if (r !== undefined) { roster = roster.filter((_, i) => i !== +r); saveRoster(); renderPage(); }
};
function act(a) {
  if (L && a === 'ipad') return pairDlg(); if (L && a === 'backup') return backupDlg();
  if (a === 'help' || a === 'ipad') { $('dlg').className = ''; $('dlg').innerHTML = a === 'help' ? HELP : IPAD; $('dlg').showModal(); }
  if (a === 'auto') setAuto({ on: !auto.on }); if (a === 'voice') toggleVoice(); if (a === 'shots') toggleShots();
  if (a === 'unit') { unit = unit === 'ppr' ? 'ppd' : 'ppr'; store.set('unit', unit); renderHist(); }
}
const IPAD = '<h2>Auf dem iPad anzeigen</h2><ol><li>Öffne auf dem iPad in Safari denselben Link wie auf dem iPhone.</li><li>Melde dich mit demselben Konto bei claude.ai an.</li><li>Starte ein Spiel auf einem der beiden Geräte. Es erscheint auf dem anderen von allein.</li></ol><p>Du kannst auf beiden Geräten eingeben und korrigieren.</p><button data-a="close">Schließen</button>';

$('t-game').onsubmit = e => { e.preventDefault(); startMatch(game); };
$('t-game').oninput = e => { const m = /^(player|bot)(\d)$/.exec(e.target.id); if (!m) return; if (m[1] === 'bot') set.players[m[2]].bot = +e.target.value; else set.players[m[2]].name = e.target.value; saveSetup(); };
$('t-game').onfocusin = e => { if (/^Spieler \d$/.test(e.target.value || '')) e.target.select(); };
$('t-game').onclick = e => {
  const b = e.target.closest('button'); if (!b || b.type === 'submit') return;
  const k = b.closest('[data-k]')?.dataset.k, a = b.dataset.a;
  if (a === 'back') return;
  if (k) set[k] = b.dataset.v;
  else if (b.dataset.del) { if (set.players.length > 1) set.players.splice(+b.dataset.del, 1); else return toast('Ein Spieler muss bleiben'); }
  else if (b.dataset.name) { const i = set.players.findIndex(p => /^Spieler \d$/.test(p.name)); if (i >= 0) set.players[i] = { name: b.dataset.name }; else set.players.push({ name: b.dataset.name }); }
  else if (a === 'addp') { let n = 1; while (set.players.some(p => p.name === 'Spieler ' + n)) n++; set.players.push({ name: 'Spieler ' + n }); }
  else if (a === 'addb') set.players.push({ name: '', bot: 2 });
  saveSetup(); renderGame();
};
const sw = (a, label, L, on) => `<button data-a="${a}" class="sw"><span>${label}</span><i class="${on ? '' : 'on'}">${L[0]}</i><i class="${on ? 'on' : ''}">${L[1]}</i></button>`;
function renderMore() {
  if (view0 !== 'more' || game) return;
  const li = (k, l, s) => `<button ${k}><span><b>${l}</b>${s}</span></button>`;
  $('t-page').innerHTML = `${bar('Mehr', false)}
    <section class="list"><h2>Geräte</h2>${li('data-a="help"', 'iPhone als Kamera', 'So stellst du es auf, damit es deine Darts zählt')}${li('data-a="ipad"', PADNAME, 'Der Spielstand erscheint dort live und groß')}<p class="note">${L ? linkText() : netState === 'live' ? 'Verbunden: Spiele erscheinen auch auf deinem iPad.' : netState === 'off' ? 'Ohne Verbindung: nur auf diesem Gerät.' : 'Verbindung wird aufgebaut.'}</p></section>
    <section class="list"><h2>Einstellungen</h2>${sw('unit', 'X01-Schnitt je', ['Dart', '3 Darts'], unit === 'ppr')}${sw('auto', 'Automatisch weiter', ['Aus', 'An'], auto.on)}${auto.on ? secs('full', 'Nach der vollen Aufnahme', [3, 5, 10, 15]) + secs('idle', 'Wenn nach einem Dart kein weiterer kommt', [0, 15, 30, 60]) : ''}${sw('voice', 'Ansage (Englisch)', ['Aus', 'An'], voice)}${assets ? sw('shots', 'Fehlerbilder merken', ['Aus', 'An'], keepShots) : ''}</section>
    <section class="list"><h2>Nachschlagen</h2>${li('data-v0="rules"', 'Spielregeln', 'Alle Spiele kurz erklärt')}${li('data-v0="tips"', 'Checkout-Tipps', 'Wege von 170 bis 2')}</section>
    ${L ? `<section class="list"><h2>Daten</h2>${li('data-a="backup"', 'Statistik sichern', 'Sicherung speichern oder laden')}</section>` : ''}`;
}
const PADNAME = L ? 'Mit dem iPad verbinden' : 'Auf dem iPad anzeigen';
/* Eigenständige Version: Verbinden und Sichern */
const linkText = () => ({ none: 'Kein zweites Gerät verbunden. Alles wird auf diesem Gerät gespeichert.', wait: 'Das andere Gerät wird gesucht. Öffne die App dort auch.', live: 'Verbunden. Spiele erscheinen auf beiden Geräten.' })[L.state];
function pairDlg() {
  const k = L.link, D = $('dlg'); D.className = '';
  D.innerHTML = '<h2>iPhone und iPad verbinden</h2>' + (!k ? `<p>Ein Gerät zeigt einen Code, auf dem anderen gibst du ihn ein. Das ist nur einmal nötig.</p><button data-a="host" class="go">Code hier anzeigen</button><form id="join"><label for="code">Oder Code vom anderen Gerät</label><input id="code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="9" placeholder="ABCD EFGH"><button>Verbinden</button></form>`
    : `<p id="linkstate" role="status">${linkText()}</p>${k.role === 'host' && L.state !== 'live' ? `<p class="code">${k.code.slice(0, 4)} ${k.code.slice(4)}</p><ol><li>Öffne die App auf dem anderen Gerät. Hast du sie dort noch nicht, scanne den QR-Code mit der Kamera.</li><li>Tippe dort unter „Mehr“ auf „Mit dem iPad verbinden“ und gib den Code ein.</li></ol>${L.qr(location.origin + location.pathname)}` : ''}<button data-a="unpair">Verbindung trennen</button>`) + '<button data-a="close">Schließen</button>';
  if (!D.open) D.showModal();
}
function backupDlg() {
  const D = $('dlg'); D.className = '';
  D.innerHTML = '<h2>Statistik sichern</h2><p>Deine Spiele liegen nur auf deinen Geräten. Löschst du die App vom Home-Bildschirm, sind sie dort weg. Speichere deshalb ab und zu eine Sicherung in „Dateien“.</p><button data-a="save" class="go">Sicherung speichern</button><label class="file">Sicherung laden<input id="restore" type="file" accept=".json,application/json"></label><button data-a="close">Schließen</button>'; if (!D.open) D.showModal();
}
if (L) {
  L.onchange = s => { renderMore(); if ($('linkstate') || $('join')) pairDlg(); if (s === 'live') toast('Mit dem anderen Gerät verbunden'); };
  $('dlg').addEventListener('submit', e => { if (e.target.id !== 'join') return; e.preventDefault(); const c = L.norm($('code').value); if (c.length !== 8) return toast('Der Code hat 8 Zeichen'); L.pair('guest', c); pairDlg(); });
  $('dlg').addEventListener('change', async e => { if (e.target.id !== 'restore' || !e.target.files[0]) return; try { const n = L.restore(await e.target.files[0].text()); toast(n ? `${n} ${n > 1 ? 'Spiele' : 'Spiel'} geladen` : 'Alle Spiele daraus sind schon da'); $('dlg').close(); } catch { toast('Diese Datei ist keine Dart-Sicherung'); } });
  if (!L.installed) $('games').insertAdjacentHTML('afterend', '<p class="install"><b>Als App einrichten</b>Tippe in Safari auf Teilen und dann auf „Zum Home-Bildschirm“. Öffne die App danach nur noch dort, denn Safari und die App speichern getrennt.</p>');
}
const toggleVoice = () => { voice = !voice; store.set('voice', voice); if (voice) say('Game on'); };
const setAuto = x => { auto = { ...auto, ...x }; store.set('auto', auto); };
const secs = (k, label, V) => `<fieldset class="secs"><legend>${label}</legend><div class="seg">${V.map(v => `<button data-sec="${k} ${v}" aria-pressed="${auto[k] === v}">${v ? v + ' s' : 'Aus'}</button>`).join('')}</div></fieldset>`;
const toggleShots = () => { keepShots = !keepShots; store.set('shots', keepShots); toast(keepShots ? 'Korrigierst du einen Kamera-Dart, wird das Boardbild gespeichert' : 'Es werden keine Bilder gespeichert'); };

const day = d => new Date(d).toLocaleDateString('de-DE', { day: 'numeric', month: 'short' });
let who = '';
function renderHist() {
  const T = E.totals(history); if (!T.some(t => t.name === who)) who = T[0]?.name || ''; const t = T.find(x => x.name === who);
  $('hist').innerHTML = bar('Statistik', false) + (t ? `<div class="add">${T.map(x => `<button class="chip" data-who="${esc(x.name)}" aria-pressed="${x.name === who}">${esc(x.name)}</button>`).join('')}</div>${totalCard(t)}${DQ}${heatBox(t)}<h2>Letzte Spiele</h2><table><tr><th>Sieger</th><th>Stand</th><th>Schnitt</th></tr>${history.slice(0, 40).map(g => { const w = g.players[g.winner], o = g.players.filter((_, i) => i !== g.winner).map(p => p.name).join(', '), other = g.type && g.type !== 'x01' && g.type !== 'cricket'; return `<tr data-g="${esc(g.id)}"><td>${w ? esc(w.name) : g.tie ? 'Unentschieden' : 'Vorzeitig beendet'}<small>${esc(day(g.date))}, ${esc(g.game)}${o ? (w ? ', gegen ' : ', ') + esc(o) : ''}</small></td><td>${esc(g.players.map(p => other ? p.show : p.legs).join(':'))}</td><td>${w && !other ? esc(/Cricket/.test(g.game) ? nf(+w.avg || 0) : av(+w.avg || 0)) : ''}</td></tr>`; }).join('')}</table><p class="note">Tippe auf ein Spiel für die ganze Statistik. Spieler werden über den Namen zugeordnet, schreib ihn also immer gleich.</p>` : '<p class="note">Hier stehen die Werte jedes Spielers, sobald ein Spiel gespeichert ist.</p>');
}
$('hist').onclick = e => {
  if (e.target.dataset.heat) { heatBy = e.target.dataset.heat; const y = scrollY; renderHist(); return scrollTo(0, y); }
  if (e.target.dataset.who) { who = e.target.dataset.who; return renderHist(); }
  const id = e.target.closest('tr')?.dataset.g, g = id && history.find(h => h.id === id);
  if (g) wide(`<h2>${esc(g.game)}, ${esc(day(g.date))}</h2>${g.players.map(p => card(p, /Cricket/.test(g.game), g.out, [], g.type)).join('')}<button data-a="del" data-id="${esc(g.id)}">Dieses Spiel löschen</button><button data-a="close">Schließen</button>`);
};

/* ---------- Statistik ---------- */
/* Heatmap: Anteil der Darts je Feld, eine Farbe von dunkel (selten) nach hell (oft) */
const HEAT = ['#2f3e3c', '#5b2a1b', '#8b3518', '#bb471a', '#e76a35', '#ff9c70', '#ffd3bd'];
function heat(seg, title = '') {
  const N = Object.values(seg).reduce((a, b) => a + b, 0); if (!N) return '';
  const F = Object.entries(seg).filter(([c]) => c !== 'M').sort((a, b) => b[1] - a[1]), max = F[0]?.[1] || 1, pct = n => nf(n * 100 / N) + ' %';
  const col = c => HEAT[seg[c] ? Math.max(1, Math.ceil(seg[c] / max * 6)) : 0], tip = c => `${c === 'SB' ? 'Single Bull (25)' : c[0] === 'S' ? 'Single ' + E.label(c) : E.label(c)}: ${seg[c] || 0} von ${N} Darts, ${pct(seg[c] || 0)}`;
  const cell = (r1, r2, i, c) => wedge(r1, r2, i, col(c)).replace('<path ', `<path data-h="${tip(c)}" `), [d2, d1, t2, t1, b2, b1] = BIG;
  const body = V.ORDER.map((n, i) => cell(d2, d1, i, 'D' + n) + cell(d1, t2, i, 'S' + n) + cell(t2, t1, i, 'T' + n) + cell(t1, b2, i, 'S' + n) + text(n, 209, i, 25)).join('') + `<circle r="${b2}" fill="${col('SB')}" data-h="${tip('SB')}"/><circle r="${b1}" fill="${col('DB')}" data-h="${tip('DB')}"/>`;
  return `<figure class="heat"><svg viewBox="-230 -230 460 460" role="img" aria-label="${title || 'Heatmap'}: am häufigsten ${F.slice(0, 3).map(([c]) => E.label(c)).join(', ')}"><circle r="226" fill="#16201f"/><g stroke="#16201f" stroke-width="2">${body}</g></svg>
    <figcaption><p class="tip">Tippe auf ein Feld für die genaue Zahl.</p><div class="scale"><span>selten</span>${HEAT.slice(1).map(h => `<i style="background:${h}"></i>`).join('')}<span>oft (${F.length ? pct(max) : '0 %'})</span></div>
    <table><tr><th>Häufigste Felder</th><th>Darts</th><th>Anteil</th></tr>${F.slice(0, 5).map(([c, n]) => `<tr><td>${E.label(c)}</td><td>${n}</td><td>${pct(n)}</td></tr>`).join('')}<tr><td>Daneben</td><td>${seg.M || 0}</td><td>${pct(seg.M || 0)}</td></tr></table></figcaption></figure>`;
}
const heatTip = e => { const h = e.target.dataset?.h; if (!h) return; const f = e.target.closest('figure'); f.querySelector('.tip').textContent = h; f.querySelectorAll('.hot').forEach(x => x.classList.remove('hot')); e.target.classList.add('hot'); };
for (const id of ['hist', 'dlg']) for (const ev of ['click', 'pointerover']) $(id).addEventListener(ev, heatTip);
let heatBy = 'all';
const per = (a, b, f = 3) => b ? nf(a * f / b) : '–';
function card(p, cricket, out, extra = [], type) {
  const other = type && type !== 'x01' && type !== 'cricket';
  const L = other ? [['Ergebnis', p.show], ['Darts', p.darts]] : cricket ? [['Marks pro Aufnahme', per(p.marks, p.darts)], ['Gewonnene Legs', p.legs], ['Darts', p.darts]]
    : [[unit === 'ppd' ? 'Schnitt (je Dart)' : 'Schnitt (3 Darts)', p.darts ? av(p.points * 3 / p.darts) : '–'], ['Erste 9 Darts', p.f9d ? av(p.f9p * 3 / p.f9d) : '–'], ...(out === 'D' ? [['Doppelquote', p.dt ? `${Math.round(p.dh / p.dt * 100)} %` : '–'], ['Doppel getroffen', `${p.dh} von ${p.dt}`]] : []),
      ['Höchstes Finish', p.finish || '–'], ['Höchste Aufnahme', p.high || '–'], ['180er', p.s180], ['140 bis 179', p.s140], ['100 bis 139', p.s100], ['60 bis 99', p.s60], ['Gewonnene Legs', p.legs], ['Darts', p.darts]];
  if (p.best) L.push([extra.length ? 'Bestes 501-Leg' : 'Bestes Leg', p.best + ' Darts']);
  const map = p.seg && !p.seg.all ? heat(p.seg) : '';
  return `<section class="st"><h3>${esc(p.name)}</h3><dl>${[...extra, ...L].map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>${map}</section>`;
}
function wide(html) { const D = $('dlg'); D.className = 'wide'; D.innerHTML = html; if (!D.open) D.showModal(); D.scrollTop = 0; }
const DQ = '<p class="note">Doppelquote: Gezählt wird jeder Dart, bei dem der Rest mit einem Doppel zu beenden war (2 bis 40, gerade Zahl). Bei 50 zählt nur ein Wurf ins Bull.</p>';
const heatBox = t => { const L = [['all', 'Alle'], ['x01', 'X01'], ['cricket', 'Cricket'], ['other', 'Andere Spiele']]; return `<h2>Heatmap von ${esc(t.name)}</h2><div class="seg">${L.map(([k, l]) => `<button data-heat="${k}" aria-pressed="${k === heatBy}">${l}</button>`).join('')}</div>${heat(t.seg[heatBy], 'Heatmap von ' + esc(t.name)) || '<p class="note">Hier gibt es noch keine Würfe.</p>'}`; };
const totalCard = t => card({ ...t }, false, 'D', [['Spiele', t.games], ['Siege', t.wins], ['Siegquote', Math.round(t.wins / t.games * 100) + ' %'], ...(t.cd ? [['Cricket: Marks', per(t.cm, t.cd)]] : []), ...Object.entries(t.bests).map(([k, v]) => [k + (k === 'Around the Clock' ? ' (Darts)' : ''), v])]);
function matchStats() { const m = state.m, d = E.derive(m); wide(`<h2>Statistik zum Spiel</h2>${d.P.map(p => card(p, d.cricket, m.out, [], m.type)).join('')}${m.type === 'x01' && m.out === 'D' ? DQ : ''}<button data-a="all">Statistik über alle Spiele</button><button data-a="close">Schließen</button>`); }
function allStats() { const T = E.totals(history); wide(`<h2>Statistik über alle Spiele</h2>${T.length ? T.map(totalCard).join('') + DQ : '<p>Hier stehen die Werte jedes Spielers, sobald ein Spiel gespeichert ist.</p>'}<button data-a="close">Schließen</button>`); }

/* ---------- Spielansicht ---------- */
let played = false;
// Im Online-Spiel bleibt der Bildschirm an, sonst reißt die Verbindung ab
let awake = null;
async function keepAwake(on) { if (on === !!awake) return; if (!on) { awake.release?.().catch?.(() => {}); awake = null; return; } awake = {}; try { awake = await navigator.wakeLock.request('screen'); awake.addEventListener('release', () => { awake = null; }); } catch { } }
document.addEventListener('visibilitychange', () => { if (!document.hidden) keepAwake(!!state.m?.online); });
function render() {
  const m = state.m; keepAwake(!!m?.online); $('setup').hidden = !!m; $('play').hidden = !m;
  if (!m) { autoTick(null); stuck = null; if (stream) stopCam(); if (played && $('dlg').open) $('dlg').close(); if (played) { played = false; game = null; view0 = 'home'; } if (!$('setup').contains(document.activeElement) || document.activeElement.tagName !== 'INPUT') renderHome(); return; }
  played = true;
  const d = E.derive(m), o = d.open, gone = d.winner >= 0;
  const LS = m.type === 'x01' || d.cricket;
  $('info').textContent = `${m.type === 'x01' ? `${m.start}, ${m.in === 'D' ? 'Double In, ' : ''}${NAMES[m.out]}` : E.title(m)}${LS ? `, ${m.legs} ${m.legs > 1 ? 'Legs' : 'Leg'}${m.sets > 1 ? `, ${m.sets} Sätze` : ' zum Sieg'}` : ''}${netState === 'off' ? ' (nur dieses Gerät)' : ''}`;
  $('board').className = (d.cricket ? 'cr ' : '') + (d.P.length > 4 ? 'crowd n' + d.P.length : d.P.length > 2 ? 'many' : '');
  $('board').innerHTML = d.P.map((p, i) => {
    const marks = d.cricket ? `<div class="marks">${E.FIELDS.map(f => `<div class="${p.m[f] >= 3 ? 'z' : ''}">${f === 'B' ? 'Bull' : f}<i>${['', '/', 'X', '●'][p.m[f]]}</i></div>`).join('')}</div>` : '';
    const last = p.last ? (p.last.bust ? 'Bust' : p.last.sum) : '–', dq = p.dt ? Math.round(p.dh / p.dt * 100) + ' %' : '–', n = d.P.length;
    if (d.mode) { // Training und Party: Stand groß, darunter das Wichtigste
      const W = [...(d.mode === 'killer' ? [['Zahl', 'D' + p.num], ['Status', p.out ? 'Raus' : p.killer ? 'Killer' : 'Noch nicht']] : [['Zuletzt', p.last ? (['clock', 'checkout'].includes(d.mode) ? p.last.hit : p.last.sum) : '–']]), ['Darts', p.darts]];
      return `<div class="p ${i === d.cur ? 'on' : ''} ${p.out ? 'out' : ''}"><div class="n"><span>${esc(p.name)}</span><span>${d.mode === 'killer' ? 'Leben' : d.mode === 'clock' ? 'Ziel' : ''}</span></div><div class="s">${p.show}</div><div class="v">${(n > 4 ? W.slice(0, 2) : W).map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('')}</div></div>`;
    }
    // Werte direkt bei den Punkten; je mehr Spieler, desto weniger Felder
    const V = [['Schnitt', d.cricket ? nf(p.avg) : av(p.avg)], ...(d.cricket ? [] : [['Erste 9', p.f9d ? av(p.f9p * 3 / p.f9d) : '–'], ...(m.out === 'D' ? [['Doppel', dq]] : [])]), ['Zuletzt', last], ['Darts', p.legDarts], ...(d.cricket ? [] : [['180er', p.s180]])];
    const show = n > 4 ? [V[0], ...(m.out === 'D' ? [V[2]] : [])] : d.cricket ? (n > 2 ? V.slice(0, 1) : V.slice(0, 3)) : n > 2 ? V.slice(0, 4) : V;
    return `<div class="p ${i === d.cur ? 'on' : ''}"><div class="n"><span>${esc(p.name)}</span><span>${m.sets > 1 ? `S ${p.sets}, L ${p.legs}` : `${p.legs} ${p.legs === 1 ? 'Leg' : 'Legs'}`}</span></div><div class="s">${d.cricket ? p.cr : p.rem}</div>${marks}<div class="v">${show.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('')}</div></div>`;
  }).join('');
  const T = m.turns.length;
  const back = lastTurn(m, d);
  $('chips').innerHTML = back ? `<button class="back" data-back="1"><b>${esc(back.d.P[back.d.cur].name)}: ${back.d.open.bust ? 'Bust' : back.d.open.darts.map(E.label).join('  ')}</b><span>Ändern</span></button>` : [0, 1, 2].map(i => { const c = o.darts[i]; return `<button data-i="${i}" class="${c ? (doubt(m, o, i) ? 'un' : '') : 'empty'} ${sel === i ? 'sel' : ''}" aria-label="Dart ${i + 1}${c ? ': ' + E.label(c) + ', ändern' : ''}" ${c ? '' : 'disabled'}>${c ? E.label(c) : i + 1}</button>`; }).join('');
  $('sum').textContent = o.bust ? 'Bust' : o.sum;
  const bot = isBot(m, d); const other = !gone && !owns(m, d.cur), off = other && away(m, d.cur), skip = off && R.role === 'host'; $('play').classList.toggle('watch', other); $('next').disabled = gone || other && !skip; $('next').className = o.full ? 'hot' : '';
  $('hint').textContent = off ? `${d.P[d.cur].name} ist nicht verbunden${skip ? '. Warten oder mit „Weiter“ überspringen' : '. Das Spiel geht weiter, sobald die Verbindung steht'}` : other ? `${d.P[d.cur].name} wirft` : sel >= 0 ? `Dart ${sel + 1} ändern: richtiges Feld antippen` : o.bust ? 'Überworfen' : o.won ? 'Leg gewonnen' : bot ? 'Der Bot wirft' : (d.mode ? d.text : '') + (d.hint ? (d.mode ? ': ' : '') + d.hint.map(E.label).join('  ') : '');
  $('hint').className = $('hint').textContent ? '' : 'dim'; if (!$('hint').textContent && !gone) $('hint').textContent = $('info').textContent;
  const q = sel >= 0 && !other && asks(m, o).find(x => x[0] === sel && x[2]);   // wer einen Dart am Draht antippt, bekommt das Nachbarfeld angeboten
  if (q) { $('hint').className = 'ask'; $('hint').innerHTML = `<span>Dart ${sel + 1} ändern in</span><button data-i="${sel}" data-c="${q[2]}">${E.label(q[2])}</button><span>oder Feld antippen</span>`; }
  const show = pad === 'none' && sel >= 0 ? 'keys' : pad;
  $('pad').hidden = show !== 'keys'; $('tap').hidden = show !== 'board'; $('camon').setAttribute('aria-pressed', !!stream); $('camon').textContent = stream ? 'Kamera an' : 'Kamera';
  document.querySelectorAll('#tools [data-p]').forEach(b => b.setAttribute('aria-pressed', b.dataset.p === pad)); botTick();
  document.querySelectorAll('#pad .m').forEach(b => b.setAttribute('aria-pressed', b.dataset.m === mult));
  $('win').hidden = !gone; autoTick(m, d);
  $('win').dataset.id = m.id;
  if (gone) { const w = d.P[d.winner]; $('win').innerHTML = `<h2>${d.tie ? 'Unentschieden' : d.P.length === 1 && d.mode ? 'Geschafft' : esc(w.name) + ' gewinnt'}</h2><p>${d.mode ? d.P.map(p => `${esc(p.name)}: ${d.mode === 'clock' ? p.darts + ' Darts' + (p === w ? '' : ', bis ' + p.show) : p.show}`).join('<br>') : `${d.P.map(p => m.sets > 1 ? p.sets : p.legs).join(' : ')} ${m.sets > 1 ? 'Sätze' : 'Legs'}, ${d.cricket ? 'Marks pro Aufnahme' : 'Schnitt'} ${d.cricket ? nf(w.avg) : av(w.avg)}${w.finish ? ', höchstes Finish ' + w.finish : ''}`}</p><button class="main" data-a="again">Revanche</button><button data-a="stats">Statistik ansehen</button><button data-a="new">Neues Spiel</button><button data-a="fix">Letzten Dart zurücknehmen</button>`; }
}
function buildPad() {
  const nums = Array.from({ length: 20 }, (_, i) => `<button data-n="${i + 1}">${i + 1}</button>`).join('');
  $('pad').innerHTML = `<button class="m" data-m="D">Double</button><button class="m" data-m="T">Triple</button><button class="del" data-del="1">Zurück</button>${nums}<button data-n="25">25</button><button data-n="50" class="w2">Bull</button><button data-n="0" class="w2">Daneben</button><button data-n="next" class="del">Weiter</button>`;
}
/* Board zum Antippen */
$('tap').innerHTML = drawBoard(BIG, null, 209) + '<div><button data-x="undo">Zurück</button><button data-x="miss">Daneben</button></div>';
$('tap').onclick = e => {
  const x = e.target.dataset?.x; if (x === 'undo') return sel >= 0 ? change(E.remove(state.m, sel)) : stepBack(state.m); if (x === 'miss') return dart('M');
  const s = e.target.closest('svg'); if (!s) return; const b = s.getBoundingClientRect(), k = 460 / b.width, X = (e.clientX - b.left) * k - 230, Y = (e.clientY - b.top) * k - 230, r = Math.hypot(X, Y), [d2, d1, t2, t1, b2, b1] = BIG;
  const n = V.score(...V.polar(135, Math.atan2(X, -Y) * 180 / Math.PI)).code.slice(1); dart(r <= b1 ? 'DB' : r <= b2 ? 'SB' : r > d2 ? 'M' : (r >= d1 ? 'D' : r >= t1 && r <= t2 ? 'T' : 'S') + n);
};

/* Bot: wirft auf dem Gerät, das das Spiel gestartet hat; antwortet es nicht, springt ein anderes ein */
const isBot = (m, d) => d.winner < 0 && (m.bots || {})[d.cur] !== undefined;
let botT = 0, botKey = '';
function botTick() {
  const m = state.m, d = m && E.derive(m), k = m && isBot(m, d) ? state.ts + '' : ''; if (k === botKey) return; botKey = k; clearTimeout(botT); if (!k) return;
  botT = setTimeout(() => { if (String(state.ts) !== k || !state.m) return; change(d.open.full ? E.next(m) : E.add(m, B.dart(m, m.bots[d.cur]))); }, (d.open.full ? 1600 : 900) + (m.host && m.host !== me ? 9000 : 0));
}

/* Kamera-Darts nah am Draht: stehen als m.ask im Spiel, damit auch das iPad sie schraffiert zeigt und das Nachbarfeld anbieten kann. a: [Dart, Feld, Nachbarfeld, sicher] */
const FC = /^(M|[SD]B|[SDT]\d{1,2})$/, askOk = m => m.ask?.t === m.turns.length && Array.isArray(m.ask.a) ? m.ask.a.filter(Array.isArray) : [];
const asks = (m, o) => askOk(m).filter(x => [0, 1, 2].includes(x[0]) && FC.test(x[1]) && (x[2] === null || FC.test(x[2])) && o.darts[x[0]] === x[1]);
const doubt = (m, o, i) => asks(m, o).some(x => x[0] === i && !x[3]);
const settle = (m, i, add) => ({ ...m, ask: { t: m.turns.length, a: [...askOk(m).filter(x => x[0] !== i), ...(add ? [add] : [])] } });
$('hint').onclick = e => {
  const b = e.target.closest('button'), m = state.m; if (!b || !m || !owns(m, E.derive(m).cur)) return;
  const i = +b.dataset.i, was = E.derive(m).open.darts[i], c = b.dataset.c; if (was === undefined) return;
  hold = false; report(m, i, was, c); change(settle(was === c ? m : E.replace(m, i, c), i));
};

function dart(c, info) {
  const m = state.m; if (!m) return false;
  if (isBot(m, E.derive(m))) { if (!info) toast('Der Bot ist dran'); return false; }
  if (!owns(m, E.derive(m).cur)) { if (!info) toast(E.derive(m).P[E.derive(m).cur].name + ' ist dran'); return false; }
  if (info) sel = -1;   // Kamera-Darts ersetzen nie einen ausgewählten Dart
  if (sel >= 0) { const i = sel, was = E.derive(m).open.darts[i]; hold = false; report(m, i, was, c); change(settle(E.replace(m, i, c), i)); return true; }
  const o = E.derive(m).open; if (o.full) { if (!info) toast('Erst „Weiter“ tippen'); return false; }
  const n = o.darts.length, near = info && (!info.sure || info.alt && info.wire < 2.5);
  if (info) lastShot[m.id + m.turns.length + n] = info;
  const next = E.add(m, c); hold = false; change(near || askOk(m).length ? settle(next, n, near ? [n, c, info.alt || null, !!info.sure] : null) : next); return true;
}
$('pad').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.m) { mult = mult === b.dataset.m ? 'S' : b.dataset.m; return render(); }
  if (b.dataset.del) { if (sel >= 0 && owns(state.m, E.derive(state.m).cur)) change(E.remove(state.m, sel)); else stepBack(state.m); return; }
  const n = b.dataset.n; if (n === 'next') return nextTurn();
  const c = n === '0' ? 'M' : n === '25' ? (mult === 'D' ? 'DB' : 'SB') : n === '50' ? 'DB' : mult + n; mult = 'S'; dart(c);
};
$('chips').onclick = e => { const b = e.target.closest('button');
  if (state.m && !owns(state.m, E.derive(state.m).cur) && !b?.dataset.back) return;
  if (b?.dataset.back) { const x = state.m && lastTurn(state.m, E.derive(state.m)); if (x) { hold = reopened = true; change(x.m); toast('Tippe auf den falschen Dart und dann auf das richtige Feld'); } return; }
  if (b && !b.disabled) { sel = sel === +b.dataset.i ? -1 : +b.dataset.i; render(); } };
function nextTurn() { const d = state.m && E.derive(state.m); if (d && !isBot(state.m, d) && d.winner < 0) {
  if (!owns(state.m, d.cur) && !(R?.role === 'host' && away(state.m, d.cur))) return toast(d.P[d.cur].name + ' ist dran');
  hold = reopened = false; change(E.next(state.m)); } }
// Letzte Aufnahme eines Menschen, solange die neue noch leer ist (Würfe eines Bots danach fallen beim Öffnen weg, er wirft neu)
function lastTurn(m, d) {
  if (d.winner >= 0 || d.open.darts.length || isBot(m, d)) return null;
  for (let t = m.turns.length - 1; t > 0; t--) { const x = { ...m, turns: m.turns.slice(0, t) }, y = E.derive(x); if (m.online && !owns(m, y.cur)) return null; if (!isBot(x, y)) return y.open.darts.length ? { m: x, d: y } : null; }
  return null;
}
/* Countdown auf „Weiter“. Es wechselt nur das Gerät mit der letzten Eingabe, das andere zeigt ihn mit an. */
let autoKey = '', autoEnd = 0, autoAll = 1, autoT = 0, autoLast = 0, stuck = null;   // stuck: nach einem automatischen Wechsel stecken noch Darts im Board
function autoTick(m, d) {
  const a = m?.auto || auto, o = d?.open, sec = !m || !a.on || hold || d.winner >= 0 || isBot(m, d) || !o.darts.length ? 0
    : o.full || reopened ? +a.full || 5 : +a.idle || 0;
  const k = sec ? state.ts + ' ' + sec : ''; if (k === autoKey) return autoShow(); autoKey = k; clearInterval(autoT); autoAll = sec * 1000; autoLast = Date.now(); autoEnd = autoLast + autoAll; autoShow();
  if (k) autoT = setInterval(() => {
    const t = Date.now(), dt = t - autoLast; autoLast = t;
    if (sel >= 0 || $('dlg').open || $('cam').className === 'cal' || dt > 3000) autoEnd += dt;   // Pause, solange jemand etwas ändert oder das Gerät schlief
    if (t < autoEnd) return autoShow(); if (!mine) return;
    clearInterval(autoT); const late = tracker?.count ? { full: E.derive(state.m).open.full || reopened } : null; nextTurn(); if (late && state.m) stuck = { ...late, ts: state.ts };
  }, 200);
}
function autoShow() { const left = autoKey ? Math.max(0, autoEnd - Date.now()) : 0, b = $('next'); b.innerHTML = autoKey ? `Weiter<small>in ${Math.ceil(left / 1000)} s</small>` : 'Weiter'; b.style.setProperty('--p', autoKey ? 1 - left / autoAll : 0); }
$('next').onclick = nextTurn;
$('tools').onclick = e => { const p = e.target.dataset.p; if (!p) return; pad = pad === p ? 'none' : p; store.set('pad', pad); render(); };
$('stats').onclick = matchStats;
$('newgame').onclick = () => {
  if (state.m.turns.every(t => !t)) return change(null);
  $('dlg').className = ''; $('dlg').innerHTML = `<h2>Neues Spiel?</h2><p>${state.m.online ? 'Du verlässt das Online-Spiel. Der Stand bleibt bei deinen Freunden stehen.' : 'Das laufende Spiel wird auf allen Geräten beendet.'}</p><button data-a="endsave">Beenden und Statistik speichern</button><button data-a="end2">Beenden ohne Speichern</button><button data-a="close">Weiterspielen</button>`; $('dlg').showModal();
};

$('win').onclick = e => {
  const a = e.target.dataset.a; if (!a) return; const m = state.m;
  if (a === 'fix') return stepBack(m);
  if (a === 'stats') return matchStats();
  saveGame(m);
  if (a !== 'again') return change(null);
  const n = m.players.length, B2 = {}; for (const [i, l] of Object.entries(m.bots || {})) B2[(+i + n - 1) % n] = l;   // Anwurf wechselt
  hold = reopened = false; change({ auto: m.auto || auto, ...(m.online ? { online: { ...m.online, p: [...m.online.p.slice(1), m.online.p[0]] } } : {}), ...E.create({ ...m, host: me, bots: B2, players: [...m.players.slice(1), m.players[0]] }) });
};
function saveGame(m) {
  const g = E.result(m);
  history = [g, ...history.filter(h => h.id !== g.id)]; store.set('history', history.slice(0, 500)); renderHist();
  if (db && synced) db.doc('games/' + g.id).set(g).catch(() => toast('Ergebnis nur auf diesem Gerät gespeichert'));
}

/* ---------- Menü ---------- */
$('menu').onclick = () => {
  $('dlg').className = ''; $('dlg').innerHTML = `<h2>Mehr</h2><p>${esc($('info').textContent)}</p><button data-a="undo">Letzten Schritt zurücknehmen</button><button data-a="auto">Automatisch weiter: ${(state.m.auto || auto).on ? 'an' : 'aus'}</button><button data-a="voice">Ansage: ${voice ? 'an' : 'aus'}</button><button data-a="help">So stellst du das iPhone auf</button>${assets ? `<button data-a="shots">Fehlerbilder merken: ${keepShots ? 'an' : 'aus'}</button>` : ''}<button data-a="close">Schließen</button>`;
  $('dlg').showModal();
};
const HELP = '<h2>So stellst du das iPhone auf</h2><ol><li>Stativ seitlich neben oder schräg unter das Board stellen, 50 bis 100 cm entfernt und außerhalb der Flugbahn.</li><li>Schräg auf das Board filmen, etwa 45 Grad. Das ganze Board mit Zahlenring muss im Bild sein.</li><li>Viel gleichmäßiges Licht, am besten ein Lichtring. Das iPhone darf sich danach nicht mehr bewegen.</li><li>Beim Ausrichten muss das Board leer sein.</li><li>Automatische Sperre ausschalten: Einstellungen, Anzeige &amp; Helligkeit. Am besten ans Ladekabel.</li></ol><button data-a="close">Schließen</button>';
$('dlg').onclick = e => {
  const a = e.target.dataset.a, D = $('dlg'); if (!a) return;
  if (a === 'host') { L.pair('host', L.newCode()); return pairDlg(); } if (a === 'unpair') { L.unpair(); return pairDlg(); } if (a === 'save') { L.backup().then(ok => ok && toast('Sicherung erstellt')).catch(() => toast('Sichern hat nicht geklappt')); return; }
  if (a === 'help') { D.innerHTML = HELP; return; }
  if (a === 'shots') toggleShots();
  if (a === 'auto' && state.m.online && R?.role !== 'host') return D.close(), toast('Das stellt ein, wer eingeladen hat');
  if (a === 'auto') { setAuto({ on: !(state.m.auto || auto).on }); change({ ...state.m, auto: { ...auto } }); toast(auto.on ? 'Es geht jetzt von allein weiter' : 'Weiter geht es jetzt nur mit der Taste'); }
  if (a === 'voice') toggleVoice();
  if (a === 'all') return allStats();
  if (a === 'del') { e.target.dataset.a = 'del2'; e.target.textContent = 'Wirklich löschen? Noch einmal tippen'; return; }
  if (a === 'del2') { const id = e.target.dataset.id; history = history.filter(h => h.id !== id); store.set('history', history); renderHist(); if (db && synced) db.doc('games/' + id).delete().catch(() => toast('Löschen hat nicht geklappt')); }
  if (a === 'endsave') { saveGame(E.derive(state.m).open.full ? E.next(state.m) : state.m); D.close(); return change(null); }
  D.close(); if (a === 'undo') stepBack(state.m); if (a === 'end2') change(null);
};
let toastT; function toast(t) { $('toast').textContent = t; $('toast').className = 'on'; clearTimeout(toastT); toastT = setTimeout(() => $('toast').className = '', 3500); }

/* ---------- Ansage ---------- */
function say(t) { try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(t); u.lang = 'en-GB'; speechSynthesis.speak(u); } catch {} }
function speak(old, m) {
  if (!voice || !old || !m || old.id !== m.id) return;
  const a = E.derive(old), b = E.derive(m);
  if (b.winner >= 0) { if (a.winner < 0) say(b.tie ? 'It is a draw' : 'Game shot, and the match, ' + b.P[b.winner].name); return; }
  if (b.open.won && !a.open.won) return say('Game shot');
  if (m.turns.length === old.turns.length + 1 && !a.open.won) { const p = b.P[b.cur]; if (b.mode) return; say((a.open.bust ? 'No score' : a.open.sum) + (!b.cricket && b.hint ? `. ${p.name}, you require ${p.rem}` : '')); }
}

/* ---------- Kamera ---------- */
let stream = null, tracker = null, cal = null, busy = false, timer = 0, status = '', lock = null, drag = -1;
const video = $('video'), over = $('over'), full = document.createElement('canvas'), small = document.createElement('canvas');
const camText = t => { if (t !== status) { status = t; $('camtext').textContent = t; } };
$('camon').onclick = async () => {
  if (stream) return stopCam();
  if (!navigator.mediaDevices?.getUserMedia) return camFail();
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 }, frameRate: { ideal: 30 } } }); }
  catch (e) { return camFail(e); }
  video.srcObject = stream; await video.play().catch(() => {});
  stream.getVideoTracks()[0].onended = () => { stopCam(); toast('Die Kamera wurde beendet. Bitte neu starten'); };
  try { lock = await navigator.wakeLock.request('screen'); } catch {}
  for (let i = 0; i < 40 && !video.videoWidth; i++) await new Promise(r => setTimeout(r, 100));
  baseZoom = zoomNow(); view = null; events = [];
  const s = store.get('cal', null); cal = s && s.w === video.videoWidth && s.h === video.videoHeight ? s.pts : null;
  if (cal && s.zoom && !await setZoom(s.zoom)) cal = null;
  if (!stream) return;
  pad = 'none'; render(); openCal(); clearInterval(timer); timer = setInterval(tick, 100);
};
function camFail(e) {
  $('dlg').innerHTML = `<h2>Kamera nicht verfügbar</h2><p>${e?.name === 'NotFoundError' ? 'An diesem Gerät wurde keine Kamera gefunden.' : 'Hast du gerade „Erlauben“ getippt, tippe noch einmal auf „Kamera starten“.'}</p><p>${L ? 'Hast du die Kamera abgelehnt, schließe die App ganz und öffne sie neu. Hilft das nicht, schau in Einstellungen, Apps, Safari, Kamera nach.' : 'In der Claude-App ist die Kamera gesperrt. Öffne diese Seite auf dem iPhone in Safari und melde dich dort bei claude.ai an.'}</p><button data-a="close">Schließen</button>`;
  $('dlg').showModal();
}
function stopCam() { clearInterval(timer); stream?.getTracks().forEach(t => t.stop()); stream = tracker = null; video.srcObject = null; video.style.transform = ''; fingers.clear(); lock?.release?.().catch?.(() => {}); lock = null; $('cam').className = 'off'; if (state.m) { pad = store.get('pad', 'keys'); if (pad === 'none') pad = 'keys'; render(); } }
$('camoff').onclick = $('caloff').onclick = () => { if (tracker && $('cam').className === 'cal') { closeCal(); } else stopCam(); };
$('recal').onclick = () => openCal();
document.addEventListener('visibilitychange', async () => { if (!document.hidden && stream) { video.play().catch(() => {}); tracker?.reset(); try { lock = await navigator.wakeLock.request('screen'); } catch {} } });

const size = () => [video.videoWidth, video.videoHeight], wait = ms => new Promise(r => setTimeout(r, ms));
// Ausschnitt [x, y, Breite, Höhe] des Kamerabilds holen, höchstens max Pixel lang
function grab(c, [x, y, w, h], max) { const k = Math.min(1, max / Math.max(w, h)), W = Math.round(w * k), H = Math.round(h * k); if (c.width !== W || c.height !== H) { c.width = W; c.height = H; } const q = c.getContext('2d', { willReadFrequently: true }); q.drawImage(video, x, y, w, h, 0, 0, W, H); return q.getImageData(0, 0, W, H); }
function boardBox(pts, r) { const H = V.fromPoints(pts), [w, h] = size(), P = []; for (let a = 0; a < 360; a += 10) P.push(V.map(H, ...V.polar(r, a))); const X = P.map(p => p[0]), Y = P.map(p => p[1]), x = Math.max(0, Math.floor(Math.min(...X))), y = Math.max(0, Math.floor(Math.min(...Y))); return [x, y, Math.min(w, Math.ceil(Math.max(...X))) - x, Math.min(h, Math.ceil(Math.max(...Y))) - y]; }
function defaultPts() { const [w, h] = size(), k = Math.min(w, h) * .34 / 170; return V.CAL.map(([x, y]) => [w / 2 + x * k, h / 2 + y * k]); }

/* Kamera-Zoom (falls das Gerät ihn anbietet): bringt echte zusätzliche Auflösung */
const track = () => stream?.getVideoTracks()[0], zoomNow = () => track()?.getSettings?.().zoom || 1;
let baseZoom = 1;
async function setZoom(z) {
  const t = track(), c = t?.getCapabilities?.().zoom; if (!c) return Math.abs(z - 1) < .01;
  if (Math.abs(zoomNow() - z) < .01) return true;
  try { await t.applyConstraints({ advanced: [{ zoom: Math.max(c.min, Math.min(c.max, z)) }] }); await wait(900); return Math.abs(zoomNow() - z) < .1 * z; } catch { return false; }
}

function openCal() {
  $('cam').className = 'cal'; const had = !!cal; if (!cal) cal = defaultPts();
  $('caltext').textContent = 'Board leer lassen. Das Gitter muss auf den Drähten liegen und die 20 bei der 20 stehen.';
  view = null; if (had) focusBoard(); drawOver(); if (!had) setTimeout(autoCal, 500);
}
// Board in einem Bereich suchen, danach im vergrößerten Ausschnitt genau anpassen
function findBoard(area) {
  const img = grab(full, area, 1920), k = area[2] / img.width, r = V.autoCalibrate(img); if (!r) return null;
  let pts = r.pts.map(([x, y]) => [area[0] + x * k, area[1] + y * k]);
  const b = boardBox(pts, 200), c = grab(full, b, 1500), q = b[2] / c.width;
  const f = V.refine(c, pts.map(([x, y]) => [(x - b[0]) / q, (y - b[1]) / q]));
  return f.pts.map(([x, y]) => [b[0] + x * q, b[1] + y * q]);
}
let searching = false;
async function autoCal() {
  if (searching || !stream || !size()[0]) return; searching = true;
  try {
    const [w, h] = size(), all = [0, 0, w, h];
    let r = findBoard(visible()) || findBoard(all);
    if (!r && zoomNow() > baseZoom * 1.05) { await setZoom(baseZoom); r = findBoard(all); }
    if (r && track()?.getCapabilities?.().zoom) { // so weit heranzoomen, dass das Board gerade noch ganz im Bild ist
      const b = boardBox(r, 225), z = zoomNow(), room = Math.min(w / 2 / Math.max(w / 2 - b[0], b[0] + b[2] - w / 2), h / 2 / Math.max(h / 2 - b[1], b[1] + b[3] - h / 2)) * .94, to = Math.min(track().getCapabilities().zoom.max, z * room, baseZoom * 3);
      if (to > z * 1.15) {
        $('caltext').textContent = 'Board gefunden, zoome heran.'; await setZoom(to); if (!stream) return;
        const n = findBoard(all); if (n) r = n; else { await setZoom(z); r = findBoard(all); }
      }
    }
    if (!stream) return;
    if (r) { cal = r; $('caltext').textContent = 'Board gefunden. Liegt das Gitter auf den Drähten und steht die 20 richtig? Dann auf „Passt“ tippen, sonst die Punkte verschieben.'; focusBoard(); }
    else $('caltext').textContent = 'Board nicht automatisch erkannt. Zoome mit dem Regler heran, bis das Board das Bild füllt, und versuche es noch einmal. Oder ziehe die vier Punkte auf die Außenkante des Double-Rings: 20|1, 6|10, 3|19, 11|14.';
    drawOver();
  } finally { searching = false; }
}
$('calauto').onclick = () => { $('caltext').textContent = 'Suche das Board.'; setTimeout(autoCal, 60); };
$('calrot').onclick = () => { const H = V.fromPoints(cal); cal = V.CAL.map(([x, y]) => { const a = Math.PI / 10; return V.map(H, x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)); }); drawOver(); };
$('calok').onclick = () => { if (searching) return; const [w, h] = size(); if (!V.fromPoints(cal)) return toast('Die vier Punkte passen nicht zusammen'); store.set('cal', { w, h, pts: cal, zoom: zoomNow() }); makeTracker(); closeCal(); };
let crop = null, calSize = [0, 0];
function makeTracker() { // ausgewertet wird nur der Ausschnitt um das Board, dafür in voller Auflösung
  const [w, h] = size(); crop = boardBox(cal, 240); const k = Math.min(1, 1500 / Math.max(crop[2], crop[3])); calSize = [w, h];
  tracker = new V.Tracker(cal.map(([x, y]) => [(x - crop[0]) * k, (y - crop[1]) * k]), Math.round(crop[2] * k), Math.round(crop[3] * k), { cx: (w / 2 - crop[0]) * k, cy: (h / 2 - crop[1]) * k, L: Math.max(w, h) * k * zoomNow() / baseZoom });
}
function closeCal() { $('cam').className = ''; cal = store.get('cal', { pts: cal }).pts; tracker?.reset(); marks = []; camText('Kamera wird geprüft. Board kurz leer lassen.'); focusBoard(); drawOver(); }

/* Ansicht: Vergrößerung z und Bildpunkt (cx, cy) in der Mitte. Bild <-> Anzeige läuft immer über fitBox */
let view = null;
function fitBox() {
  const r = over.getBoundingClientRect(), [w, h] = size(), k0 = Math.min(r.width / w, r.height / h) || 1, v = view || { z: 1, cx: w / 2, cy: h / 2 }, k = k0 * v.z;
  const side = (R, n, c) => n * k <= R ? (R - n * k) / 2 : Math.min(0, Math.max(R - n * k, R / 2 - c * k));
  return { r, k, k0, x: side(r.width, w, v.cx), y: side(r.height, h, v.cy) };
}
function visible() { const f = fitBox(), [w, h] = size(), x = Math.max(0, -f.x / f.k), y = Math.max(0, -f.y / f.k); return [x, y, Math.min(w - x, f.r.width / f.k), Math.min(h - y, f.r.height / f.k)].map(Math.floor); }
function setView(z, cx, cy) { const [w, h] = size(); view = { z: Math.max(1, Math.min(10, z)), cx, cy }; const f = fitBox(); if (w * f.k > f.r.width) view.cx = (f.r.width / 2 - f.x) / f.k; if (h * f.k > f.r.height) view.cy = (f.r.height / 2 - f.y) / f.k; $('zoom').value = Math.log2(view.z); drawOver(); }
function focusBoard() { const [w, h] = size(); if (!w || !cal || !V.fromPoints(cal)) return; const b = boardBox(cal, 205), f = fitBox(); setView(Math.min(f.r.width / b[2], f.r.height / b[3]) / f.k0, b[0] + b[2] / 2, b[1] + b[3] / 2); }
const zoomBy = q => { const [w, h] = size(), v = view || { z: 1, cx: w / 2, cy: h / 2 }; setView(v.z * q, v.cx, v.cy); };
$('zoom').oninput = e => zoomBy(2 ** e.target.value / (view?.z || 1));
$('zin').onclick = () => zoomBy(1.3); $('zout').onclick = () => zoomBy(1 / 1.3);
let marks = [];
function drawOver() {
  if (!stream || !cal || !size()[0]) return; const f = fitBox(), [vw, vh] = size(), z = f.k / f.k0, dp = devicePixelRatio || 1, full = $('cam').className === 'cal';
  video.style.transform = `translate(${f.x - (f.r.width - vw * f.k0) / 2 * z}px,${f.y - (f.r.height - vh * f.k0) / 2 * z}px) scale(${z})`;
  over.width = f.r.width * dp; over.height = f.r.height * dp; const c = over.getContext('2d'); c.scale(dp, dp);
  const H = V.fromPoints(cal); if (!H) return; const P = (x, y) => { const m = V.map(H, x, y); return [f.x + m[0] * f.k, f.y + m[1] * f.k]; };
  c.strokeStyle = '#00f0ff'; c.lineWidth = full ? 1.3 : .8; c.beginPath();
  for (const r of [15.9, 99, 107, 162, 170]) for (let a = 0; a <= 360; a += 4) { const p = P(...V.polar(r, a)); a ? c.lineTo(...p) : c.moveTo(...p); }
  for (let i = 0; i < 20; i++) { c.moveTo(...P(...V.polar(15.9, i * 18 + 9))); c.lineTo(...P(...V.polar(170, i * 18 + 9))); }
  c.stroke();
  if (full) {
    c.font = '700 20px Barlow Condensed, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    for (const [n, a] of [[20, 0], [6, 90], [3, 180], [11, 270]]) { const p = P(...V.polar(134, a)); c.fillStyle = '#000'; c.beginPath(); c.arc(...p, 14, 0, 7); c.fill(); c.fillStyle = '#00f0ff'; c.fillText(n, ...p); }
    cal.forEach(([x, y]) => { const u = f.x + x * f.k, v = f.y + y * f.k; c.strokeStyle = '#fff'; c.lineWidth = 3; c.beginPath(); c.arc(u, v, 13, 0, 7); c.stroke(); c.fillStyle = '#ff2ea6'; c.beginPath(); c.arc(u, v, 3, 0, 7); c.fill(); });
  }
  for (const d of marks) { const p = P(d.x, d.y); c.fillStyle = '#ff2ea6'; c.strokeStyle = '#fff'; c.lineWidth = 2; c.beginPath(); c.arc(...p, full ? 0 : 5, 0, 7); c.fill(); c.stroke(); }
}
function loupe(i) { const L = $('loupe'), c = L.getContext('2d'), [x, y] = cal[i], q = Math.min(45 * Math.max(1, size()[0] / 1920), 40 / fitBox().k); L.hidden = false; c.fillRect(0, 0, 150, 150); c.drawImage(video, x - q, y - q, 2 * q, 2 * q, 0, 0, 150, 150); c.strokeStyle = '#ff2ea6'; c.lineWidth = 1.5; c.beginPath(); c.moveTo(75, 55); c.lineTo(75, 95); c.moveTo(55, 75); c.lineTo(95, 75); c.stroke(); const f = fitBox(); L.className = x * f.k + f.x < f.r.width / 2 ? 'right' : ''; }
let off = [0, 0];
const ptr = e => { const f = fitBox(); return [(e.clientX - f.r.left - f.x) / f.k, (e.clientY - f.r.top - f.y) / f.k, f.k]; };
const fingers = new Map(); let pinch = null;
over.onpointerdown = e => {
  if ($('cam').className !== 'cal') return; fingers.set(e.pointerId, [e.clientX, e.clientY]); try { over.setPointerCapture(e.pointerId); } catch {}
  if (fingers.size === 2) { const [a, b] = [...fingers.values()]; drag = -1; $('loupe').hidden = true; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), z: view?.z || 1 }; return; }
  const [x, y, k] = ptr(e); let b = 36 / k; drag = -1; cal.forEach((p, i) => { const d = Math.hypot(p[0] - x, p[1] - y); if (d < b) { b = d; drag = i; } });
  if (drag >= 0) { off = [cal[drag][0] - x, cal[drag][1] - y]; loupe(drag); }
};
over.onpointermove = e => {
  const o = fingers.get(e.pointerId); if (!o) return; fingers.set(e.pointerId, [e.clientX, e.clientY]);
  const [w, h] = size(), v = view || { z: 1, cx: w / 2, cy: h / 2 }, k = fitBox().k;
  if (fingers.size === 2 && pinch) { const [a, b] = [...fingers.values()]; return setView(pinch.z * Math.hypot(a[0] - b[0], a[1] - b[1]) / (pinch.d || 1), v.cx - (e.clientX - o[0]) / 2 / k, v.cy - (e.clientY - o[1]) / 2 / k); }
  if (drag < 0) return setView(v.z, v.cx - (e.clientX - o[0]) / k, v.cy - (e.clientY - o[1]) / k);
  const [x, y] = ptr(e); cal = cal.map((p, i) => i === drag ? [Math.max(0, Math.min(w, x + off[0])), Math.max(0, Math.min(h, y + off[1]))] : p); drawOver(); loupe(drag);
};
over.onpointerup = over.onpointercancel = e => { fingers.delete(e.pointerId); pinch = null; drag = -1; $('loupe').hidden = true; };
addEventListener('resize', () => drawOver());

let events = [], stalled = 0, lastDiag = 0;
function tick() {
  if (busy || !state.m || $('cam').className === 'cal') return;
  if (video.readyState < 2 || video.paused) { if (++stalled % 20 === 0) { video.play().catch(() => {}); camText('Das Kamerabild steht. Tippe auf „Kamera aus“ und starte sie neu.'); } return; }
  stalled = 0; if (!tracker) return camText('Tippe auf „Ausrichten“ und dann auf „Passt“.');
  const [w, h] = size();
  if (w !== calSize[0] || h !== calSize[1]) { tracker = null; cal = null; toast('Das iPhone wurde gedreht. Bitte neu ausrichten'); return openCal(); }
  busy = true;
  try { const go = tracker.motion(grab(small, crop, 320)); if (go) { const e = tracker.process(grab(full, crop, 1500).data, go === 'peek'); note(e); handle(e); } }
  catch (e) { camText('Fehler bei der Erkennung: ' + e.message); note({ type: 'Fehler ' + e.message }); }
  busy = false;
}
// Technische Werte (keine Bilder) zur Fehlersuche ablegen, höchstens alle 5 Sekunden
function note(e) {
  if (e.type === 'none') return;
  events.push(`${new Date().toISOString().slice(11, 19)} ${e.type} ${(e.darts || []).map(d => d.code + (d.sure ? '' : '?')).join('+')} ${Math.round(e.area || 0)}`); events = events.slice(-20);
  if (db && synced && Date.now() - lastDiag > 5000) { lastDiag = Date.now(); db.doc('diag/last').set({ date: Date.now(), video: size(), crop, eval: [tracker.w, tracker.h], zoom: zoomNow(), canZoom: !!track()?.getCapabilities?.().zoom, unrest: +(tracker.level || 0).toFixed(4), drift: +tracker.drift.toFixed(1), events }).catch(() => {}); }
}
/* iPhone verrutscht: Board selbst neu suchen, wenn keine Darts stecken. Das Ergebnis muss zur alten Lage passen, sonst stünde die 20 falsch. */
let tried = 0;
function realign() {
  if (tracker.count || Date.now() - tried < 15000) return false; tried = Date.now();
  const r = findBoard([0, 0, ...size()]); if (!r) return false;
  const c = p => [0, 1].map(k => p.reduce((a, q) => a + q[k], 0) / 4), a = c(cal), b = c(r), R = Math.hypot(cal[0][0] - a[0], cal[0][1] - a[1]);
  if (r.some((q, i) => Math.hypot(q[0] - b[0] - cal[i][0] + a[0], q[1] - b[1] - cal[i][1] + a[1]) > R * .3)) return false;
  const [w, h] = size(); cal = r; store.set('cal', { w, h, pts: cal, zoom: zoomNow() }); makeTracker(); focusBoard(); camText('Das iPhone ist verrutscht. Das Board wurde neu ausgerichtet.'); return true;
}
/* Beim Ziehen wird ein verdeckter Dart sichtbar: in der Aufnahme nachtragen oder berichtigen, auch wenn schon der Nächste dran ist */
let thrown = [];
function late(l) {
  const say = [];
  const put = (t, i, was, c) => { // i = Platz des Darts, ohne i wird angehängt
    const m = state.m, here = m && t === m.turns.length; if (!m || t < 1 || t > m.turns.length) return false;
    const old = E.derive({ ...m, turns: m.turns.slice(0, t) }), o = old.open; if (old.winner >= 0 || !owns(m, old.cur) || isBot(m, old) || m.online && !here) return false;
    const D = [...o.darts]; if (i === undefined) { if (o.full || D.length >= 3 || D.length >= tracker.count) return false; i = D.length; } else if (D[i] !== was) return false;
    D[i] = c; const n = { ...m, turns: m.turns.map((x, k) => k === t - 1 ? D.join(',') : x) };
    if (!here) { const a = E.derive(m), b = E.derive(n), f = d => [d.cur, d.winner, d.leg, ...d.P.map(p => [p.legs, p.sets, p.out])].join(); if (a.winner >= 0 || f(a) !== f(b)) return false; }   // Spielverlauf bleibt, nur die Punkte ändern sich
    const sk = stuck && stuck.ts === state.ts, k = sel; change(here ? settle(n, i) : n); if (!here) sel = k; if (sk) stuck.ts = state.ts; return i + 1;
  };
  for (const d of l.fix) { const x = thrown.find(x => x.id === d.id); if (x && put(x.t, x.i, x.code, d.code)) { say.push(`${E.label(x.code)} ist eine ${E.label(d.code)}`); x.code = d.code; } }
  const t = thrown[thrown.length - 1]?.t; for (const d of l.add) { const i = t && put(t, undefined, '', d.code); if (i) { thrown.push({ id: d.id, t, i: i - 1, code: d.code }); marks.push(d); say.push(E.label(d.code) + ' nachgetragen'); } }
  if (say.length) { render(); toast('Verdeckter Dart: ' + say.join(', ')); return 'Beim Ziehen gesehen: ' + say.join(', '); }
}
$('isempty').onclick = () => { if (!tracker || !state.m) return toast('Erst ausrichten'); handle({ type: 'clear' }); tracker.reset(); camText('Board wird neu erfasst. Kurz nichts davor halten.'); };
function handle(e) {
  const o = () => E.derive(state.m).open;
  if (e.type === 'ready') { stuck = null; marks = []; { const q = tracker.quality(); camText('Bereit. Wirf den ersten Dart.' + (q.light < 70 ? ' Tipp: Es ist recht dunkel. Mehr Licht aufs Board macht die Erkennung genauer.' : q.tilt < .5 ? ' Tipp: Das iPhone steht sehr schräg. Weiter vorne sieht es die Darts besser.' : q.px < 1.1 ? ' Tipp: Das Board ist klein im Bild. Näher heran oder mehr Zoom macht die Erkennung genauer.' : '')); } }
  else if (e.type === 'darts') {
    if (e.cleared) { marks = []; if (stuck) stuck = null; else if (o().darts.length) nextTurn(); }
    if (stuck) { // nach dem automatischen Wechsel, aber vor dem Ziehen: gehört noch zur alten Aufnahme
      if (stuck.full || stuck.ts !== state.ts) return camText('Bitte erst die Darts ziehen. Ist das Board schon leer, tippe auf „Board ist leer“.');
      stuck = null; change({ ...state.m, turns: state.m.turns.slice(0, -1) });
    }
    const got = [];
    for (const d of e.darts) { marks.push(d); const { cells, ...x } = d; if (dart(d.code, { ...x, before: e.before, after: e.after })) thrown = [...thrown.slice(-8), { id: d.id, t: state.m.turns.length, i: E.derive(state.m).open.darts.length - 1, code: d.code }], got.push(E.label(d.code) + (d.sure ? '' : ' (knapp am Draht)')); }
    camText(got.length ? 'Erkannt: ' + got.join(', ') : !owns(state.m, E.derive(state.m).cur) ? 'Du bist nicht dran. Dieser Dart zählt nicht.' : isBot(state.m, E.derive(state.m)) ? 'Der Bot ist dran. Dieser Dart zählt nicht.' : 'Aufnahme ist schon voll. Darts ziehen.');
  }
  else if (e.type === 'clear') { marks = []; if (stuck) stuck = null; else if (o().darts.length) nextTurn(); if (state.m) { const d = E.derive(state.m); camText('Board leer. ' + d.P[d.cur].name + (isBot(state.m, d) ? ' ist dran.' : ' wirft.')); } }
  else if (e.type === 'removed') camText(e.late && late(e.late) || 'Darts werden gezogen.');
  else if (e.type === 'blocked') { if (!e.long || !realign()) camText(e.long ? 'Bild stark verändert. Steht jemand davor? Ist das iPhone verrutscht, zieh die Darts und tippe auf „Ausrichten“.' : 'Etwas verdeckt das Board.'); }
  else if (e.type === 'unknown') camText('Änderung gesehen, aber kein Dart erkannt. Notfalls über Tasten eingeben.');
  else return;
  drawOver();
}

/* Fehlerbild sichern, wenn ein Kamera-Dart korrigiert wird (nur wenn im Menü eingeschaltet) */
async function report(m, i, was, now) {
  const k = m.id + m.turns.length + i, s = lastShot[k]; delete lastShot[k];
  if (!keepShots || !assets || !db || !s || was === now) return;
  try {
    const n = V.S, c = document.createElement('canvas'); c.width = 2 * n; c.height = n; const x = c.getContext('2d');
    [s.before, s.after].forEach((rgb, j) => { const im = new ImageData(n, n); for (let p = 0, q = 0; p < im.data.length; p += 4, q += 3) { im.data[p] = rgb[q]; im.data[p + 1] = rgb[q + 1]; im.data[p + 2] = rgb[q + 2]; im.data[p + 3] = 255; } x.putImageData(im, j * n, 0); });
    const b = await new Promise(r => c.toBlob(r, 'image/jpeg', .85)), a = await assets.upload(b);
    await db.collection('shots').add({ asset: a.id, date: Date.now(), found: was, real: now, x: s.x, y: s.y, len: s.len, wire: s.wire });
    toast('Fehlerbild gespeichert');
  } catch { toast('Fehlerbild konnte nicht gespeichert werden'); }
}
setInterval(() => { const k = Object.keys(lastShot); k.slice(0, -3).forEach(x => delete lastShot[x]); }, 5000);

buildHome(); buildPad(); renderHist(); render(); connect(); if (L) { openInvite(); addEventListener('hashchange', openInvite); }
}
