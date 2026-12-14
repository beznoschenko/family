'use strict';
/* Родовід — клієнт. Без зовнішніх бібліотек. */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const app = $('#app'), drawer = $('#drawer'), modal = $('#modal');

const S = {
  trees: [], tree: null, persons: [], families: [], P: new Map(),
  spouseFams: new Map(), parentFams: new Map(),
  mode: 'h', viewRoot: null, up: new Set(), down: new Set(),
  view: { k: 1, tx: 0, ty: 0 }, layout: null, openPid: null,
};

// ---------- api ----------
async function api(method, url, body, isForm) {
  const opt = { method, credentials: 'same-origin', headers: {} };
  if (body !== undefined) {
    if (isForm) opt.body = body;
    else { opt.body = JSON.stringify(body); opt.headers['Content-Type'] = 'application/json'; }
  }
  const r = await fetch(url, opt);
  if (r.status === 401 && url !== '/api/login') { showLogin(); throw new Error('Потрібен вхід'); }
  const data = r.headers.get('content-type')?.includes('json') ? await r.json() : null;
  if (!r.ok) throw new Error(data?.detail || `Помилка ${r.status}`);
  return data;
}
function toast(msg, ms = 3200) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), ms);
}
async function guarded(fn) {
  try { return await fn(); } catch (e) { if (e.message !== 'Потрібен вхід') toast(e.message || String(e)); }
}

// ---------- dates & names ----------
const pad = n => String(n).padStart(2, '0');
function parseDate(s) {
  s = (s || '').trim(); if (!s) return '';
  let m, y, mo, d;
  // several possible years ("1882, 1886", "1882 або 1886") -> 1882|1886; a span ("1882-1886", "між 1882 і 1886") -> 1882..1886
  const ys = s.match(/^\d{4}(\s*(,|\/|або|чи|;)\s*\d{4})+$/i) && s.match(/\d{4}/g);
  if (ys) return ys.join('|');
  if ((m = s.match(/^(?:між\s+)?(\d{4})\s*(?:-|–|—|\.\.|і|та|до)\s*(\d{4})$/i))) return +m[1] < +m[2] ? `${m[1]}..${m[2]}` : null;
  if ((m = s.match(/^(\d{1,2})[.\/-](\d{1,2})[.\/-](\d{4})$/))) [, d, mo, y] = m;
  else if ((m = s.match(/^(\d{1,2})[.\/-](\d{4})$/))) [, mo, y] = m;
  else if ((m = s.match(/^(\d{1,2})[.\/](\d{1,2})$/))) [, d, mo] = m; // day and month, year unknown
  else if ((m = s.match(/^(\d{4})$/))) [, y] = m;
  else if ((m = s.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/))) [, y, mo, d] = m;
  else return null;
  if (mo && (+mo < 1 || +mo > 12)) return null;
  if (d && (+d < 1 || +d > 31)) return null;
  if (!y) return `--${pad(mo)}-${pad(d)}`;
  return y + (mo ? '-' + pad(mo) : '') + (d ? '-' + pad(d) : '');
}
function fmtDate(d, q) {
  if (!d) return '';
  if (d.startsWith('--')) return (q === 'about' ? 'бл. ' : '') + `${d.slice(5)}.${d.slice(2, 4)}`;
  if (d.includes('|')) return (q === 'about' ? 'бл. ' : '') + d.split('|').join(' або ');
  if (d.includes('..')) return (q === 'about' ? 'бл. ' : '') + d.replace('..', '–');
  const [y, m, dd] = d.split('-');
  return (q === 'about' ? 'бл. ' : '') + (dd ? `${dd}.${m}.${y}` : m ? `${m}.${y}` : y);
}
const yr = (d, q) => (!d ? '' : d.startsWith('--') ? fmtDate(d, q)
  : (q === 'about' ? '~' : '') + (d.includes('|') ? d.split('|').join('/') : d.includes('..') ? d.replace('..', '–') : d.slice(0, 4)));
const todayISO = () => new Date().toISOString().slice(0, 10);
const isDead = p => !!(p.deceased || p.death_date);
function plural(n) {
  const a = n % 10, b = n % 100;
  return a === 1 && b !== 11 ? 'рік' : a >= 2 && a <= 4 && (b < 12 || b > 14) ? 'роки' : 'років';
}
function ageInfo(p) {
  if (!p.birth_date || p.birth_date.startsWith('--')) return null;
  const dead = isDead(p);
  if (dead && !p.death_date) return null;
  const end = p.death_date || todayISO(), b = p.birth_date;
  if (end.startsWith('--')) return null;
  const approx = p.birth_q === 'about' || b.length < 10 || (dead && (p.death_q === 'about' || end.length < 10));
  let years = +end.slice(0, 4) - +b.slice(0, 4);
  if (/^\d{4}-\d\d/.test(b) && /^\d{4}-\d\d/.test(end) && end.slice(5) < b.slice(5)) years--; // birthday not reached yet
  return years < 0 || (!dead && years > 110) ? null : { years, approx, dead }; // >110 and alive = death just not recorded
}
function ageText(p) {
  const a = ageInfo(p); if (!a) return '';
  const n = `${a.approx ? '~' : ''}${a.years} ${plural(a.years)}`;
  return a.dead ? `${p.sex === 'f' ? 'прожила' : p.sex === 'm' ? 'прожив' : 'прожив(ла)'} ${n}` : n;
}
const fullName = p => [p.surname, p.given, p.patronymic].filter(Boolean).join(' ') || 'Без імені';
function years(p) {
  const b = yr(p.birth_date, p.birth_q), d = yr(p.death_date, p.death_q);
  if (isDead(p)) return `${b || '?'} – ${d || '?'}`;
  return b ? `нар. ${b}` : '';
}
function lifeLine(p) {
  const b = fmtDate(p.birth_date, p.birth_q), d = fmtDate(p.death_date, p.death_q);
  if (isDead(p)) return `${b || '?'} – ${d || '?'}`;
  return b ? `нар. ${b}` : '';
}
const initials = p => ((p.given || '')[0] || '') + ((p.surname || '')[0] || '') || '?';
const sexColor = p => (p.sex === 'm' ? '#3e6fa8' : p.sex === 'f' ? '#b0507a' : '#8a8a8a');
function photoOf(p) {
  const f = p.photo_id && p.files.find(x => x.id === p.photo_id);
  if (!f) return null;
  if (f.has_thumb) return `/files/${f.id}?thumb=1&v=${f.created}`;
  return (f.mime || '').startsWith('image/') ? `/files/${f.id}?v=${f.created}` : null;
}
const CONF = { c: 'підтверджено', p: 'ймовірно', u: 'не підтверджено' };
function fileById(id) {
  for (const p of S.persons) { const f = p.files.find(x => x.id === id); if (f) return f; }
  return null;
}
function badge(fact) {
  if (!fact) return '';
  let s = fact.c ? `<span class="badge ${fact.c}">${CONF[fact.c]}</span>` : '';
  const f = fact.src && fileById(+fact.src);
  if (f) s += ` <a href="/files/${f.id}?v=${f.created}" target="_blank" title="Джерело: ${esc(f.caption || f.orig_name)}">📎</a>`;
  if (fact.note) {
    const n = fact.note.trim(), url = /^https?:\/\/\S+$/.test(n);
    s += `<span class="srcnote">📖 ${url ? `<a href="${esc(n)}" target="_blank" rel="noopener">${esc(trunc(n, 60))}</a>` : esc(n)}</span>`;
  }
  return s;
}

// ---------- graph index ----------
function index() {
  S.P = new Map(S.persons.map(p => [p.id, p]));
  S.spouseFams = new Map(); S.parentFams = new Map();
  const push = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
  for (const f of S.families) {
    for (const k of ['p1', 'p2']) if (f[k]) push(S.spouseFams, f[k], f);
    for (const c of f.children) push(S.parentFams, c.person_id, { f, conf: c.conf, src: c.src, note: c.src_note });
  }
}
const partnerOf = (f, p) => (f.p1 === p ? f.p2 : f.p1);
const parentsOf = p => (S.parentFams.get(p) || []).flatMap(x => [x.f.p1, x.f.p2]).filter(Boolean);
const childrenOf = p => (S.spouseFams.get(p) || []).flatMap(f => f.children.map(c => c.person_id));
const spousesOf = p => (S.spouseFams.get(p) || []).map(f => partnerOf(f, p)).filter(Boolean);

function siblings(p) {
  const pf = (S.parentFams.get(p) || []).map(x => x.f);
  const full = new Set(), half = new Set();
  pf.forEach(f => f.children.forEach(c => c.person_id !== p && full.add(c.person_id)));
  const pfIds = new Set(pf.map(f => f.id));
  parentsOf(p).forEach(par => (S.spouseFams.get(par) || []).forEach(f => {
    if (!pfIds.has(f.id)) f.children.forEach(c => !full.has(c.person_id) && c.person_id !== p && half.add(c.person_id));
  }));
  return { full: [...full], half: [...half] };
}

// ---------- visibility (collapse / expand) ----------
function computeVisible() {
  const root = S.viewRoot, vis = new Set([root]), q = [root];
  const add = x => { if (x && S.P.has(x) && !vis.has(x)) { vis.add(x); q.push(x); } };
  while (q.length) {
    const p = q.shift();
    spousesOf(p).forEach(add);
    if (S.up.has(p)) parentsOf(p).forEach(add);
    if (S.down.has(p)) childrenOf(p).forEach(add);
  }
  return vis;
}
function walk(start, next) {
  const out = new Set(), st = [start];
  while (st.length) for (const x of next(st.pop())) if (x !== S.viewRoot && !out.has(x)) { out.add(x); st.push(x); }
  return out;
}
function collapseUp(p) {
  S.up.delete(p);
  for (const a of walk(p, parentsOf)) { S.up.delete(a); S.down.delete(a); }
}
function collapseDown(p) {
  S.down.delete(p);
  for (const d of walk(p, childrenOf)) { S.down.delete(d); S.up.delete(d); }
}
function expandAll() { S.persons.forEach(p => { S.up.add(p.id); S.down.add(p.id); }); }
function collapseAll() { S.up.clear(); S.down.clear(); }
function saveViewState() {
  try {
    localStorage.setItem('rodovid:' + S.tree.id, JSON.stringify({
      mode: S.mode, viewRoot: S.viewRoot, up: [...S.up], down: [...S.down],
    }));
  } catch (e) { /* storage unavailable: state just isn't remembered */ }
}
function loadViewState() {
  let st = null;
  try { st = JSON.parse(localStorage.getItem('rodovid:' + S.tree.id)); } catch (e) { /* ignore */ }
  S.mode = st?.mode || S.mode || 'h';
  S.viewRoot = st && S.P.has(st.viewRoot) ? st.viewRoot : S.tree.root_id;
  if (!S.P.has(S.viewRoot)) S.viewRoot = S.persons[0]?.id ?? null;
  if (st) { S.up = new Set(st.up); S.down = new Set(st.down); } else { S.up = new Set(); S.down = new Set(); expandAll(); }
}

// ---------- layout ----------
const DIM = { h: { W: 236, H: 62, gapIn: 6, gapU: 22, LG: 90 }, v: { W: 150, H: 206, gapIn: 12, gapU: 40, LG: 84 }, c: { W: 74, H: 96, gapIn: 8, gapU: 22, LG: 54 }, l: { W: 74, H: 96, gapIn: 8, gapU: 22, LG: 54 } };

// when a marriage has no date, its first child's birth tells which marriage came first
// ...and with neither, a spouse's death closes the marriage (a widow's late husband was her earlier marriage)
const famDate = f => f.marriage_date || f.children.map(c => S.P.get(c.person_id)?.birth_date).filter(d => d && !d.startsWith('--')).sort()[0]
  || [f.p1, f.p2].map(p => S.P.get(p)?.death_date).filter(d => d && !d.startsWith('--')).sort()[0] || '9999';
function arrangeUnit(comp) {
  if (comp.length === 1) return comp;
  const sexRank = x => ({ m: 0, '': 1, f: 2 }[S.P.get(x).sex] ?? 1);
  if (comp.length === 2) return comp.sort((a, b) => sexRank(a) - sexRank(b));
  const inComp = new Set(comp);
  const deg = x => spousesOf(x).filter(s => inComp.has(s)).length;
  const center = comp.reduce((a, b) => (deg(b) > deg(a) ? b : a));
  const fams = (S.spouseFams.get(center) || []).filter(f => inComp.has(partnerOf(f, center)))
    .sort((a, b) => famDate(a).localeCompare(famDate(b)));
  const sp = fams.map(f => partnerOf(f, center));
  const rest = comp.filter(x => x !== center && !sp.includes(x));
  const simple = [sp[0], center, ...sp.slice(1), ...rest];
  // a chain of remarriages (a widow marrying a widower with wives of his own): try every order and keep
  // spouses as close as possible, couples with children closest; earlier marriages stay to the left
  if (comp.length > 7 || !rest.length) return simple;
  const couples = [];
  comp.forEach(x => (S.spouseFams.get(x) || []).forEach(f => {
    const y = partnerOf(f, x);
    if (inComp.has(y) && x < y) couples.push([x, y, f]);
  }));
  const byP = new Map(comp.map(x => [x, couples.filter(c => c[0] === x || c[1] === x)
    .sort((a, b) => famDate(a[2]).localeCompare(famDate(b[2]))).map(c => (c[0] === x ? c[1] : c[0]))]));
  const cost = ord => {
    const at = new Map(ord.map((x, i) => [x, i]));
    let c = 0;
    couples.forEach(([x, y, f]) => { const dd = Math.abs(at.get(x) - at.get(y)) - 1; c += dd * dd * (f.children.length ? 300 : 100); });
    byP.forEach((sps, x) => sps.forEach((s, i) => i && at.get(s) < at.get(sps[i - 1]) && (c += 1)));
    return c;
  };
  let best = simple, bestC = cost(simple);
  const perm = (left, acc) => {
    if (!left.length) { const c = cost(acc); if (c < bestC) { bestC = c; best = acc; } return; }
    left.forEach((x, i) => perm([...left.slice(0, i), ...left.slice(i + 1)], [...acc, x]));
  };
  perm(comp, []);
  return best;
}

function layout(vis) {
  const root = S.viewRoot, gen = new Map([[root, 0]]), order = [root], q = [root];
  while (q.length) {
    const p = q.shift(), g = gen.get(p);
    const set = (x, v) => { if (vis.has(x) && !gen.has(x)) { gen.set(x, v); q.push(x); order.push(x); } };
    spousesOf(p).forEach(x => set(x, g));
    parentsOf(p).forEach(x => set(x, g - 1));
    childrenOf(p).forEach(x => set(x, g + 1));
  }
  const d = DIM[S.mode], sS = S.mode === 'h' ? d.H : d.W, sG = S.mode === 'h' ? d.W : d.H;
  const unitOf = new Map(), layers = new Map();
  for (const p of order) {
    if (unitOf.has(p)) continue;
    const g = gen.get(p), comp = [], st = [p], seen = new Set([p]);
    while (st.length) {
      const x = st.pop(); comp.push(x);
      for (const s of spousesOf(x)) if (vis.has(s) && gen.get(s) === g && !seen.has(s) && !unitOf.has(s)) { seen.add(s); st.push(s); }
    }
    const u = { members: arrangeUnit(comp), x: 0 };
    u.members.forEach(m => unitOf.set(m, u));
    if (!layers.has(g)) layers.set(g, []);
    layers.get(g).push(u);
  }
  const uw = u => u.members.length * sS + (u.members.length - 1) * d.gapIn;
  const off = i => i * (sS + d.gapIn);
  const gs = [...layers.keys()].sort((a, b) => a - b);
  const pos = new Map();
  const setUnit = (u, x) => { u.x = x; u.members.forEach((m, i) => pos.set(m, x + off(i))); };
  const placeLayer = g => { let x = 0; for (const u of layers.get(g)) { setUnit(u, x); x += uw(u) + d.gapU; } };
  gs.forEach(placeLayer);
  const center = m => pos.get(m) + sS / 2;
  const nb = (m, dir) => (dir < 0 ? parentsOf(m) : childrenOf(m)).filter(x => vis.has(x) && gen.get(x) === gen.get(m) + dir);
  const desire = (u, dir) => {
    let sum = 0, n = 0;
    u.members.forEach((m, i) => {
      const ns = nb(m, dir);
      if (ns.length) { sum += ns.reduce((a, x) => a + center(x), 0) / ns.length - sS / 2 - off(i); n++; }
    });
    return n ? sum / n : null;
  };
  const sweeps = fn => { for (let it = 0; it < 5; it++) { gs.slice(1).forEach(g => fn(g, -1)); gs.slice(0, -1).reverse().forEach(g => fn(g, 1)); } };
  // 1) order units by barycenter of their relatives; keep the ordering with the fewest crossing lines
  // crossings between layer g and g+1; a child's line starts at the middle of its parents' couple
  const crossPair = g => {
    if (!layers.has(g) || !layers.has(g + 1)) return 0;
    const ix = g2 => { const m = new Map(); let i = 0; layers.get(g2).forEach(u => u.members.forEach(p => m.set(p, i++))); return m; };
    const top = ix(g), bot = ix(g + 1), E = [];
    bot.forEach((ci, c) => (S.parentFams.get(c) || []).forEach(({ f }) => {
      const ps = [f.p1, f.p2].filter(p => top.has(p));
      if (ps.length) E.push([ps.reduce((a, p) => a + top.get(p), 0) / ps.length, ci]);
    }));
    let n = 0;
    for (let a = 0; a < E.length; a++) for (let b = a + 1; b < E.length; b++) if ((E[a][0] - E[b][0]) * (E[a][1] - E[b][1]) < 0) n++;
    return n;
  };
  const crossings = () => gs.reduce((n, g) => n + crossPair(g), 0);
  const snap = () => new Map(gs.map(g => [g, layers.get(g).map(u => ({ u, m: [...u.members] }))]));
  let best = snap(), bestN = crossings();
  for (let it = 0; it < 10 && bestN > 0; it++) {
    for (const [dir, seq] of [[-1, gs.slice(1)], [1, gs.slice(0, -1).reverse()]]) for (const g of seq) {
      const us = layers.get(g);
      if (dir < 0) us.forEach(u => { // a couple: the partner whose parents stand further left goes left
        if (u.members.length !== 2) return;
        const pc = m => { const ns = nb(m, -1); return ns.length ? ns.reduce((a, x) => a + center(x), 0) / ns.length : null; };
        const [a, b] = u.members.map(pc);
        if (a != null && b != null && a > b) u.members.reverse();
      });
      // no relatives on this side (e.g. a couple whose own parents aren't in the tree): follow the other side
      us.forEach(u => { const v = desire(u, dir) ?? desire(u, -dir); u.key = v == null ? u.x : v; });
      us.sort((a, b) => a.key - b.key); placeLayer(g);
    }
    const n = crossings();
    if (n < bestN) { bestN = n; best = snap(); }
  }
  best.forEach((arr, g) => { layers.set(g, arr.map(x => { x.u.members = x.m; return x.u; })); placeLayer(g); });
  // polish: swap neighbouring units / flip couples while that removes crossings
  const local = g => crossPair(g - 1) + crossPair(g);
  // moving a unit takes its descendants along: re-sort the layers below by their parents' places (stable)
  const sortDown = g0 => gs.filter(g => g > g0 && layers.has(g - 1)).forEach(g => {
    const ix = new Map(); let i = 0, last = -1;
    layers.get(g - 1).forEach(u => u.members.forEach(p => ix.set(p, i++)));
    const k = new Map(layers.get(g).map(u => {
      const ps = u.members.flatMap(m => parentsOf(m).filter(x => ix.has(x)).map(x => ix.get(x)));
      if (ps.length) last = ps.reduce((a, b) => a + b, 0) / ps.length;
      return [u, last];
    }));
    layers.get(g).sort((a, b) => k.get(a) - k.get(b));
  });
  for (let pass = 0, better = true; better && pass < 30; pass++) {
    better = false;
    for (const g of gs) {
      const us = layers.get(g);
      const sw = (arr, i) => { [arr[i], arr[i + 1]] = [arr[i + 1], arr[i]]; };
      for (let i = 0; i + 1 < us.length; i++) {
        const before = local(g);
        sw(us, i);
        const after = local(g);
        if (after < before) { better = true; continue; }
        // a tie can still be the first half of a fix: pair it with one swap in a neighbouring layer
        let fixed = false;
        if (after === before) {
          const total = crossings() ;
          for (const g2 of [g - 1, g + 1]) {
            const vs = layers.get(g2); if (!vs) continue;
            for (let j = 0; j + 1 < vs.length && !fixed; j++) { sw(vs, j); if (crossings() < total) fixed = true; else sw(vs, j); }
            if (fixed) break;
          }
        }
        if (!fixed) {
          sw(us, i);
          const total = crossings(), keep = gs.filter(g2 => g2 > g).map(g2 => [g2, [...layers.get(g2)]]);
          sw(us, i); sortDown(g);
          if (crossings() < total) fixed = true;
          else { sw(us, i); keep.forEach(([g2, a]) => layers.set(g2, a)); }
        }
        if (fixed) better = true;
      }
      for (const u of us) { // mirror a couple, or a whole chain of remarriages (descendants re-sorted to follow)
        if (u.members.length < 2) continue;
        const before = local(g); u.members.reverse();
        if (local(g) < before) { better = true; continue; }
        u.members.reverse();
        const total = crossings(), keep = gs.filter(g2 => g2 > g).map(g2 => [g2, [...layers.get(g2)]]);
        u.members.reverse(); sortDown(g);
        if (crossings() < total) better = true;
        else { u.members.reverse(); keep.forEach(([g2, a]) => layers.set(g2, a)); }
      }
    }
  }
  gs.forEach(placeLayer);
  // 2) pull units toward relatives while keeping order and spacing
  const pull = (g, dir) => {
    const us = layers.get(g), n = us.length;
    const want = us.map(u => { const v = desire(u, dir); return v == null ? u.x : v; });
    const L = [], R = [];
    for (let i = 0; i < n; i++) L[i] = i ? Math.max(want[i], L[i - 1] + uw(us[i - 1]) + d.gapU) : want[i];
    for (let i = n - 1; i >= 0; i--) R[i] = i < n - 1 ? Math.min(want[i], R[i + 1] - uw(us[i]) - d.gapU) : want[i];
    let prev = -Infinity;
    us.forEach((u, i) => { const x = Math.max((L[i] + R[i]) / 2, prev); setUnit(u, x); prev = x + uw(u) + d.gapU; });
  };
  sweeps(pull);
  // last word to the children: each stands under their parents' marriage where there is room
  gs.slice(1).forEach(g => pull(g, -1));
  // a couple where only one partner has parents in view: that partner stands on the parents' side,
  // so their line doesn't drop under a parent's other family (no change to the order of units),
  // unless that makes lines cross (e.g. both partners have children from other marriages)
  layers.forEach((us, g) => us.forEach(u => {
    if (u.members.length !== 2) return;
    const [a, b] = u.members.map(m => nb(m, -1)), has = a.length ? 0 : b.length ? 1 : -1;
    if (has < 0 || (a.length && b.length)) return;
    const pc = (has ? b : a).reduce((s, x) => s + center(x), 0) / (has ? b : a).length;
    const c = u.x + uw(u) / 2;
    if (!(has ? pc < c : pc > c)) return;
    const before = local(g); u.members.reverse();
    if (local(g) > before) u.members.reverse(); else setUnit(u, u.x);
  }));
  let minS = Infinity; pos.forEach(v => (minS = Math.min(minS, v)));
  const box = new Map();
  for (const [p, s] of pos) {
    const gp = (gen.get(p) - gs[0]) * (sG + d.LG), ss = s - minS;
    box.set(p, S.mode === 'h' ? { x: gp, y: ss, w: d.W, h: d.H } : { x: ss, y: gp, w: d.W, h: d.H });
  }
  return { box, vis };
}

// ---------- svg rendering ----------
const SVG_CSS = `
.card{cursor:pointer}.card .bg{fill:#fff;stroke:#ddd6c9;stroke-width:1}.card:hover .bg{stroke:#6f8a3c;stroke-width:1.5}
.card.m .bg{fill:#edf3fb;stroke:#9dbbe0}.card.f .bg{fill:#fcf0f5;stroke:#e3afc6}
.card.dead .bg{fill:#f3f0ea}.card.m.dead .bg{fill:#e7ebf0}.card.f.dead .bg{fill:#f1e7eb}
.card:hover .bg{stroke:#6f8a3c;stroke-width:1.5}.card.root .bg{stroke:#556b2f;stroke-width:2.5}
.sx{font:700 17px system-ui,sans-serif}.sx.m{fill:#3e6fa8}.sx.f{fill:#b0507a}
.nm{font:650 13px system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;fill:#2b2a27}
.sm{font:11.5px system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;fill:#7a756c}
.ini{font:600 15px system-ui,sans-serif;fill:#fff}.ini.big{font-size:24px}
.q{font:700 12px system-ui,sans-serif;fill:#b8860b}
.tg{cursor:pointer}.tg circle{fill:#fff;stroke:#556b2f;stroke-width:1.3}.tg:hover circle{fill:#eef2e6}.tg path{stroke:#556b2f;stroke-width:1.8;fill:none}
.ln{fill:none;stroke:#9b937f;stroke-width:1.6}.ln.p{stroke-dasharray:2 4}.ln.u{stroke-dasharray:6 4;stroke:#c2a0a0}.ln.div{stroke-dasharray:4 4}
.ttl{font:650 22px system-ui,sans-serif;fill:#2b2a27}
.card.cat .bg,.card.cat:hover .bg,.card.cat.dead .bg,.card.cat.root .bg{fill:transparent;stroke:none}.cat:hover .head{stroke:#6f8a3c;stroke-width:2}.cat.root .head{stroke:#556b2f;stroke-width:3}
.cat.dead .head,.cat.dead image{opacity:.7}.cn{font:650 10px system-ui,sans-serif;fill:#2b2a27}.cs{font:9px system-ui,sans-serif;fill:#7a756c}
.mdot{fill:#d9534f;stroke:#fff;stroke-width:1.5;cursor:pointer}.mnum{cursor:pointer}.mnum text{font:700 10px system-ui,sans-serif;fill:#fff;pointer-events:none}.mdot:hover{fill:#b52b27}`;

const trunc = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const pt = (g, s) => (S.mode === 'h' ? `${g},${s}` : `${s},${g}`);
const geo = b => (S.mode === 'h'
  ? { g0: b.x, g1: b.x + b.w, s0: b.y, sS: b.h }
  : { g0: b.y, g1: b.y + b.h, s0: b.x, sS: b.w });

// Lane = how far below the parents a family's horizontal bar runs. Pick the lane order whose lines cross least:
// a family's drop from its parents must not pass through a higher bar, its drops to children not through a lower one.
function laneCrossings(order) {
  let n = 0;
  const inside = (x, f) => x > f.lo + 0.5 && x < f.hi - 0.5;
  order.forEach((fi, i) => order.forEach((fj, j) => {
    if (i === j) return;
    if (j < i && inside(fi.s, fj)) n++;                        // fi's drop crosses fj's bar above it
    if (j > i) fi.ks.forEach(k => { if (inside(k, fj)) n++; }); // fi's child lines cross fj's bar below
  }));
  return n;
}
function bestLanes(arr) {
  if (arr.length < 2) return arr;
  if (arr.length > 6) return arr; // shortcut: brute force only for up to 6 families in one gap (720 orders)
  let best = arr, bestN = laneCrossings(arr);
  const perm = (rest, acc) => {
    if (!bestN) return;
    if (!rest.length) { const n = laneCrossings(acc); if (n < bestN) { bestN = n; best = acc; } return; }
    rest.forEach((x, i) => perm([...rest.slice(0, i), ...rest.slice(i + 1)], [...acc, x]));
  };
  perm(arr, []);
  return best;
}
// a lone parent's line to the children starts off-centre, toward the children, so it doesn't run along
// the line from that parent's marriage to a child standing right below them
const soloS = (s, sS, ks) => (ks.length ? s + Math.sign(ks.reduce((a, b) => a + b, 0) / ks.length - s) * sS / 4 : s);
const FAM_COLORS = ['#8a7f6a', '#3e7cb1', '#c0702a', '#5f8f3a', '#9b5fa8', '#c0504d', '#2a9d8f', '#a8892a'];
function edgesSVG(L) {
  let out = '', fi = 0;
  // couples that don't stand side by side (remarriages): each gets its own bar, lower the wider it spans,
  // so bars of different marriages don't run along each other
  const centre = p => { const q = geo(L.box.get(p)); return q.s0 + q.sS / 2; };
  const span = f => Math.abs(centre(f.p1) - centre(f.p2));
  const both = S.families.filter(f => f.p1 && f.p2 && L.box.has(f.p1) && L.box.has(f.p2));
  const barOff = new Map(both.map(f => {
    const row = Math.round(geo(L.box.get(f.p1)).g1), lo = Math.min(centre(f.p1), centre(f.p2)), hi = lo + span(f);
    const under = new Set(both.filter(h => h !== f && Math.round(geo(L.box.get(h.p1)).g1) === row && span(h) < span(f) - 1 &&
      Math.max(centre(h.p1), centre(h.p2)) > lo + 1 && Math.min(centre(h.p1), centre(h.p2)) < hi - 1).map(span));
    return [f.id, 12 + under.size * 8];
  }));
  // where the marriage dot goes: the middle of the bar, but never right under someone who isn't in this marriage
  const dotAt = (f, s0, s1) => {
    const mid = (s0 + s1) / 2, row = Math.round(geo(L.box.get(f.p1)).g1);
    const others = [...L.box].filter(([p, b]) => p !== f.p1 && p !== f.p2 && Math.round(geo(b).g1) === row).map(([, b]) => geo(b))
      .filter(q => q.s0 + q.sS > Math.min(s0, s1) && q.s0 < Math.max(s0, s1));
    if (!others.some(q => mid > q.s0 - 3 && mid < q.s0 + q.sS + 3)) return mid;
    // the gap between cards (partners' own cards included) nearest to the middle
    const half = geo(L.box.get(f.p1)).sS / 2, gaps = [];
    let prevEnd = Math.min(s0, s1) + half;
    others.sort((a, b) => a.s0 - b.s0).forEach(q => { gaps.push((prevEnd + q.s0) / 2); prevEnd = q.s0 + q.sS; });
    gaps.push((prevEnd + Math.max(s0, s1) - half) / 2);
    // on a tie, next to the partner with fewer marriages (the other one's gaps hold their other marriages' dots)
    const lone = spousesOf(f.p1).length <= spousesOf(f.p2).length ? s0 : s1;
    const w = x => Math.abs(x - mid) + Math.abs(x - lone) / 100;
    return gaps.reduce((a, b) => (w(b) < w(a) ? b : a));
  };
  // families whose child lines share a gap get their own lane, so lines from different marriages don't merge
  const lanes = new Map(), laneOf = new Map();
  for (const f of S.families) {
    const ps = [f.p1, f.p2].filter(x => x && L.box.has(x));
    if (!ps.length || !f.children.some(c => L.box.has(c.person_id))) continue;
    const g = geo(L.box.get(ps[0])), key = Math.round(g.g1);
    if (!lanes.has(key)) lanes.set(key, []);
    const ks = f.children.filter(c => L.box.has(c.person_id)).map(c => { const q = geo(L.box.get(c.person_id)); return q.s0 + q.sS / 2; });
    let sa = ps.reduce((a, p) => { const q = geo(L.box.get(p)); return a + q.s0 + q.sS / 2; }, 0) / ps.length;
    if (ps.length === 1) sa = soloS(sa, g.sS, ks);
    else sa = dotAt(f, centre(ps[0]), centre(ps[1]));
    lanes.get(key).push({ f, s: sa, ks, lo: Math.min(sa, ...ks), hi: Math.max(sa, ...ks) });
  }
  lanes.forEach(arr => {
    arr.sort((a, b) => a.s - b.s);
    const order = bestLanes(arr);
    order.forEach((x, i) => laneOf.set(x.f.id, [i, arr.length]));
  });
  for (const f of S.families) {
    const partners = [f.p1, f.p2].filter(x => x && L.box.has(x));
    if (!partners.length) continue;
    const kids = f.children.filter(c => L.box.has(c.person_id));
    if (partners.length === 1 && !kids.length) continue;
    const gs = partners.map(p => geo(L.box.get(p)));
    const bg = Math.max(...gs.map(g => g.g1)) + (barOff.get(f.id) ?? 12);
    const cls = f.divorce_date ? 'ln div' : 'ln';
    const sc = gs.map(g => g.s0 + g.sS / 2);
    if (partners.length === 1) sc[0] = soloS(sc[0], gs[0].sS, kids.map(c => { const q = geo(L.box.get(c.person_id)); return q.s0 + q.sS / 2; }));
    const colour = FAM_COLORS[fi++ % FAM_COLORS.length]; // each family's lines to its children get their own colour
    const col = `style="stroke:${colour}"`;
    // a remarriage: its own colour from the spouses down to the children, and its number in the dot
    const nthOf = p => { const fs = (S.spouseFams.get(p) || []).slice().sort((x, y) => famDate(x).localeCompare(famDate(y))); return fs.length > 1 ? fs.indexOf(f) + 1 : 0; };
    const many = partners.length === 2 ? [f.p1, f.p2].sort((x, y) => spousesOf(y).length - spousesOf(x).length)[0] : null;
    const nth = many ? nthOf(many) : 0;
    const nthTip = many ? [f.p1, f.p2].filter(p => nthOf(p)).map(p => `${nthOf(p)}-й шлюб: ${esc(S.P.get(p)?.given || S.P.get(p)?.name || '')}`.trim()).join('; ') : '';
    const bcol = nth ? col : '';
    gs.forEach((g, i) => (out += `<path class="${cls}" ${bcol} d="M${pt(g.g1, sc[i])}L${pt(bg, sc[i])}"/>`));
    if (partners.length === 2) out += `<path class="${cls}" ${bcol} d="M${pt(bg, sc[0])}L${pt(bg, sc[1])}"/>`;
    const dot = partners.length === 2 ? dotAt(f, sc[0], sc[1]) : null;
    if (partners.length === 2) { // marriage dot: click it to edit the marriage date and place
      const [x, y] = pt(bg, dot).split(',');
      const m = [fmtDate(f.marriage_date, f.marriage_q), f.marriage_place].filter(Boolean).join(', ');
      const small = 'cl'.includes(S.mode);
      const tip = `<title>${nthTip ? nthTip + '. ' : ''}${m ? '⚭ ' + esc(m) : 'Шлюб: дату не вказано'} — натисніть, щоб змінити</title>`;
      out += nth
        ? `<g class="mnum" data-fam="${f.id}"><circle class="mdot" data-fam="${f.id}" cx="${x}" cy="${y}" r="${small ? 7 : 8}" style="fill:${colour}"/><text x="${x}" y="${+y + 3.5}" text-anchor="middle" data-fam="${f.id}">${nth}</text>${tip}</g>`
        : `<circle class="mdot" data-fam="${f.id}" cx="${x}" cy="${y}" r="${small ? 4 : 5}">${tip}</circle>`;
    }
    if (!kids.length) continue;
    const a = dot ?? sc[0];
    const kg = kids.map(c => ({ c, g: geo(L.box.get(c.person_id)) }));
    const cg = Math.min(...kg.map(k => k.g.g0));
    const [li, ln] = laneOf.get(f.id) || [0, 1];
    const mid = cg > bg ? bg + (cg - bg) * (li + 1) / (ln + 1) : bg;
    const ks = kg.map(k => k.g.s0 + k.g.sS / 2);
    out += `<path class="ln" ${col} d="M${pt(bg, a)}L${pt(mid, a)}M${pt(mid, Math.min(a, ...ks))}L${pt(mid, Math.max(a, ...ks))}"/>`;
    kg.forEach((k, i) => (out += `<path class="ln ${k.c.conf === 'u' || k.c.conf === 'p' ? k.c.conf : ''}" ${col} d="M${pt(mid, ks[i])}L${pt(k.g.g0, ks[i])}"/>`));
  }
  return out;
}

function toggleSVG(p, b, L, which) {
  const has = which === 'up' ? parentsOf(p.id).length : childrenOf(p.id).length;
  if (!has) return '';
  const rel = which === 'up' ? parentsOf(p.id) : childrenOf(p.id);
  const open = rel.every(x => L.vis.has(x));
  const g = geo(b), gg = which === 'up' ? g.g0 : g.g1, ss = g.s0 + g.sS * 0.82;
  const [cx, cy] = pt(gg, ss).split(',').map(Number);
  const title = which === 'up' ? (open ? 'Сховати предків' : 'Показати батьків') : (open ? 'Сховати нащадків' : 'Показати дітей');
  const small = 'cl'.includes(S.mode), r = small ? 7 : 9, k = small ? 3 : 4;
  const ic = open ? `M${cx - k},${cy}h${2 * k}` : `M${cx - k},${cy}h${2 * k}M${cx},${cy - k}v${2 * k}`;
  return `<g class="tg" data-tg="${which}:${p.id}"><title>${title}</title><circle cx="${cx}" cy="${cy}" r="${r}"/><path d="${ic}"/></g>`;
}

function photoSVG(p, cx, cy, r, href, big) {
  const id = `c${p.id}`;
  if (href) return `<clipPath id="${id}"><circle cx="${cx}" cy="${cy}" r="${r}"/></clipPath>` +
    `<image href="${esc(href)}" x="${cx - r}" y="${cy - r}" width="${2 * r}" height="${2 * r}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${id})"/>`;
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${sexColor(p)}" opacity=".75"/>` +
    `<text class="ini${big ? ' big' : ''}" x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="central">${esc(initials(p))}</text>`;
}

// Coat for a person's cat: picked from the id, so it never changes between visits
// fox coats: [fur, cheeks, inside of the ears] — red, fiery, golden, dark red, arctic white, silver
const COATS = [['#e07b39', '#fff8ef', '#3a2a22'], ['#c8562a', '#fff3e6', '#2e2220'], ['#e6a04f', '#fff6e8', '#5a3a22'],
  ['#b44a22', '#fbeee0', '#2a1e1a'], ['#ece7df', '#ffffff', '#9a9a9a'], ['#7d7f84', '#f0f0f0', '#2e2e30'], ['#d9823a', '#fdf1de', '#4a3020']];
const CUBS = [['#e3b765', '#9a6526', '#a0561c'], ['#d9a441', '#8a5a22', '#8b4513'], ['#e8c27a', '#a8743a', '#b5651d'],
  ['#c98b2e', '#7a4a1c', '#6e3510'], ['#dcae5a', '#8f5e27', '#c2702a'], ['#b8792a', '#6e4218', '#5a2e0e']];
function maneSVG(x, y, mane) {
  let s = '';
  for (let i = 0; i < 14; i++) {
    const t = (i / 14) * 2 * Math.PI;
    s += `<circle cx="${(x + 25 + 19.5 * Math.cos(t)).toFixed(1)}" cy="${(y + 27 + 19.5 * Math.sin(t)).toFixed(1)}" r="7.5" fill="${mane}"/>`;
  }
  return s;
}
function lionFace(x, y, base, dark, mane, pat, id, head) {
  const ear = (cx, cy) => `<circle cx="${cx}" cy="${cy}" r="5.5" fill="${base}" stroke="#00000022"/><circle cx="${cx}" cy="${cy}" r="2.7" fill="${dark}" opacity=".6"/>`;
  return maneSVG(x, y, mane) + ear(x + 13, y + 11) + ear(x + 37, y + 11) +
    `<ellipse class="head" cx="${x + 25}" cy="${y + 28}" rx="17" ry="16.5" fill="${base}" stroke="#00000022"/>` +
    (pat % 2 ? `<g fill="${dark}" opacity=".22"><circle cx="${x + 16}" cy="${y + 21}" r="1.7"/><circle cx="${x + 34}" cy="${y + 21}" r="1.7"/><circle cx="${x + 13}" cy="${y + 30}" r="1.4"/><circle cx="${x + 37}" cy="${y + 30}" r="1.4"/></g>` : '') +
    // гривка: a fringe of mane falling onto the forehead
    `<g fill="${mane}"><circle cx="${x + 19.5}" cy="${y + 13.5}" r="4.5"/><circle cx="${x + 25}" cy="${y + 12.5}" r="5"/><circle cx="${x + 30.5}" cy="${y + 13.5}" r="4.5"/></g>` +
    `<ellipse cx="${x + 25}" cy="${y + 35.5}" rx="9.5" ry="6.8" fill="#fbecd0"/>` +
    `<g fill="#8a6a4a" opacity=".7">${[[-5, 35], [-7, 38], [-4.5, 39], [5, 35], [7, 38], [4.5, 39]].map(([dx, dy]) => `<circle cx="${x + 25 + dx}" cy="${y + dy}" r=".85"/>`).join('')}</g>` +
    `<circle cx="${x + 19}" cy="${y + 26}" r="2.3" fill="#2e2a28"/><circle cx="${x + 31}" cy="${y + 26}" r="2.3" fill="#2e2a28"/>` +
    `<circle cx="${x + 19.8}" cy="${y + 25.2}" r=".8" fill="#fff"/><circle cx="${x + 31.8}" cy="${y + 25.2}" r=".8" fill="#fff"/>` +
    `<path d="M${x + 22},${y + 31}h6l-3,3.6z" fill="#5a3a2a"/><path d="M${x + 25},${y + 34.6}v2.2M${x + 25},${y + 36.8}q-2.6,2.2 -4.4,0M${x + 25},${y + 36.8}q2.6,2.2 4.4,0" stroke="#5a3a2a" stroke-width="1.1" fill="none" stroke-linecap="round"/>` +
    `<clipPath id="${id}"><path d="${head}"/></clipPath>`;
}
function catSVG(p, b, L, imgHref) {
  const dead = isDead(p), root = p.id === S.tree.root_id, h = (p.id * 2654435761) >>> 0;
  const lion = S.mode === 'l';
  const [base, spot, mane] = (lion ? CUBS : COATS)[h % (lion ? CUBS : COATS).length], pat = (h >>> 8) % 4;
  const x = b.x + (b.w - 50) / 2, y = b.y + 2;
  const circ = (cx, cy, r) => `M${cx - r},${cy}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0`;
  const head = lion ? `M${x + 8},${y + 28}a17,16.5 0 1,0 34,0a17,16.5 0 1,0 -34,0` : `M${x + 3},${y + 22}L${x + 7},${y}L${x + 19},${y + 13}H${x + 31}L${x + 43},${y}L${x + 47},${y + 22}Q${x + 46},${y + 33} ${x + 25},${y + 47}Q${x + 4},${y + 33} ${x + 3},${y + 22}Z`;
  const href = imgHref(p), id = `c${p.id}`;
  let s = `<g class="card cat${dead ? ' dead' : ''}${root ? ' root' : ''}" data-pid="${p.id}">` +
    `<title>${esc(fullName(p))}${p.birth_place ? '\n' + esc(p.birth_place) : ''}</title>` +
    `<rect class="bg" x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}"/>`;
  if (href) {
    if (lion) s += maneSVG(x, y, mane); // photo sits inside the mane
    s += `<clipPath id="${id}"><path d="${head}"/></clipPath><image href="${esc(href)}" x="${x}" y="${y}" width="50" height="49" preserveAspectRatio="xMidYMid slice" clip-path="url(#${id})"/>` +
      `<path class="head" d="${head}" fill="none" stroke="#ddd6c9"/>`;
  } else {
    if (lion) s += lionFace(x, y, base, spot, mane, pat, id, head);
    else s += `<clipPath id="${id}"><path d="${head}"/></clipPath><path class="head" d="${head}" fill="${base}" stroke="#00000022"/>` +
      `<path d="M${x + 9},${y + 5}L${x + 11},${y + 16}L${x + 17},${y + 13}Z M${x + 41},${y + 5}L${x + 39},${y + 16}L${x + 33},${y + 13}Z" fill="${mane}"/>` +
      // white cheeks and muzzle
      `<path d="M${x + 3},${y + 23}Q${x + 15},${y + 26} ${x + 25},${y + 33}Q${x + 35},${y + 26} ${x + 47},${y + 23}Q${x + 46},${y + 33} ${x + 25},${y + 47}Q${x + 4},${y + 33} ${x + 3},${y + 23}Z" fill="${spot}"/>` +
      (pat === 1 ? `<path d="M${x + 25},${y + 14}l-2.5,8h5z" fill="${spot}" opacity=".9"/>` : '') +
      `<ellipse cx="${x + 17}" cy="${y + 24}" rx="2.2" ry="2.7" fill="#2e2a28"/><ellipse cx="${x + 33}" cy="${y + 24}" rx="2.2" ry="2.7" fill="#2e2a28"/>` +
      `<circle cx="${x + 17.7}" cy="${y + 23.2}" r=".8" fill="#fff"/><circle cx="${x + 33.7}" cy="${y + 23.2}" r=".8" fill="#fff"/>` +
      `<ellipse cx="${x + 25}" cy="${y + 43.5}" rx="3.2" ry="2.3" fill="#2a1e1a"/>`;
  }
  s += `<rect x="${x + 13}" y="${y + 48}" width="24" height="4" rx="2" fill="${sexColor(p)}"/>`; // collar = sex
  // shape as well as colour, so sex is readable without telling blue from pink
  if (p.sex === 'm') s += `<path d="M${x + 25},${y + 50}l-7,-4.5v9zM${x + 25},${y + 50}l7,-4.5v9z" fill="#3e6fa8" stroke="#fff" stroke-width=".8"/><circle cx="${x + 25}" cy="${y + 50}" r="2" fill="#2c5585"/>`;
  if (p.sex === 'f') { const bx = x + (lion ? 40 : 38), by = y + (lion ? 6 : 9);
    s += `<path d="M${bx},${by}l-7,-5.5v11zM${bx},${by}l7,-5.5v11z" fill="#e0679a" stroke="#fff" stroke-width=".8"/><circle cx="${bx}" cy="${by}" r="2.2" fill="#b0507a"/>`; }
  const cx = b.x + b.w / 2, line = (cls, yy, t, n) => (t ? `<text class="${cls}" x="${cx}" y="${b.y + yy}" text-anchor="middle">${esc(trunc(t, n))}</text>` : '');
  s += line('cn', 66, p.given || p.surname || '?', 13) + line('cs', 77, p.surname, 14) + line('cs', 88, years(p).replace('нар. ', ''), 15);
  if (['birth', 'death'].some(k => ['p', 'u'].includes(p.facts?.[k]?.c))) s += `<text class="q" x="${b.x + 4}" y="${b.y + 12}">?</text>`;
  return s + toggleSVG(p, b, L, 'up') + toggleSVG(p, b, L, 'down') + '</g>';
}

function cardSVG(p, b, L, imgHref) {
  if ('cl'.includes(S.mode)) return catSVG(p, b, L, imgHref);
  const dead = isDead(p), root = p.id === S.tree.root_id;
  const unsure = ['birth', 'death'].some(k => ['p', 'u'].includes(p.facts?.[k]?.c));
  const age = ageText(p), yrs = years(p);
  const sx = p.sex === 'm' || p.sex === 'f' ? ' ' + p.sex : '';
  let s = `<g class="card${sx}${dead ? ' dead' : ''}${root ? ' root' : ''}" data-pid="${p.id}">` +
    `<title>${esc(fullName(p))}${p.birth_place ? '\n' + esc(p.birth_place) : ''}</title>` +
    `<rect class="bg" x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="9"/>`;
  if (S.mode === 'h') {
    s += `<rect x="${b.x}" y="${b.y + 6}" width="6" height="${b.h - 12}" rx="3" fill="${sexColor(p)}"/>`;
    if (sx) s += `<text class="sx${sx}" x="${b.x + b.w - 13}" y="${b.y + 18}" text-anchor="middle">${p.sex === 'm' ? '♂' : '♀'}</text>`;
    s += photoSVG(p, b.x + 31, b.y + b.h / 2, 20, imgHref(p), false);
    const tx = b.x + 59;
    s += `<text class="nm" x="${tx}" y="${b.y + 19}">${esc(trunc([p.surname, p.given].filter(Boolean).join(' ') || 'Без імені', 22))}</text>`;
    const l2 = [p.patronymic, p.maiden && p.maiden !== p.surname ? `дів. ${p.maiden}` : ''].filter(Boolean).join(', ');
    s += `<text class="sm" x="${tx}" y="${b.y + 35}">${esc(trunc(l2, 27))}</text>`;
    s += `<text class="sm" x="${tx}" y="${b.y + 51}">${esc(trunc([yrs, age].filter(Boolean).join(' · '), 27))}</text>`;
  } else {
    const cx = b.x + b.w / 2;
    s += `<rect x="${b.x + 10}" y="${b.y}" width="${b.w - 20}" height="6" rx="3" fill="${sexColor(p)}"/>`;
    if (sx) s += `<text class="sx${sx}" x="${b.x + 14}" y="${b.y + 22}" text-anchor="middle">${p.sex === 'm' ? '♂' : '♀'}</text>`;
    s += photoSVG(p, cx, b.y + 52, 38, imgHref(p), true);
    const line = (cls, y, t, n) => `<text class="${cls}" x="${cx}" y="${b.y + y}" text-anchor="middle">${esc(trunc(t, n))}</text>`;
    s += line('nm', 110, p.surname || 'Без імені', 20) + line('nm', 126, p.given, 20) + line('sm', 142, p.patronymic, 24);
    if (p.maiden && p.maiden !== p.surname) s += line('sm', 157, `дів. ${p.maiden}`, 24);
    s += line('sm', 176, yrs, 24) + line('sm', 192, age || p.birth_place || '', 24);
  }
  if (unsure) s += `<text class="q" x="${b.x + b.w - (S.mode === 'h' && sx ? 28 : 14)}" y="${b.y + 17}"><title>Є непідтверджені дати</title>?</text>`;
  s += toggleSVG(p, b, L, 'up') + toggleSVG(p, b, L, 'down');
  return s + '</g>';
}

function treeSVGInner(L, imgHref) {
  let cards = '';
  for (const [pid, b] of L.box) cards += cardSVG(S.P.get(pid), b, L, imgHref);
  return edgesSVG(L) + cards;
}
function bbox(L) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  L.box.forEach(b => { x0 = Math.min(x0, b.x - 26); y0 = Math.min(y0, b.y - 26); x1 = Math.max(x1, b.x + b.w + 26); y1 = Math.max(y1, b.y + b.h + 26); });
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
}

// ---------- views: login & trees ----------
function showLogin() {
  drawer.hidden = true; modal.hidden = true;
  app.innerHTML = `<div class="center"><form class="login" id="lf">
    <h1>Родовід</h1><label for="pw">Пароль</label>
    <input id="pw" type="password" autocomplete="current-password" required autofocus>
    <div class="err" id="lerr"></div><button class="primary" style="width:100%">Увійти</button></form></div>`;
  $('#lf').onsubmit = async e => {
    e.preventDefault();
    try { await api('POST', '/api/login', { password: $('#pw').value }); route(); }
    catch (err) { $('#lerr').textContent = err.message; }
  };
}

async function showTrees() {
  drawer.hidden = true;
  S.trees = await api('GET', '/api/trees');
  app.innerHTML = `<div class="page">
    <div class="topline"><h1>Мої родоводи</h1><button class="primary" id="newTree">+ Нове дерево</button><button class="ghost" id="logout">Вийти</button></div>
    <div class="trees">${S.trees.map(t => `<div class="tree-card" data-open="${t.id}">
      <h3>${esc(t.name)}</h3><div class="muted">${t.count} ${t.count % 10 === 1 && t.count % 100 !== 11 ? 'людина' : [2, 3, 4].includes(t.count % 10) && ![12, 13, 14].includes(t.count % 100) ? 'людини' : 'людей'}</div>
      <div class="acts"><button data-ren="${t.id}">Перейменувати</button><button class="danger" data-del="${t.id}">Видалити</button></div></div>`).join('')
      || '<p class="muted">Ще немає жодного дерева. Створіть нове або імпортуйте файл GEDCOM.</p>'}</div>
    <div class="box"><h2>Імпорт GEDCOM</h2><p class="muted" style="margin-top:0">Файл .ged з FamilySearch, MyHeritage, Ancestry тощо стане новим деревом.</p>
      <div class="row"><input id="gedName" placeholder="Назва дерева (необов'язково)" style="max-width:260px"><input id="gedFile" type="file" accept=".ged,.gedcom,text/plain" style="max-width:280px"><button id="gedGo">Імпортувати</button></div></div>
    <div class="box"><h2>Резервна копія</h2><p class="muted" style="margin-top:0">Архів з усіма деревами, фото й документами.</p>
      <div class="row"><a href="/api/backup"><button>Завантажити копію</button></a>
      <label class="inline" style="margin:0"><span>Відновити з копії:</span><input id="restFile" type="file" accept=".zip" style="max-width:240px"></label></div></div>
  </div>`;
  $('#newTree').onclick = () => askText('Нове дерево', 'Назва', '', async name => {
    const r = await api('POST', '/api/trees', { name }); location.hash = `#/t/${r.id}`;
  });
  $('#logout').onclick = () => guarded(async () => { await api('POST', '/api/logout'); showLogin(); });
  $$('[data-open]').forEach(el => (el.onclick = () => (location.hash = `#/t/${el.dataset.open}`)));
  $$('[data-ren]').forEach(el => (el.onclick = e => {
    e.stopPropagation(); const t = S.trees.find(x => x.id === +el.dataset.ren);
    askText('Перейменувати дерево', 'Назва', t.name, async name => { await api('PATCH', `/api/trees/${t.id}`, { name }); showTrees(); });
  }));
  $$('[data-del]').forEach(el => (el.onclick = e => {
    e.stopPropagation(); const t = S.trees.find(x => x.id === +el.dataset.del);
    const typed = prompt(`Видалити дерево «${t.name}» разом з усіма людьми й файлами? Це не можна скасувати.\nВведіть назву дерева для підтвердження:`);
    if (typed === t.name) guarded(async () => { await api('DELETE', `/api/trees/${t.id}`); toast('Дерево видалено'); showTrees(); });
    else if (typed !== null) toast('Назва не збігається, дерево не видалено');
  }));
  $('#gedGo').onclick = () => guarded(async () => {
    const f = $('#gedFile').files[0]; if (!f) return toast('Оберіть файл .ged');
    const fd = new FormData(); fd.append('file', f); fd.append('name', $('#gedName').value);
    const r = await api('POST', '/api/import/gedcom', fd, true);
    toast(`Імпортовано: ${r.persons} людей, ${r.families} сімей`); location.hash = `#/t/${r.id}`;
  });
  $('#restFile').onchange = e => guarded(async () => {
    const f = e.target.files[0]; if (!f) return;
    if (!confirm('Відновити дані з копії? Усі поточні дерева буде замінено вмістом архіву (стара версія збережеться на сервері).')) return;
    const fd = new FormData(); fd.append('file', f);
    await api('POST', '/api/restore', fd, true); toast('Дані відновлено'); showTrees();
  });
}

// ---------- tree view ----------
async function loadTree(tid) {
  const d = await api('GET', `/api/trees/${tid}/data`);
  S.tree = d.tree; S.persons = d.persons; S.families = d.families; index();
}
async function reload(anchor) {
  await loadTree(S.tree.id);
  if (!S.P.has(S.viewRoot)) S.viewRoot = S.tree.root_id;
  if (!$('#svg')) return showTree(S.tree.id);
  draw(anchor);
  if (S.openPid && S.P.has(S.openPid)) openPerson(S.openPid); else closeDrawer();
}

async function showTree(tid) {
  await loadTree(tid);
  loadViewState();
  app.innerHTML = `<div class="tv">
    <div class="toolbar">
      <button class="ghost" id="back" title="До списку дерев">←</button>
      <div class="title">${esc(S.tree.name)}</div>
      <div class="seg"><button data-mode="h">Горизонтально</button><button data-mode="v">Картки</button><button data-mode="c">Лисички</button><button data-mode="l">Левенята</button></div>
      <button id="colAll" title="Залишити тільки центральну людину">Згорнути все</button>
      <button id="expAll">Розгорнути все</button>
      <div class="search"><input id="q" placeholder="Пошук людини…" autocomplete="off"><div class="res" id="qres" hidden></div></div>
      <button id="exp">Експорт ▾</button>
    </div>
    <div class="canvas" id="cv"><svg id="svg" xmlns="http://www.w3.org/2000/svg"><style>${SVG_CSS}</style><g id="vp"></g></svg>
      <div class="zoom"><button id="zin" title="Збільшити">+</button><button id="zout" title="Зменшити">−</button><button id="zfit" title="Вмістити все" style="font-size:15px">⤢</button></div>
      <div class="empty" id="empty" hidden><div><p class="muted">У дереві ще немає людей.</p><button class="primary" id="first">+ Додати першу людину</button></div></div>
    </div></div>`;
  $('#back').onclick = () => (location.hash = '#/');
  $$('[data-mode]').forEach(b => (b.onclick = () => { S.mode = b.dataset.mode; draw(); fit(); }));
  $('#colAll').onclick = () => { collapseAll(); draw(); fit(); };
  $('#expAll').onclick = () => { expandAll(); draw(); fit(); };
  $('#zin').onclick = () => zoomAt(1.25); $('#zout').onclick = () => zoomAt(0.8); $('#zfit').onclick = fit;
  $('#exp').onclick = e => exportMenu(e.currentTarget);
  $('#first').onclick = () => newPersonModal('Перша людина', {}, async pid => { S.viewRoot = pid; await reload(); fit(); openPerson(pid); });
  setupSearch(); setupPanZoom();
  draw(); fit();
}

function draw(anchor) {
  $$('[data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === S.mode));
  const empty = !S.persons.length;
  $('#empty').hidden = !empty;
  if (empty) { $('#vp').innerHTML = ''; S.layout = null; return; }
  let before = null;
  if (anchor && S.layout?.box.has(anchor)) before = S.layout.box.get(anchor);
  const L = layout(computeVisible());
  S.layout = L;
  $('#vp').innerHTML = treeSVGInner(L, photoOf);
  if (before && L.box.has(anchor)) { // keep the clicked card where it was on screen
    const a = L.box.get(anchor);
    S.view.tx += (before.x - a.x) * S.view.k; S.view.ty += (before.y - a.y) * S.view.k;
    applyView();
  }
  saveViewState();
}
function applyView() { $('#vp').setAttribute('transform', `translate(${S.view.tx},${S.view.ty}) scale(${S.view.k})`); }
function fit() {
  if (!S.layout) return;
  const bb = bbox(S.layout), cv = $('#cv').getBoundingClientRect();
  const k = Math.min(cv.width / bb.w, cv.height / bb.h, 1.3) * 0.94;
  S.view = { k, tx: cv.width / 2 - (bb.x0 + bb.w / 2) * k, ty: cv.height / 2 - (bb.y0 + bb.h / 2) * k };
  applyView();
}
function centerOn(pid) {
  const b = S.layout?.box.get(pid); if (!b) return;
  const cv = $('#cv').getBoundingClientRect(), k = Math.max(S.view.k, 0.8);
  S.view = { k, tx: cv.width / 2 - (b.x + b.w / 2) * k, ty: cv.height / 2 - (b.y + b.h / 2) * k };
  applyView();
}
function zoomAt(f, cx, cy) {
  const cv = $('#cv').getBoundingClientRect();
  cx ??= cv.width / 2; cy ??= cv.height / 2;
  const k = Math.min(4, Math.max(0.08, S.view.k * f)), r = k / S.view.k;
  S.view.tx = cx - (cx - S.view.tx) * r; S.view.ty = cy - (cy - S.view.ty) * r; S.view.k = k;
  applyView();
}

function setupPanZoom() {
  const svg = $('#svg'), pts = new Map();
  let start = null, moved = false, pinch = null, target = null;
  svg.addEventListener('pointerdown', e => {
    svg.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) { start = { x: e.clientX, y: e.clientY, tx: S.view.tx, ty: S.view.ty }; moved = false; target = e.target; }
    if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), k: S.view.k }; moved = true;
    }
  });
  svg.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2 && pinch) {
      const [a, b] = [...pts.values()], r = svg.getBoundingClientRect();
      const f = (Math.hypot(a.x - b.x, a.y - b.y) / pinch.d) * pinch.k / S.view.k;
      zoomAt(f, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
    } else if (pts.size === 1 && start) {
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      if (Math.abs(dx) + Math.abs(dy) > 5) moved = true;
      if (moved) { S.view.tx = start.tx + dx; S.view.ty = start.ty + dy; applyView(); }
    }
  });
  const end = e => {
    pts.delete(e.pointerId);
    if (pts.size < 2) pinch = null;
    if (pts.size === 1) { const [p] = pts.values(); start = { x: p.x, y: p.y, tx: S.view.tx, ty: S.view.ty }; }
    if (pts.size === 0 && !moved && target && e.type === 'pointerup') onTreeClick(target);
    if (pts.size === 0) start = null;
  };
  svg.addEventListener('pointerup', end); svg.addEventListener('pointercancel', end);
  svg.addEventListener('wheel', e => {
    e.preventDefault(); const r = svg.getBoundingClientRect();
    zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
}

function onTreeClick(t) {
  const fam = t.closest?.('[data-fam]');
  if (fam) return editFamily(S.families.find(f => f.id === +fam.dataset.fam));
  const tg = t.closest?.('[data-tg]');
  if (tg) {
    const [which, id] = tg.dataset.tg.split(':'), p = +id;
    const rel = which === 'up' ? parentsOf(p) : childrenOf(p);
    const open = rel.every(x => S.layout.vis.has(x));
    if (which === 'up') open ? collapseUp(p) : S.up.add(p); else open ? collapseDown(p) : S.down.add(p);
    draw(p); return;
  }
  const c = t.closest?.('[data-pid]');
  if (c) openPerson(+c.dataset.pid);
}

function setupSearch() {
  const q = $('#q'), res = $('#qres');
  const norm = s => s.toLowerCase().replace(/[’'ʼ`]/g, '');
  q.oninput = () => {
    const words = norm(q.value).split(/\s+/).filter(Boolean);
    if (!words.length) { res.hidden = true; return; }
    const hits = S.persons.filter(p => {
      const n = norm(`${fullName(p)} ${p.maiden}`); return words.every(w => n.includes(w));
    }).slice(0, 12);
    res.innerHTML = hits.map(p => `<div data-id="${p.id}">${esc(fullName(p))} <span class="muted">${esc(years(p))}</span></div>`).join('') || '<div class="muted">Нікого не знайдено</div>';
    res.hidden = false;
    $$('[data-id]', res).forEach(el => (el.onclick = () => { res.hidden = true; q.value = ''; goTo(+el.dataset.id); }));
  };
  q.onkeydown = e => { if (e.key === 'Enter') $('[data-id]', res)?.click(); if (e.key === 'Escape') { res.hidden = true; q.blur(); } };
  q.onblur = () => setTimeout(() => (res.hidden = true), 200);
}
function goTo(pid) {
  if (!S.layout?.vis.has(pid)) { S.viewRoot = pid; S.up.add(pid); S.down.add(pid); draw(); }
  centerOn(pid); openPerson(pid);
}

// ---------- export ----------
function exportMenu(btn) {
  closeMenus();
  const r = btn.getBoundingClientRect(), m = document.createElement('div');
  m.className = 'menu'; m.style.top = r.bottom + 4 + 'px'; m.style.right = Math.max(8, innerWidth - r.right) + 'px';
  m.innerHTML = `<button data-x="png">🖼 Зображення PNG</button><button data-x="pdf">🖨 Друк / PDF…</button>
    <button data-x="ged">🧬 Файл GEDCOM</button><div class="muted" style="font-size:12px;padding:4px 10px">Експортується видима частина дерева (PNG, PDF) або все дерево (GEDCOM).</div>`;
  document.body.append(m);
  m.onclick = e => {
    const x = e.target.closest('[data-x]')?.dataset.x; if (!x) return; closeMenus();
    if (x === 'png') guarded(exportPNG);
    if (x === 'pdf') printDialog();
    if (x === 'ged') location.href = `/api/trees/${S.tree.id}/gedcom`;
  };
  setTimeout(() => document.addEventListener('click', closeMenus, { once: true }), 0);
}
function closeMenus() { $$('.menu').forEach(m => m.remove()); }

async function dataUrl(url) {
  const b = await (await fetch(url, { credentials: 'same-origin' })).blob();
  return new Promise(res => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(b); });
}
function standaloneSVG(L, imgHref, title) {
  const bb = bbox(L), top = title ? 46 : 0;
  const w = Math.ceil(bb.w), h = Math.ceil(bb.h + top);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${bb.x0} ${bb.y0 - top} ${w} ${h}">` +
    `<style>${SVG_CSS}</style><rect x="${bb.x0}" y="${bb.y0 - top}" width="${w}" height="${h}" fill="#fff"/>` +
    (title ? `<text class="ttl" x="${bb.x0 + 12}" y="${bb.y0 - 14}">${esc(title)}</text>` : '') +
    treeSVGInner(L, imgHref).replace(/<g class="tg"[\s\S]*?<\/g>/g, '')
      .replace(/id="c(\d+)"/g, 'id="xc$1"').replace(/url\(#c/g, 'url(#xc') + '</svg>'; // own clip ids: print copy lives next to the live svg
  return { svg, w, h };
}
async function exportPNG() {
  toast('Готую зображення…');
  const L = S.layout, imgs = new Map();
  for (const pid of L.box.keys()) { const u = photoOf(S.P.get(pid)); if (u) imgs.set(pid, await dataUrl(u)); }
  const { svg, w, h } = standaloneSVG(L, p => imgs.get(p.id), S.tree.name);
  const scale = Math.min(2, 16000 / w, 16000 / h, Math.sqrt(120e6 / (w * h)));
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  await img.decode();
  const c = document.createElement('canvas'); c.width = Math.round(w * scale); c.height = Math.round(h * scale);
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  const blob = await new Promise(r => c.toBlob(r, 'image/png'));
  download(blob, `${S.tree.name}.png`);
}
function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
const PAPER = { A4: [210, 297], A3: [297, 420], A2: [420, 594], A1: [594, 841], A0: [841, 1189] };
function printDialog() {
  const bb = bbox(S.layout), land = bb.w >= bb.h;
  openModal(`<h3>Друк / PDF</h3><p class="muted" style="margin-top:0">Дерево вміститься на один аркуш. У вікні друку оберіть «Зберегти як PDF», щоб отримати файл.</p>
    <label>Формат аркуша</label><select id="pp">${Object.keys(PAPER).map(k => `<option ${k === 'A3' ? 'selected' : ''}>${k}</option>`).join('')}</select>
    <label>Орієнтація</label><select id="po"><option value="l" ${land ? 'selected' : ''}>Альбомна</option><option value="p" ${land ? '' : 'selected'}>Книжкова</option></select>
    <div class="formacts"><button class="primary" id="pgo">Друкувати</button><button id="pcancel">Скасувати</button></div>`);
  $('#pcancel').onclick = closeModal;
  $('#pgo').onclick = async () => {
    let [w, h] = PAPER[$('#pp').value]; if ($('#po').value === 'l') [w, h] = [h, w];
    closeModal();
    const m = 8, { svg } = standaloneSVG(S.layout, photoOf, '');
    $('#pagestyle').textContent = `@page{size:${w}mm ${h}mm;margin:${m}mm}`;
    $('#print').innerHTML = `<h1>${esc(S.tree.name)}</h1><div class="muted">Станом на ${fmtDate(todayISO())}</div>` +
      svg.replace(/width="\d+" height="\d+"/, `width="${w - 2 * m}mm" height="${h - 2 * m - 16}mm" preserveAspectRatio="xMidYMid meet"`);
    await Promise.all($$('#print image').map(im => new Promise(r => { const i = new Image(); i.onload = i.onerror = r; i.src = im.getAttribute('href'); })));
    print();
  };
}

// ---------- modal helpers ----------
function openModal(html) { modal.hidden = false; $('.modal-box', modal).innerHTML = html; $('input,select,textarea', modal)?.focus(); }
function closeModal() { modal.hidden = true; $('.modal-box', modal).innerHTML = ''; }
modal.addEventListener('pointerdown', e => { if (e.target === modal) closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') { if (!modal.hidden) closeModal(); else if (!drawer.hidden) closeDrawer(); } });

function askText(title, label, value, onOk) {
  openModal(`<h3>${esc(title)}</h3><form id="af"><label>${esc(label)}</label><input id="av" value="${esc(value)}" required>
    <div class="formacts"><button class="primary">Зберегти</button><button type="button" id="ac">Скасувати</button></div></form>`);
  $('#ac').onclick = closeModal;
  $('#af').onsubmit = e => { e.preventDefault(); const v = $('#av').value.trim(); if (v) guarded(async () => { await onOk(v); closeModal(); }); };
}

function dateInput(id, value, q, label) {
  return `<label for="${id}">${label}</label><input id="${id}" value="${esc(fmtDate(value))}" placeholder="дд.мм.рррр, дд.мм, мм.рррр або рррр" inputmode="numeric">
    <label class="inline"><input type="checkbox" id="${id}_q" ${q === 'about' ? 'checked' : ''}> приблизно</label>`;
}
function readDate(id) {
  const raw = $('#' + id).value, d = parseDate(raw);
  if (d === null) throw new Error(`Не розумію дату «${raw}». Приклади: 05.06.1930, 05.06 (без року), 06.1930, 1930, 1882 або 1886, 1882-1886`);
  return [d, $('#' + id + '_q').checked ? 'about' : 'exact'];
}
function srcOptions(files, sel) {
  return `<option value="">— без джерела —</option>` + files.map(f => `<option value="${f.id}" ${+sel === f.id ? 'selected' : ''}>📎 ${esc(trunc(f.caption || f.orig_name || 'файл', 40))}</option>`).join('');
}
function factRow(key, fact, files) {
  return `<div class="factrow"><select id="fc_${key}" aria-label="Достовірність">
      <option value="">достовірність не вказано</option>${Object.entries(CONF).map(([k, v]) => `<option value="${k}" ${fact?.c === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
    <select id="fs_${key}" aria-label="Документ-джерело">${srcOptions(files, fact?.src)}</select>
    <input id="fn_${key}" value="${esc(fact?.note || '')}" placeholder="Джерело текстом: книга, архів, сторінка, посилання…" aria-label="Джерело текстом"></div>`;
}
function readFact(key) {
  const c = $('#fc_' + key).value, src = $('#fs_' + key).value, note = $('#fn_' + key).value.trim();
  return c || src || note ? { c, src: src ? +src : null, note } : null;
}

// ---------- person drawer ----------
function closeDrawer() { drawer.hidden = true; S.openPid = null; }
function ava(p, cls = '') {
  const u = photoOf(p);
  return `<div class="ava ${cls}" style="background:${u ? '#e8e2d6' : sexColor(p)}">${u ? `<img src="${u}" alt="">` : esc(initials(p))}</div>`;
}
function relRow(pid, extra = '') {
  const p = S.P.get(pid);
  return `<div class="rel">${ava(p, 'mini')}<span class="who" data-go="${pid}">${esc(fullName(p))} <span class="muted">${esc(years(p))}</span></span>${extra}</div>`;
}

function openPerson(pid) {
  S.openPid = pid;
  const p = S.P.get(pid); if (!p) return closeDrawer();
  const sib = siblings(pid), pfs = S.parentFams.get(pid) || [], sfs = S.spouseFams.get(pid) || [];
  const parents = pfs.flatMap(x => [x.f.p1, x.f.p2].filter(Boolean).map(par => ({ par, x })));
  const hasFather = parents.some(r => S.P.get(r.par).sex === 'm'), hasMother = parents.some(r => S.P.get(r.par).sex === 'f');
  const age = ageText(p), dead = isDead(p);
  const fact = (k, label, val, fkey) => (val ? `<div class="fact"><span class="k">${label}</span><span>${val}${badge(p.facts?.[fkey])}</span></div>` : '');
  drawer.hidden = false;
  drawer.innerHTML = `<div class="dhead"><button class="ghost" data-a="close" aria-label="Закрити">✕</button><h2>${esc(p.given || fullName(p))}</h2><button data-a="edit">Редагувати</button></div>
  <div class="dbody">
    <div class="hero">${ava(p)}<div><h3>${esc(fullName(p))}</h3>
      <div class="sub">${esc(lifeLine(p))}${age ? ' · ' + esc(age) : ''}</div>
      <div class="sub">${dead ? (p.sex === 'f' ? 'Померла' : p.sex === 'm' ? 'Помер' : 'Помер(ла)') : (p.sex === 'f' ? 'Жива' : p.sex === 'm' ? 'Живий' : 'Живий(а)')}${p.id === S.tree.root_id ? ' · головна людина дерева' : ''}</div></div></div>
    <div class="addrow">${p.id !== S.viewRoot ? '<button data-a="center">Будувати дерево від цієї людини</button>' : ''}${p.id !== S.tree.root_id ? '<button data-a="root">Зробити головною</button>' : ''}</div>
    <div class="sec"><h4>Факти</h4>
      ${fact('', 'Дівоче прізвище', esc(p.maiden), 'maiden')}
      ${fact('', 'Народження', esc([fmtDate(p.birth_date, p.birth_q), p.birth_place].filter(Boolean).join(', ')), 'birth')}
      ${dead ? fact('', 'Смерть', esc([fmtDate(p.death_date, p.death_q), p.death_place].filter(Boolean).join(', ')) || 'дата невідома', 'death') : ''}
      ${fact('', 'Поховання', esc(p.burial_place), 'burial')}
      ${!p.birth_date && !p.birth_place && !p.maiden && !dead && !p.burial_place ? '<div class="muted">Поки нічого не вказано.</div>' : ''}
    </div>
    <div class="sec"><h4>Батьки</h4>
      ${parents.map(({ par, x }) => relRow(par, `${badge({ c: x.conf, src: x.src, note: x.note })}<button data-link="${x.f.id}" title="Достовірність зв'язку">✎</button><button class="danger" data-unlink="${x.f.id}" title="Прибрати зв'язок">✕</button>`)).join('') || '<div class="muted">Невідомі</div>'}
      ${pfs.filter(x => x.f.p1 && x.f.p2).map(x => `<div class="meta">${x.f.marriage_date || x.f.marriage_place ? `⚭ ${esc([fmtDate(x.f.marriage_date, x.f.marriage_q), x.f.marriage_place].filter(Boolean).join(', '))}` : 'Шлюб батьків: дату не вказано'}${badge(x.f.facts?.marriage)}</div>`).join('')}
      <div class="addrow">${pfs.filter(x => x.f.p1 && x.f.p2).map(x => `<button data-fam="${x.f.id}">⚭ Шлюб батьків</button>`).join('')}${!hasFather && parents.length < 2 ? '<button data-add="father">+ Батько</button>' : ''}${!hasMother && parents.length < 2 ? '<button data-add="mother">+ Мати</button>' : ''}</div>
    </div>
    ${sib.full.length ? `<div class="sec"><h4>Брати й сестри</h4>${sib.full.map(x => relRow(x)).join('')}</div>` : ''}
    ${sib.half.length ? `<div class="sec"><h4>Зведені брати й сестри</h4>${sib.half.map(x => relRow(x)).join('')}</div>` : ''}
    <div class="sec"><h4>Шлюби й діти</h4>
      ${sfs.map(f => {
        const sp = partnerOf(f, pid);
        const meta = [f.marriage_date || f.marriage_place ? `⚭ ${[fmtDate(f.marriage_date, f.marriage_q), f.marriage_place].filter(Boolean).join(', ')}` : '',
          f.divorce_date ? `розлучення ${fmtDate(f.divorce_date, f.divorce_q)}` : ''].filter(Boolean).join(' · ');
        return `<div class="fam">${sp ? relRow(sp, `<button data-fam="${f.id}" title="Дата й місце шлюбу, розлучення">⚭ Шлюб</button><button class="danger" data-unmarry="${f.id}" title="Прибрати шлюб">✕</button>`) : `<div class="muted">Другий з батьків невідомий <button data-addsp="${f.id}">+ Додати</button></div>`}
          ${meta || f.facts?.marriage ? `<div class="meta">${esc(meta)}${badge(f.facts?.marriage)}</div>` : ''}
          <div class="kids">${f.children.map(c => relRow(c.person_id, badge({ c: c.conf, src: c.src, note: c.src_note }))).join('') || '<div class="muted" style="font-size:14px">Дітей не вказано</div>'}
          <div class="addrow"><button data-addkid="${f.id}">+ Дитина</button></div></div></div>`;
      }).join('')}
      <div class="addrow"><button data-add="spouse">+ Чоловік / дружина</button><button data-add="child">+ Дитина</button></div>
    </div>
    <div class="sec"><h4>Події<span class="sp"></span><button data-a="addev">+ Подія</button></h4>
      ${p.events.map(e => `<div class="ev"><b>${esc(e.type)}</b>${badge({ c: e.conf, src: e.src, note: e.src_note })} <button class="ghost" data-ev="${e.id}" aria-label="Редагувати">✎</button>
        <div class="d">${esc([fmtDate(e.date, e.date_q), e.place].filter(Boolean).join(', '))}</div>${e.descr ? `<div class="bio">${esc(e.descr)}</div>` : ''}</div>`).join('') || '<div class="muted">Подій не додано</div>'}
    </div>
    ${p.bio ? `<div class="sec"><h4>Біографія й нотатки</h4><div class="bio">${esc(p.bio)}</div></div>` : ''}
    <div class="sec"><h4>Документи й фото<span class="sp"></span><button data-a="upload">+ Додати</button></h4>
      <div class="files">${fileGroups(filesFor(p)).map(([gid, g]) => { const f = g[0], mine = f.person_id === p.id; return `<div class="file">${g.some(x => x.id === p.photo_id) ? '<span class="star">★ головне</span>' : ''}
        <div class="thc">${g.map(x => `<div class="th" data-view="${x.id}?v=${x.created}" title="${g.length > 1 ? 'Сторінка ' + (g.indexOf(x) + 1) : ''}">${x.has_thumb ? `<img src="/files/${x.id}?thumb=1&v=${x.created}" alt="">` : `<span>${(x.mime || '').includes('pdf') ? '📄' : '📎'}</span>`}</div>`).join('')}</div>
        <div class="cap">${esc(f.caption || f.orig_name)}<div class="muted">${f.kind === 'photo' ? 'фото' : 'документ'}${g.length > 1 ? ` · ${g.length} стор.` : ''}</div>${f.source ? `<div class="muted">Звідки: ${esc(f.source)}</div>` : ''}${f.descr ? `<div class="fdescr">${esc(f.descr)}</div>` : ''}${mine ? '' : `<div class="muted">запис про шлюб, з картки: <span class="who" data-go="${f.person_id}">${esc(fullName(S.P.get(f.person_id)))}</span></div>`}</div>
        <div class="fx"><button data-fedit="${gid}" title="Підпис, джерело, опис">✎</button>${mine ? `<button data-fadd="${gid}" title="Додати сторінку до цього документа">＋ стор.</button>` : ''}${mine && f.has_thumb && !g.some(x => x.id === p.photo_id) ? `<button data-fmain="${f.id}" title="Зробити головним фото">★</button>` : ''}${g.map((x, i) => `<a href="/files/${x.id}?dl=1&v=${x.created}"><button title="Завантажити${g.length > 1 ? ' стор. ' + (i + 1) : ''}">⬇${g.length > 1 ? i + 1 : ''}</button></a>`).join('')}${mine ? `<button class="danger" data-fdel="${gid}" title="Видалити">🗑</button>` : ''}</div></div>`; }).join('')}</div>
      ${filesFor(p).length ? '' : '<div class="muted">Файлів немає</div>'}
    </div>
    <div class="sec"><button class="danger" data-a="delete">Видалити людину</button></div>
  </div>`;
  bindPerson(p);
}

function bindPerson(p) {
  const pid = p.id, on = (sel, fn) => $$(sel, drawer).forEach(el => (el.onclick = () => guarded(() => fn(el))));
  on('[data-a="close"]', closeDrawer);
  on('[data-a="edit"]', () => editPerson(p));
  on('[data-a="center"]', () => { S.viewRoot = pid; S.up.add(pid); S.down.add(pid); draw(); centerOn(pid); openPerson(pid); });
  on('[data-a="root"]', async () => { await api('PATCH', `/api/trees/${S.tree.id}`, { root_id: pid }); S.tree.root_id = pid; draw(); openPerson(pid); toast('Тепер це головна людина дерева'); });
  on('[data-a="delete"]', async () => {
    if (!confirm(`Видалити ${fullName(p)} з дерева разом з фото й документами?`)) return;
    await api('DELETE', `/api/persons/${pid}`); closeDrawer(); await reload(); toast('Людину видалено');
  });
  on('[data-go]', el => { const id = +el.dataset.go; if (S.layout?.box.has(id)) centerOn(id); openPerson(id); });
  on('[data-add]', el => addRelative(p, el.dataset.add));
  on('[data-addkid]', el => addRelative(p, 'child', +el.dataset.addkid));
  on('[data-addsp]', el => addRelative(p, 'spouse', +el.dataset.addsp));
  on('[data-unlink]', async el => {
    if (!confirm('Прибрати зв\'язок з цими батьками? Самі люди залишаться в дереві.')) return;
    await api('DELETE', `/api/families/${el.dataset.unlink}/children/${pid}`); await reload(pid);
  });
  on('[data-link]', el => editChildLink(+el.dataset.link, pid));
  on('[data-fam]', el => editFamily(S.families.find(f => f.id === +el.dataset.fam)));
  on('[data-unmarry]', async el => {
    const f = S.families.find(x => x.id === +el.dataset.unmarry), sp = S.P.get(partnerOf(f, pid));
    if (!confirm(`Прибрати шлюб з ${fullName(sp)}?${f.children.length ? ' Діти залишаться прив\'язаними до ' + fullName(p) + '.' : ''}`)) return;
    if (f.children.length) await api('PATCH', `/api/families/${f.id}`, f.p1 === pid ? { p2: null } : { p1: pid, p2: null });
    else await api('DELETE', `/api/families/${f.id}`);
    await reload(pid);
  });
  on('[data-a="addev"]', () => editEvent(p, null));
  on('[data-ev]', el => editEvent(p, p.events.find(e => e.id === +el.dataset.ev)));
  on('[data-a="upload"]', () => uploadModal(p));
  on('[data-view]', el => window.open(`/files/${el.dataset.view}`, '_blank'));
  on('[data-fmain]', async el => { await api('PATCH', `/api/persons/${pid}`, { photo_id: +el.dataset.fmain }); await reload(pid); });
  const group = gid => fileGroups(filesFor(p)).find(([k]) => k === gid)[1];
  on('[data-fadd]', el => uploadModal(p, group(el.dataset.fadd)));
  on('[data-fedit]', el => {
    const g = group(el.dataset.fedit), f = g[0];
    openModal(`<h3>Файл</h3><label>Підпис</label><input id="fcap" value="${esc(f.caption)}">
      <label for="fsrc">Звідки</label><input id="fsrc" value="${esc(f.source || '')}" placeholder="Напр.: ЦДІАК ф.127 оп.1078 спр.2432, Archium; або посилання">
      <label for="fdescr">Про що документ</label><textarea id="fdescr" rows="4" placeholder="Що в ньому сказано, кого стосується">${esc(f.descr || '')}</textarea>
      <label>Тип</label><select id="fkind"><option value="photo" ${f.kind === 'photo' ? 'selected' : ''}>Фото</option><option value="doc" ${f.kind === 'doc' ? 'selected' : ''}>Документ</option></select>
      <div class="formacts"><button class="primary" id="fok">Зберегти</button><button id="fno">Скасувати</button></div>`);
    $('#fno').onclick = closeModal;
    $('#fok').onclick = () => guarded(async () => { const body = { caption: $('#fcap').value, kind: $('#fkind').value, source: $('#fsrc').value, descr: $('#fdescr').value };
      for (const x of g) await api('PATCH', `/api/files/${x.id}`, body);
      closeModal(); await reload(pid); });
  });
  on('[data-fdel]', async el => {
    const g = group(el.dataset.fdel);
    if (!confirm(g.length > 1 ? `Видалити документ (${g.length} сторінок) назавжди?` : 'Видалити файл назавжди?')) return;
    for (const x of g) await api('DELETE', `/api/files/${x.id}`);
    await reload(pid);
  });
}

function editPerson(p) {
  const f = p.facts || {}, files = p.files;
  drawer.innerHTML = `<div class="dhead"><button class="ghost" id="ecancel" aria-label="Назад">←</button><h2>Редагування</h2></div>
  <form class="dbody" id="pf">
    <div class="grid2"><div><label for="e_surname">Прізвище</label><input id="e_surname" value="${esc(p.surname)}"></div>
      <div><label for="e_given">Ім'я</label><input id="e_given" value="${esc(p.given)}"></div>
      <div><label for="e_patronymic">По батькові</label><input id="e_patronymic" value="${esc(p.patronymic)}"></div>
      <div><label for="e_sex">Стать</label><select id="e_sex"><option value="">невідомо</option><option value="m" ${p.sex === 'm' ? 'selected' : ''}>чоловіча</option><option value="f" ${p.sex === 'f' ? 'selected' : ''}>жіноча</option></select></div></div>
    <div id="maidenBox" ${p.sex === 'm' ? 'hidden' : ''}><label for="e_maiden">Дівоче прізвище</label><input id="e_maiden" value="${esc(p.maiden)}">${factRow('maiden', f.maiden, files)}</div>
    <fieldset class="fieldset"><legend>Народження</legend>${dateInput('e_birth', p.birth_date, p.birth_q, 'Дата')}
      <label for="e_birth_place">Місце</label><input id="e_birth_place" value="${esc(p.birth_place)}">${factRow('birth', f.birth, files)}</fieldset>
    <fieldset class="fieldset"><legend>Смерть</legend>
      <label class="inline"><input type="checkbox" id="e_deceased" ${isDead(p) ? 'checked' : ''} ${p.death_date ? 'disabled' : ''}> помер(ла)</label>
      <div class="muted" style="font-size:12.5px">Позначка ставиться сама, щойно вказано дату смерті.</div>
      ${dateInput('e_death', p.death_date, p.death_q, 'Дата')}
      <label for="e_death_place">Місце смерті</label><input id="e_death_place" value="${esc(p.death_place)}">${factRow('death', f.death, files)}
      <label for="e_burial_place">Місце поховання</label><input id="e_burial_place" value="${esc(p.burial_place)}">${factRow('burial', f.burial, files)}</fieldset>
    <label for="e_bio">Біографія й нотатки</label><textarea id="e_bio" rows="6">${esc(p.bio)}</textarea>
    ${files.length ? '' : '<div class="muted" style="font-size:13px;margin-top:8px">Щоб вказати документ-джерело, спершу додайте його в розділі «Документи й фото».</div>'}
    <div class="formacts"><button class="primary">Зберегти</button><button type="button" id="ecancel2">Скасувати</button></div>
  </form>`;
  const back = () => openPerson(p.id);
  $('#ecancel').onclick = back; $('#ecancel2').onclick = back;
  $('#e_sex').onchange = () => ($('#maidenBox').hidden = $('#e_sex').value === 'm');
  $('#e_death').oninput = () => { const has = !!$('#e_death').value.trim(); $('#e_deceased').disabled = has; if (has) $('#e_deceased').checked = true; };
  $('#pf').onsubmit = e => {
    e.preventDefault();
    guarded(async () => {
      const [birth_date, birth_q] = readDate('e_birth'), [death_date, death_q] = readDate('e_death');
      const facts = { ...f };
      for (const k of ['maiden', 'birth', 'death', 'burial']) { const v = readFact(k); if (v) facts[k] = v; else delete facts[k]; }
      const body = { birth_date, birth_q, death_date, death_q, deceased: death_date ? 1 : $('#e_deceased').checked, facts };
      for (const k of ['surname', 'given', 'patronymic', 'maiden', 'sex', 'birth_place', 'death_place', 'burial_place', 'bio']) body[k] = $('#e_' + k).value.trim();
      if (body.sex === 'm') { body.maiden = ''; delete facts.maiden; } // men have no maiden name
      await api('PATCH', `/api/persons/${p.id}`, body);
      await reload(p.id); openPerson(p.id); toast('Збережено');
    });
  };
}

// --- adding relatives ---
function newPersonFields(pre) {
  return `<div class="grid2"><div><label for="n_surname">Прізвище</label><input id="n_surname" value="${esc(pre.surname || '')}"></div>
    <div><label for="n_given">Ім'я</label><input id="n_given" value="${esc(pre.given || '')}"></div>
    <div><label for="n_patronymic">По батькові</label><input id="n_patronymic" value="${esc(pre.patronymic || '')}"></div>
    <div><label for="n_sex">Стать</label><select id="n_sex"><option value="">невідомо</option><option value="m" ${pre.sex === 'm' ? 'selected' : ''}>чоловіча</option><option value="f" ${pre.sex === 'f' ? 'selected' : ''}>жіноча</option></select></div></div>
    ${dateInput('n_birth', '', '', 'Дата народження')}
    <label for="n_place">Місце народження</label><input id="n_place">
    <label for="n_death">Дата смерті (якщо помер)</label><input id="n_death" placeholder="дд.мм.рррр, дд.мм, мм.рррр або рррр"><input type="checkbox" id="n_death_q" hidden>
    <label for="fc_new">Звідки відомо (для дат і місця)</label>
    <div class="factrow"><select id="fc_new" aria-label="Достовірність"><option value="">достовірність не вказано</option>${Object.entries(CONF).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
      <input id="fn_new" placeholder="Джерело: книга, архів, посилання…" aria-label="Джерело текстом"></div>
    <div class="muted" style="font-size:12.5px;margin-top:4px">Документ-файл можна прикріпити потім у картці людини.</div>`;
}
async function createFromFields() {
  const [birth_date, birth_q] = readDate('n_birth'), [death_date] = readDate('n_death');
  const body = { birth_date, birth_q, death_date, birth_place: $('#n_place').value.trim() };
  for (const k of ['surname', 'given', 'patronymic', 'sex']) body[k] = $('#n_' + k).value.trim();
  if (!body.surname && !body.given) throw new Error('Вкажіть хоча б прізвище або ім\'я');
  const c = $('#fc_new').value, note = $('#fn_new').value.trim();
  if (c || note) {
    body.facts = {};
    if (birth_date || body.birth_place || !death_date) body.facts.birth = { c, note };
    if (death_date) body.facts.death = { c, note };
  }
  return (await api('POST', `/api/trees/${S.tree.id}/persons`, body)).id;
}
function newPersonModal(title, pre, onDone) {
  openModal(`<h3>${esc(title)}</h3><form id="npf">${newPersonFields(pre)}
    <div class="formacts"><button class="primary">Додати</button><button type="button" id="npc">Скасувати</button></div></form>`);
  $('#npc').onclick = closeModal;
  $('#npf').onsubmit = e => { e.preventDefault(); guarded(async () => { const id = await createFromFields(); closeModal(); await onDone(id); }); };
}

const familyLabel = (f, p) => { const sp = partnerOf(f, p); return sp ? `з ${fullName(S.P.get(sp))}` : 'другий з батьків невідомий'; };

function addRelative(p, kind, famId) {
  const titles = { father: 'Додати батька', mother: 'Додати матір', spouse: 'Додати чоловіка / дружину', child: 'Додати дитину' };
  const sfs = S.spouseFams.get(p.id) || [];
  const fatherOfChild = kind === 'child' && famId ? [p.id, partnerOf(sfs.find(f => f.id === famId), p.id)].map(x => S.P.get(x)).find(x => x?.sex === 'm') : (p.sex === 'm' ? p : null);
  const pre = {
    father: { sex: 'm', surname: p.sex === 'f' && p.maiden ? p.maiden : p.surname },
    mother: { sex: 'f' },
    spouse: { sex: p.sex === 'm' ? 'f' : p.sex === 'f' ? 'm' : '', surname: p.sex === 'm' ? p.surname : '' },
    child: { surname: fatherOfChild?.surname || '' },
  }[kind];
  const famSel = kind === 'child' && sfs.length && !famId
    ? `<label for="kfam">Другий з батьків</label><select id="kfam"><option value="">не вказувати</option>${sfs.filter(f => partnerOf(f, p.id)).map(f => `<option value="${f.id}">${esc(familyLabel(f, p.id))}</option>`).join('')}</select>` : '';
  const others = S.persons.filter(x => x.id !== p.id).sort((a, b) => fullName(a).localeCompare(fullName(b), 'uk'));
  openModal(`<h3>${titles[kind]}</h3><div class="muted">для ${esc(fullName(p))}</div>${famSel}
    <div class="tabs"><button type="button" class="on" data-tab="new">Нова людина</button><button type="button" data-tab="old">Вибрати з дерева</button></div>
    <form id="arf"><div id="t_new">${newPersonFields(pre)}</div>
      <div id="t_old" hidden><label for="oldq">Пошук</label><input id="oldq" placeholder="Почніть вводити ім'я">
        <select id="oldp" size="8" style="margin-top:6px">${others.map(x => `<option value="${x.id}">${esc(fullName(x))} ${esc(years(x))}</option>`).join('')}</select></div>
      ${kind === 'spouse' ? `<fieldset class="fieldset"><legend>Шлюб</legend>${dateInput('am_date', '', '', 'Дата шлюбу')}
        <label for="am_place">Місце шлюбу</label><input id="am_place" placeholder="Напр.: Різдво-Богородична церква, м. Чорнобиль"></fieldset>` : ''}
      <div class="formacts"><button class="primary">Додати</button><button type="button" id="arc">Скасувати</button></div></form>`);
  let tab = 'new';
  $$('[data-tab]', modal).forEach(b => (b.onclick = () => {
    tab = b.dataset.tab; $$('[data-tab]', modal).forEach(x => x.classList.toggle('on', x === b));
    $('#t_new').hidden = tab !== 'new'; $('#t_old').hidden = tab !== 'old';
  }));
  $('#oldq').oninput = () => { const w = $('#oldq').value.toLowerCase(); $$('#oldp option').forEach(o => (o.hidden = !o.textContent.toLowerCase().includes(w))); };
  $('#arc').onclick = closeModal;
  $('#arf').onsubmit = e => {
    e.preventDefault();
    guarded(async () => {
      let other;
      if (tab === 'old') { other = +$('#oldp').value; if (!other) throw new Error('Оберіть людину зі списку'); }
      const targetFam = famId ?? ($('#kfam') ? ($('#kfam').value ? +$('#kfam').value : 0) : undefined);
      const marr = kind === 'spouse' ? readDate('am_date') : null; // validate before creating anyone
      if (tab === 'new') other = await createFromFields();
      if (kind === 'father' || kind === 'mother') await linkParent(p.id, other);
      if (kind === 'spouse') {
        const fid = await linkSpouse(p.id, other, famId), place = $('#am_place').value.trim();
        if (marr[0] || place) await api('PATCH', `/api/families/${fid}`, { marriage_date: marr[0], marriage_q: marr[1], marriage_place: place });
      }
      if (kind === 'child') await linkChild(p.id, other, targetFam);
      closeModal(); S.up.add(p.id); S.down.add(p.id); S.up.add(other); await reload(p.id);
    });
  };
}

async function linkParent(child, parent) {
  const pfs = S.parentFams.get(child) || [];
  if (pfs.some(x => x.f.p1 === parent || x.f.p2 === parent)) throw new Error('Цей зв\'язок уже є');
  const open = pfs.find(x => !x.f.p1 || !x.f.p2);
  if (!open) {
    if (pfs.length) throw new Error('У цієї людини вже вказано двоє батьків');
    return api('POST', `/api/trees/${S.tree.id}/families`, { p1: parent, children: [child] });
  }
  const known = open.f.p1 || open.f.p2;
  const existing = (S.spouseFams.get(known) || []).find(f => partnerOf(f, known) === parent);
  if (existing) { // the two parents are already a couple: move the child into their family
    await api('PUT', `/api/families/${existing.id}/children/${child}`, { conf: open.conf, src: open.src, src_note: open.note });
    return api('DELETE', `/api/families/${open.f.id}/children/${child}`);
  }
  return api('PATCH', `/api/families/${open.f.id}`, open.f.p1 ? { p2: parent } : { p1: parent });
}
async function linkSpouse(p, s, famId) {
  if (spousesOf(p).includes(s)) throw new Error('Цей шлюб уже є');
  const single = famId ? S.families.find(f => f.id === famId) : (S.spouseFams.get(p) || []).find(f => !partnerOf(f, p) && f.children.length);
  if (single) { await api('PATCH', `/api/families/${single.id}`, single.p1 === p ? { p2: s } : { p1: p, p2: s }); return single.id; }
  return (await api('POST', `/api/trees/${S.tree.id}/families`, { p1: p, p2: s })).id;
}
async function linkChild(p, c, famId) {
  if (childrenOf(p).includes(c)) throw new Error('Ця дитина вже додана');
  if ((S.parentFams.get(c) || []).length && famId !== undefined) {
    const pf = S.parentFams.get(c)[0].f;
    if (pf.p1 && pf.p2) throw new Error('У дитини вже вказано двоє батьків');
    return linkParent(c, p);
  }
  if (famId) return api('PUT', `/api/families/${famId}/children/${c}`, {});
  const sfs = S.spouseFams.get(p) || [];
  if (famId === undefined && sfs.length === 1) return api('PUT', `/api/families/${sfs[0].id}/children/${c}`, {});
  const single = sfs.find(f => !partnerOf(f, p));
  if (single) return api('PUT', `/api/families/${single.id}/children/${c}`, {});
  return api('POST', `/api/trees/${S.tree.id}/families`, { p1: p, children: [c] });
}

function editChildLink(famId, pid) {
  const f = S.families.find(x => x.id === famId), link = f.children.find(c => c.person_id === pid);
  const files = [pid, f.p1, f.p2].filter(Boolean).flatMap(x => S.P.get(x).files);
  openModal(`<h3>Зв'язок «дитина — батьки»</h3><div class="muted">${esc(fullName(S.P.get(pid)))} — ${esc([f.p1, f.p2].filter(Boolean).map(x => fullName(S.P.get(x))).join(' і '))}</div>
    ${factRow('link', { c: link.conf, src: link.src, note: link.src_note }, files)}
    <div class="formacts"><button class="primary" id="lok">Зберегти</button><button id="lno">Скасувати</button></div>`);
  $('#lno').onclick = closeModal;
  $('#lok').onclick = () => guarded(async () => {
    const v = readFact('link') || { c: '', src: null, note: '' };
    await api('PUT', `/api/families/${famId}/children/${pid}`, { conf: v.c, src: v.src, src_note: v.note }); closeModal(); await reload(pid);
  });
}

function editFamily(f) {
  const files = [f.p1, f.p2].filter(Boolean).flatMap(x => S.P.get(x).files);
  openModal(`<h3>Шлюб</h3><div class="muted">${esc([f.p1, f.p2].filter(Boolean).map(x => fullName(S.P.get(x))).join(' і '))}</div><form id="ff">
    ${dateInput('m_date', f.marriage_date, f.marriage_q, 'Дата шлюбу')}
    <label for="m_place">Місце шлюбу</label><input id="m_place" value="${esc(f.marriage_place)}">
    ${factRow('marriage', f.facts?.marriage, files)}
    ${dateInput('m_div', f.divorce_date, f.divorce_q, 'Дата розлучення (якщо було)')}
    <div class="formacts"><button class="primary">Зберегти</button><button type="button" id="fno">Скасувати</button></div></form>`);
  $('#fno').onclick = closeModal;
  $('#ff').onsubmit = e => {
    e.preventDefault();
    guarded(async () => {
      const [marriage_date, marriage_q] = readDate('m_date'), [divorce_date, divorce_q] = readDate('m_div');
      const facts = { ...f.facts }, v = readFact('marriage'); if (v) facts.marriage = v; else delete facts.marriage;
      await api('PATCH', `/api/families/${f.id}`, { marriage_date, marriage_q, divorce_date, divorce_q, marriage_place: $('#m_place').value.trim(), facts });
      closeModal(); await reload(S.openPid);
    });
  };
}

const EVENT_TYPES = ['Хрещення', 'Шлюб', 'Військова служба', 'Нагорода', 'Поранення', 'Переселення', 'Проживання', 'Навчання', 'Робота', 'Евакуація', 'Репресія', 'Реабілітація', 'Перепис'];
function editEvent(p, ev) {
  const e0 = ev || { type: '', date: '', date_q: 'exact', place: '', descr: '', conf: '', src: null };
  openModal(`<h3>${ev ? 'Подія' : 'Нова подія'}</h3><form id="evf">
    <label for="ev_type">Що сталося</label><input id="ev_type" list="evtypes" value="${esc(e0.type)}" required>
    <datalist id="evtypes">${EVENT_TYPES.map(t => `<option value="${t}">`).join('')}</datalist>
    ${dateInput('ev_date', e0.date, e0.date_q, 'Дата')}
    <label for="ev_place">Місце</label><input id="ev_place" value="${esc(e0.place)}">
    <label for="ev_descr">Опис</label><textarea id="ev_descr" rows="3">${esc(e0.descr)}</textarea>
    ${factRow('ev', { c: e0.conf, src: e0.src, note: e0.src_note }, p.files)}
    <div class="formacts"><button class="primary">Зберегти</button>${ev ? '<button type="button" class="danger" id="evdel">Видалити</button>' : ''}<button type="button" id="evno">Скасувати</button></div></form>`);
  $('#evno').onclick = closeModal;
  if (ev) $('#evdel').onclick = () => guarded(async () => { if (!confirm('Видалити подію?')) return; await api('DELETE', `/api/events/${ev.id}`); closeModal(); await reload(p.id); });
  $('#evf').onsubmit = e => {
    e.preventDefault();
    guarded(async () => {
      const [date, date_q] = readDate('ev_date'), v = readFact('ev') || { c: '', src: null, note: '' };
      const body = { type: $('#ev_type').value.trim(), date, date_q, place: $('#ev_place').value.trim(), descr: $('#ev_descr').value.trim(), conf: v.c, src: v.src, src_note: v.note };
      if (ev) await api('PATCH', `/api/events/${ev.id}`, body); else await api('POST', `/api/persons/${p.id}/events`, body);
      closeModal(); await reload(p.id);
    });
  };
}

// a marriage record attached to one spouse also shows on the other spouse's card
function filesFor(p) {
  const seen = new Set(p.files.map(f => f.id)), out = [...p.files];
  for (const fam of S.families) {
    if (fam.p1 !== p.id && fam.p2 !== p.id) continue;
    const f = fam.facts?.marriage?.src && fileById(+fam.facts.marriage.src);
    if (!f) continue;
    for (const x of S.P.get(f.person_id).files)
      if ((x.id === f.id || (f.grp && x.grp === f.grp)) && !seen.has(x.id)) { seen.add(x.id); out.push(x); }
  }
  return out;
}

// pages of one document share f.grp; a file without grp is its own group
function fileGroups(files) {
  const m = new Map();
  for (const f of files) { const k = f.grp || 'f' + f.id; m.has(k) ? m.get(k).push(f) : m.set(k, [f]); }
  return [...m];
}

// addTo: existing document (its files) to which new pages are appended
function uploadModal(p, addTo) {
  const base = addTo?.[0];
  openModal(`<h3>${base ? `Додати сторінки: ${esc(base.caption || base.orig_name)}` : 'Додати документи й фото'}</h3><form id="uf">
    <label for="uff">Файли (можна кілька)</label><input id="uff" type="file" multiple accept="image/*,application/pdf,.doc,.docx,.txt" required>
    ${base ? '' : `    <label>Тип</label><label class="inline"><input type="radio" name="uk" value="photo" checked> фото людини</label><label class="inline"><input type="radio" name="uk" value="doc"> документ</label>
    <label class="inline" id="ugrpl" hidden><input type="checkbox" id="ugrp"> один документ: усі файли — сторінки під одним підписом</label>
    <div id="uper"></div>
    <label class="inline"><input type="checkbox" id="umain" ${p.photo_id ? '' : 'checked'}> зробити головним фото (перше зображення)</label>`}
    <div class="err" id="uerr"></div>
    <div class="formacts"><button class="primary" id="ugo">Завантажити</button><button type="button" id="uno">Скасувати</button></div></form>`);
  $('#uno').onclick = closeModal;
  // each chosen file gets its own caption, source and description, so they can't get mixed up;
  // with "один документ" ticked there is one set of fields for all pages
  const fields = () => {
    if (base) return;
    const files = [...$('#uff').files], grp = files.length > 1 && $('#ugrp').checked;
    $('#ugrpl').hidden = files.length < 2;
    $('#uper').innerHTML = (grp ? [null] : files).map((f, i) => `<fieldset class="ufile">${f && files.length > 1 ? `<legend>${esc(f.name)}</legend>` : ''}
      <label for="ucap${i}">Підпис</label><input id="ucap${i}" placeholder="Напр.: Метрична книга, 1909, запис №12">
      <label for="usrc${i}">Звідки</label><input id="usrc${i}" placeholder="Архів, фонд/опис/справа, сайт або посилання">
      <label for="udescr${i}">Про що документ</label><textarea id="udescr${i}" rows="3" placeholder="Що в ньому сказано, кого стосується"></textarea></fieldset>`).join('');
  };
  $('#uff').onchange = fields;
  if (!base) $('#ugrp').onchange = fields;
  $('#uf').onsubmit = e => {
    e.preventDefault();
    guarded(async () => {
      const files = [...$('#uff').files];
      let grp = '', main = !base && $('#umain').checked;
      if (base) {
        grp = base.grp || 'g' + base.id;
        if (!base.grp) await api('PATCH', `/api/files/${base.id}`, { grp });
      } else if (files.length > 1 && $('#ugrp').checked) grp = 'g' + Date.now().toString(36);
      $('#ugo').disabled = true;
      for (const [i, f] of files.entries()) {
        $('#uerr').textContent = `Завантажую ${i + 1} з ${files.length}…`;
        const j = grp ? 0 : i, v = base ? { caption: base.caption, kind: base.kind, source: base.source || '', descr: base.descr || '' }
          : { caption: $(`#ucap${j}`).value, kind: $('input[name=uk]:checked', modal).value, source: $(`#usrc${j}`).value, descr: $(`#udescr${j}`).value };
        const fd = new FormData(); fd.append('file', f); fd.append('grp', grp);
        for (const k in v) fd.append(k, v[k]);
        if (main && f.type.startsWith('image/')) { fd.append('main', '1'); main = false; }
        await api('POST', `/api/persons/${p.id}/files`, fd, true);
      }
      closeModal(); await reload(p.id); toast(base ? 'Сторінки додано' : 'Файли додано');
    }).finally(() => { if ($('#ugo')) $('#ugo').disabled = false; });
  };
}

// ---------- router ----------
async function route() {
  closeMenus(); closeModal();
  const me = await fetch('/api/me', { credentials: 'same-origin' }).then(r => r.json()).catch(() => ({ ok: false }));
  if (!me.ok) return showLogin();
  const m = location.hash.match(/^#\/t\/(\d+)/);
  await guarded(() => (m ? showTree(+m[1]) : showTrees()));
}
addEventListener('hashchange', route);
addEventListener('resize', () => { if (S.layout && $('#cv')) applyView(); });
route();
