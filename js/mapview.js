// Visualização do mapa: imagem + névoa + áreas + pontos de interesse + tokens hexagonais.
// Usada pelo mestre (edição), pelos jogadores e pela TV (só leitura).
//
// createMapView(host, opts) → { update(state), fit(), screenOf(x, y), destroy() }
//   state = { w, h, img, tok, master, areas:[{id,name,pts,open}], pois:[{id,x,y,name,state,shown}],
//             tokens:[{id,x,y,label,img,color,hidden,down,npc,mine,pv}], draft:{pts,rect} }
//   opts  = { static, canMove(kind,id), onMove(kind,id,x,y,final), onTap(hit), onRect(x0,y0,x1,y1), tool() }
import { esc } from './ui.js';

const hexPts = (r) => [[0, -r], [r * 0.866, -r / 2], [r * 0.866, r / 2], [0, r], [-r * 0.866, r / 2], [-r * 0.866, -r / 2]]
  .map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' ');
const ptsStr = (pts) => pts.map((p) => `${Math.round(p[0])},${Math.round(p[1])}`).join(' ');
function centroid(pts) {
  let x = 0, y = 0; pts.forEach((p) => { x += p[0]; y += p[1]; });
  return [x / (pts.length || 1), y / (pts.length || 1)];
}
const REVEAL_MS = 1200;

export function createMapView(host, o = {}) {
  const u = 'mv' + Math.random().toString(36).slice(2, 7);
  host.innerHTML = `<div class="mv-vp${o.static ? ' static' : ''}">
      <div class="mv-stage"><img class="mv-img" alt="" draggable="false">
        <svg class="mv-svg" xmlns="http://www.w3.org/2000/svg"><defs></defs><g class="L-fog"></g><g class="L-areas"></g><g class="L-pois"></g><g class="L-toks"></g><g class="L-draft"></g></svg>
      </div>
      ${o.static ? '' : `<div class="mv-zoom"><button type="button" data-z="in" aria-label="Aproximar">+</button><button type="button" data-z="out" aria-label="Afastar">−</button><button type="button" data-z="fit" aria-label="Ver o mapa inteiro" title="Ver o mapa inteiro">⤢</button></div>`}
    </div>`;
  const vp = host.querySelector('.mv-vp'), stage = host.querySelector('.mv-stage'), img = host.querySelector('.mv-img');
  const svg = host.querySelector('.mv-svg');
  const L = { defs: svg.querySelector('defs'), fog: svg.querySelector('.L-fog'), areas: svg.querySelector('.L-areas'), pois: svg.querySelector('.L-pois'), toks: svg.querySelector('.L-toks'), draft: svg.querySelector('.L-draft') };

  let S = null, imgSrc = null, size = '';
  const view = { s: 1, tx: 0, ty: 0, fitS: 1, touched: false };
  const tokEls = new Map();             // id → { el, sig }
  const openSince = new Map();          // área → quando foi revelada (pra animação)
  let knownOpen = null;

  // ------------------------------ câmera ------------------------------
  function apply() { stage.style.transform = `translate(${view.tx}px,${view.ty}px) scale(${view.s})`; host.style.setProperty('--mv-s', view.s); }
  let focusKey = '';
  function fit() {
    if (!S) return;
    const r = vp.getBoundingClientRect(); if (!r.width || !r.height) return;
    view.fitS = Math.min(r.width / S.w, r.height / S.h) * 0.96;
    let [x0, y0, x1, y1] = [0, 0, S.w, S.h];
    if (S.focus) { // enquadra só o que já foi revelado (com uma margem)
      const pad = (S.tok || 60) * 1.2;
      x0 = Math.max(0, S.focus[0] - pad); y0 = Math.max(0, S.focus[1] - pad); x1 = Math.min(S.w, S.focus[2] + pad); y1 = Math.min(S.h, S.focus[3] + pad);
    }
    const s = Math.min(view.fitS * 3, Math.min(r.width / (x1 - x0), r.height / (y1 - y0)) * 0.96);
    view.s = s; view.tx = (r.width - (x1 - x0) * s) / 2 - x0 * s; view.ty = (r.height - (y1 - y0) * s) / 2 - y0 * s;
    view.touched = false; apply();
  }
  const toMap = (cx, cy) => { const r = vp.getBoundingClientRect(); return [(cx - r.left - view.tx) / view.s, (cy - r.top - view.ty) / view.s]; };
  function screenOf(x, y) { const r = vp.getBoundingClientRect(); return [r.left + view.tx + x * view.s, r.top + view.ty + y * view.s]; }
  function zoomAt(cx, cy, f) {
    const r = vp.getBoundingClientRect(), [mx, my] = toMap(cx, cy);
    const s = Math.max(view.fitS * 0.5, Math.min(view.fitS * 8, view.s * f));
    view.s = s; view.tx = cx - r.left - mx * s; view.ty = cy - r.top - my * s; view.touched = true; apply();
  }
  const ro = new ResizeObserver(() => { if (!view.touched) fit(); });
  ro.observe(vp);

  // ------------------------------ desenho ------------------------------
  function update(state) {
    S = state;
    if (!S || !S.w) return;
    if (S.img !== imgSrc) { imgSrc = S.img; if (S.img) img.src = S.img; else img.removeAttribute('src'); }
    const sz = S.w + 'x' + S.h;
    if (sz !== size) {
      size = sz;
      img.style.width = S.w + 'px'; img.style.height = S.h + 'px';
      svg.setAttribute('viewBox', `0 0 ${S.w} ${S.h}`); svg.setAttribute('width', S.w); svg.setAttribute('height', S.h);
      stage.style.width = S.w + 'px'; stage.style.height = S.h + 'px';
      fit();
    }
    const fk = S.focus ? S.focus.map(Math.round).join(',') : '';
    if (fk !== focusKey) { focusKey = fk; if (o.static || !view.touched) fit(); }
    draw();
  }

  function draw() {
    const { w, h, master } = S, tok = S.tok || Math.round(Math.min(w, h) / 12), r = tok / 2;
    host.style.setProperty('--mv-tok', tok);
    const areas = S.areas || [], open = areas.filter((a) => a.open && a.pts && a.pts.length > 2);
    // áreas que acabaram de abrir ganham animação (não na primeira carga)
    const now = Date.now(), ids = new Set(open.map((a) => a.id));
    if (knownOpen) ids.forEach((id) => { if (!knownOpen.has(id)) openSince.set(id, now); });
    knownOpen = ids;
    const blur = Math.max(4, Math.round(Math.max(w, h) / 220));
    L.defs.innerHTML = `
      <filter id="${u}-soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="${blur}"/></filter>
      <mask id="${u}-fog" maskUnits="userSpaceOnUse" x="0" y="0" width="${w}" height="${h}">
        <rect width="${w}" height="${h}" fill="#fff"/>
        <g filter="url(#${u}-soft)">${open.map((a) => {
          const t = now - (openSince.get(a.id) || 0), anim = t < REVEAL_MS;
          return `<polygon points="${ptsStr(a.pts)}" fill="#000"${anim ? ` class="mv-rev" style="animation-delay:-${t}ms"` : ''}/>`;
        }).join('')}</g>
      </mask>
      <clipPath id="${u}-hex"><polygon points="${hexPts(r * 0.84)}"/></clipPath>`;
    L.fog.innerHTML = `<rect class="mv-fog${master ? ' m' : ''}" width="${w}" height="${h}" mask="url(#${u}-fog)"/>`;

    // mestre: contorno e nome de cada área (toque no nome = revelar/esconder)
    const fs = Math.max(12, tok * 0.26);
    L.areas.innerHTML = master ? areas.filter((a) => a.pts && a.pts.length > 2).map((a) => {
      const [cx, cy] = centroid(a.pts), label = (a.open ? '◉ ' : '◌ ') + (a.name || 'Área');
      const lw = label.length * fs * 0.58 + fs * 1.2;
      return `<g class="mv-area${a.open ? ' open' : ''}${S.selArea === a.id ? ' sel' : ''}"><polygon points="${ptsStr(a.pts)}"/>
        <g class="mv-alabel" data-area="${a.id}" transform="translate(${cx.toFixed(0)},${cy.toFixed(0)})"><rect x="${(-lw / 2).toFixed(0)}" y="${(-fs).toFixed(0)}" width="${lw.toFixed(0)}" height="${(fs * 2).toFixed(0)}" rx="${(fs * 0.5).toFixed(0)}"/>
        <text text-anchor="middle" dominant-baseline="central" font-size="${fs.toFixed(0)}">${esc(label)}</text></g></g>`;
    }).join('') : '';

    // pontos de interesse: marcador pequeno; nome escrito só pro mestre
    const pr = Math.max(6, tok * 0.14), pfs = Math.max(10, tok * 0.17), ic = pr * 0.5;
    L.pois.innerHTML = (S.pois || []).map((p) => `<g class="mv-poi st-${p.state || 'novo'}${p.shown === false ? ' hid' : ''}${S.selPoi === p.id ? ' sel' : ''}" data-poi="${p.id}" transform="translate(${Math.round(p.x)},${Math.round(p.y)})">
        <circle class="mv-poi-h" r="${(pr * 2.6).toFixed(1)}"/><circle class="mv-poi-c" r="${pr.toFixed(1)}"/>
        ${p.state === 'vazio'
          ? `<path class="mv-poi-i" d="M${-ic * 0.6} 0H${ic * 0.6}"/>`
          : `<circle class="mv-poi-i" cx="${(-ic * 0.18).toFixed(1)}" cy="${(-ic * 0.18).toFixed(1)}" r="${(ic * 0.55).toFixed(1)}"/><path class="mv-poi-i" d="M${(ic * 0.22).toFixed(1)} ${(ic * 0.22).toFixed(1)}L${(ic * 0.7).toFixed(1)} ${(ic * 0.7).toFixed(1)}"/>`}
        ${master ? `<text class="mv-poi-n" y="${(pr + pfs * 1.1).toFixed(1)}" text-anchor="middle" font-size="${pfs.toFixed(0)}">${esc(p.name || 'Ponto')}</text>` : ''}</g>`).join('');

    // tokens (mantidos entre atualizações: só muda a posição se nada mais mudou)
    const seen = new Set();
    (S.tokens || []).forEach((t) => {
      seen.add(t.id);
      const sig = [t.img || '', t.label, t.color, t.hidden, t.down, t.npc, t.mine, tok, t.pv ? t.pv.cur + '/' + t.pv.max : ''].join('|');
      let rec = tokEls.get(t.id);
      if (!rec || rec.sig !== sig) {
        const g = rec ? rec.el : document.createElementNS('http://www.w3.org/2000/svg', 'g');
        g.setAttribute('class', `mv-tok${t.hidden ? ' hid' : ''}${t.down ? ' down' : ''}${t.npc ? ' npc' : ''}${t.mine ? ' mine' : ''}`);
        g.dataset.tok = t.id;
        const ri = r * 0.84, nfs = Math.max(11, tok * 0.2);
        const pv = t.pv && t.pv.max > 0 ? Math.max(0, Math.min(1, t.pv.cur / t.pv.max)) : null;
        g.innerHTML = `<polygon class="mv-tok-b" points="${hexPts(r)}" style="fill:${esc(t.color || '#8b9098')}"/>
          ${t.img
            ? `<image href="${t.img}" x="${(-ri * 0.866).toFixed(1)}" y="${(-ri).toFixed(1)}" width="${(ri * 1.732).toFixed(1)}" height="${(ri * 2).toFixed(1)}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${u}-hex)"/>`
            : `<polygon class="mv-tok-f" points="${hexPts(ri)}"/><text class="mv-tok-i" text-anchor="middle" dominant-baseline="central" font-size="${(r * 0.8).toFixed(0)}">${esc((t.label || '?').trim().charAt(0).toUpperCase())}</text>`}
          ${pv != null ? `<rect class="mv-tok-pvt" x="${(-r * 0.6).toFixed(1)}" y="${(r * 0.98).toFixed(1)}" width="${(r * 1.2).toFixed(1)}" height="${(r * 0.13).toFixed(1)}" rx="${(r * 0.06).toFixed(1)}"/><rect class="mv-tok-pv${pv <= 0.25 ? ' low' : ''}" x="${(-r * 0.6).toFixed(1)}" y="${(r * 0.98).toFixed(1)}" width="${(r * 1.2 * pv).toFixed(1)}" height="${(r * 0.13).toFixed(1)}" rx="${(r * 0.06).toFixed(1)}"/>` : ''}
          <text class="mv-tok-n" y="${(r * 1.12 + nfs * (pv != null ? 1.35 : 1)).toFixed(1)}" text-anchor="middle" font-size="${nfs.toFixed(0)}">${esc(t.label || '')}</text>`;
        if (!rec) { rec = { el: g }; tokEls.set(t.id, rec); L.toks.appendChild(g); }
        rec.sig = sig;
      }
      if (!(drag && drag.kind === 'tok' && drag.id === t.id)) rec.el.setAttribute('transform', `translate(${Math.round(t.x)},${Math.round(t.y)})`);
    });
    tokEls.forEach((rec, id) => { if (!seen.has(id)) { rec.el.remove(); tokEls.delete(id); } });
    drawDraft();
  }

  function drawDraft() {
    const d = S && S.draft;
    if (!d) { L.draft.innerHTML = ''; return; }
    const tok = S.tok || 60, sw = Math.max(2, tok * 0.04);
    if (d.rect) {
      const [x0, y0, x1, y1] = d.rect;
      L.draft.innerHTML = `<rect class="mv-draft" x="${Math.min(x0, x1)}" y="${Math.min(y0, y1)}" width="${Math.abs(x1 - x0)}" height="${Math.abs(y1 - y0)}" stroke-width="${sw}"/>`;
    } else if (d.pts && d.pts.length) {
      L.draft.innerHTML = `<polyline class="mv-draft" points="${ptsStr(d.pts)}" stroke-width="${sw}"/>${d.pts.map((p, i) => `<circle class="mv-draft-p${i === 0 ? ' first' : ''}" cx="${p[0]}" cy="${p[1]}" r="${(tok * (i === 0 ? 0.16 : 0.09)).toFixed(1)}"/>`).join('')}`;
    } else L.draft.innerHTML = '';
  }

  // ------------------------------ interação ------------------------------
  const pointers = new Map();
  let drag = null, pinch = null, pan = null, lastSend = 0;
  const clampX = (x) => Math.max(0, Math.min(S.w, x)), clampY = (y) => Math.max(0, Math.min(S.h, y));

  function onDown(e) {
    if (!S || o.static || e.target.closest('.mv-zoom')) return;
    if (e.button != null && e.button > 0) return;
    vp.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      endDrag(true); pan = null;
      const [a, b] = [...pointers.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), s: view.s, mid: toMap((a.x + b.x) / 2, (a.y + b.y) / 2) };
      return;
    }
    if (pointers.size > 2) return;
    const [mx, my] = toMap(e.clientX, e.clientY);
    const tool = o.tool ? o.tool() : 'move';
    const tEl = e.target.closest('[data-tok]'), pEl = e.target.closest('[data-poi]'), aEl = e.target.closest('[data-area]');
    const base = { sx: e.clientX, sy: e.clientY, moved: false, hit: { tok: tEl && tEl.dataset.tok, poi: pEl && pEl.dataset.poi, area: aEl && aEl.dataset.area, x: mx, y: my } };
    if (tool === 'rect') { drag = { kind: 'rect', x0: mx, y0: my, ...base }; return; }
    if (tool === 'move' && tEl && o.canMove && o.canMove('tok', tEl.dataset.tok)) {
      const t = (S.tokens || []).find((x) => x.id === tEl.dataset.tok);
      if (t) { drag = { kind: 'tok', id: t.id, el: tEl, ox: mx - t.x, oy: my - t.y, x: t.x, y: t.y, ...base }; L.toks.appendChild(tEl); tEl.classList.add('drag'); return; }
    }
    if (tool === 'move' && pEl && o.canMove && o.canMove('poi', pEl.dataset.poi)) {
      const p = (S.pois || []).find((x) => x.id === pEl.dataset.poi);
      if (p) { drag = { kind: 'poi', id: p.id, el: pEl, ox: mx - p.x, oy: my - p.y, x: p.x, y: p.y, ...base }; return; }
    }
    drag = { kind: 'pan', tx: view.tx, ty: view.ty, ...base };
  }
  function onMove(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y), cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      const r = vp.getBoundingClientRect();
      view.s = Math.max(view.fitS * 0.5, Math.min(view.fitS * 8, pinch.s * (d / (pinch.d || 1))));
      view.tx = cx - r.left - pinch.mid[0] * view.s; view.ty = cy - r.top - pinch.mid[1] * view.s; view.touched = true; apply();
      return;
    }
    if (!drag) return;
    const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) > 5) drag.moved = true;
    if (!drag.moved) return;
    if (drag.kind === 'pan') { view.tx = drag.tx + dx; view.ty = drag.ty + dy; view.touched = true; apply(); return; }
    const [mx, my] = toMap(e.clientX, e.clientY);
    if (drag.kind === 'rect') { S.draft = { rect: [drag.x0, drag.y0, clampX(mx), clampY(my)] }; drawDraft(); return; }
    drag.x = clampX(mx - drag.ox); drag.y = clampY(my - drag.oy);
    drag.el.setAttribute('transform', `translate(${Math.round(drag.x)},${Math.round(drag.y)})`);
    const now = Date.now();
    if (o.onMove && now - lastSend > 140) { lastSend = now; o.onMove(drag.kind, drag.id, drag.x, drag.y, false); }
  }
  function endDrag(cancelTap) {
    if (!drag) return;
    const d = drag; drag = null;
    if (d.el) d.el.classList.remove('drag');
    if ((d.kind === 'tok' || d.kind === 'poi') && d.moved) { if (o.onMove) o.onMove(d.kind, d.id, d.x, d.y, true); return; }
    if (d.kind === 'rect') {
      const rc = S.draft && S.draft.rect; S.draft = null; drawDraft();
      if (d.moved && rc && Math.abs(rc[2] - rc[0]) > 8 && Math.abs(rc[3] - rc[1]) > 8) { if (o.onRect) o.onRect(...rc); return; }
    }
    if (!d.moved && !cancelTap && o.onTap) o.onTap(d.hit);
  }
  function onUp(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (pinch) { if (pointers.size < 2) pinch = null; if (pointers.size === 1) { const [p] = [...pointers.values()]; drag = { kind: 'pan', tx: view.tx, ty: view.ty, sx: p.x, sy: p.y, moved: true }; } return; }
    endDrag(e.type === 'pointercancel');
  }
  function onWheel(e) {
    if (o.static || !S) return;
    e.preventDefault();
    zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0016));
  }
  function onZoomBtn(e) {
    const b = e.target.closest('[data-z]'); if (!b) return;
    const r = vp.getBoundingClientRect();
    if (b.dataset.z === 'fit') fit(); else zoomAt(r.left + r.width / 2, r.top + r.height / 2, b.dataset.z === 'in' ? 1.35 : 1 / 1.35);
  }
  vp.addEventListener('pointerdown', onDown);
  vp.addEventListener('pointermove', onMove);
  vp.addEventListener('pointerup', onUp);
  vp.addEventListener('pointercancel', onUp);
  vp.addEventListener('wheel', onWheel, { passive: false });
  vp.addEventListener('click', onZoomBtn);

  return {
    update, fit, screenOf, drawDraft: () => S && drawDraft(),
    get dragging() { return !!(drag && drag.moved && drag.kind !== 'pan'); },
    destroy() { ro.disconnect(); host.innerHTML = ''; },
  };
}
