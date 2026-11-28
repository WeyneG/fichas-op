// Mapa da mesa: o mestre sobe a imagem, marca as áreas (cômodos) e vai revelando;
// coloca os tokens dos personagens e das ameaças e os pontos de interesse.
// Jogadores veem só o que foi revelado e movem o PRÓPRIO token (PIN da ficha lembrado no aparelho).
import { normPublic, normPrivate, uid } from '../data.js';
import { auth, msgOf } from '../store.js';
import { esc, IC, say, pinForm, pickFile, resizeImage } from '../ui.js';
import { createMapView } from '../mapview.js';

const STATES = { novo: 'Novo', feito: 'Investigado', vazio: 'Sem mais pistas' };
const NPC_COLOR = '#9b3b33';

// ponto dentro do polígono (ray casting)
export function inPoly(x, y, pts) {
  let ins = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) ins = !ins;
  }
  return ins;
}
// enquadramento da parte revelada (pra TV e jogadores)
export function revealedBox(areas) {
  const pts = (areas || []).flatMap((a) => a.pts || []);
  if (!pts.length) return null;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
function imgSize(src) {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res([i.naturalWidth, i.naturalHeight]); i.onerror = () => rej(new Error('Imagem inválida')); i.src = src; });
}

export async function mount(root, _params, ctx) {
  const { store } = ctx;
  document.title = 'Mapa — Ordem Paranormal';
  if (!store.getMapState) { root.innerHTML = '<div class="locked-panel"><h2>Mapa indisponível</h2></div>'; return; }

  let master = '';
  let pcs = [], npcs = [];
  let doc = { active: null, tv: false, order: [], maps: {}, tokRev: 0 }; // mestre
  let toks = [];                    // mestre: [{map_id,id,x,y,hidden}] | jogador: [{id,x,y}] do mapa ativo
  let pub = { active: null };       // jogador
  const imgs = new Map();           // id → { v, src }
  const hold = new Map();           // token movido aqui agora → posição local por um tempinho
  const ui = { sel: null, tool: 'move', draft: null, pop: null, selPoi: null, selArea: null, confirm: null, side: 'areas' };
  let error = null, pendingDoc = null, docSaving = false;
  const tokTimers = new Map();

  const saved = auth.master();
  if (saved) { try { if (await store.checkMaster(saved)) master = saved; else auth.clearMaster(); } catch (e) { /* offline */ } }

  // ---------------- helpers ----------------
  const mine = () => pcs.filter((r) => auth.get(r.slug)).map((r) => r.slug);
  const curMap = () => (master ? doc.maps[ui.sel] : pub.map) || null;
  const mapId = () => (master ? ui.sel : pub.active);
  const mapToks = () => (master ? toks.filter((t) => t.map_id === ui.sel) : toks);
  function normDoc(d) {
    const o = Object.assign({ active: null, tv: false, order: [], maps: {}, tokRev: 0 }, d || {});
    o.order = (o.order || []).filter((id) => o.maps[id]);
    Object.keys(o.maps).forEach((id) => { if (!o.order.includes(id)) o.order.push(id); const m = o.maps[id]; m.areas = m.areas || []; m.pois = m.pois || []; });
    if (o.active && !o.maps[o.active]) o.active = null;
    return o;
  }
  function pubOf() {
    const m = doc.active && doc.maps[doc.active];
    if (!m) return { active: null, tv: !!doc.tv, rev: doc.tokRev };
    return {
      active: m.id, tv: !!doc.tv, rev: doc.tokRev,
      map: {
        id: m.id, name: m.name, w: m.w, h: m.h, tok: m.tok, imgV: m.imgV,
        areas: m.areas.filter((a) => a.open).map((a) => ({ id: a.id, pts: a.pts })),
        pois: m.pois.filter((p) => p.shown !== false && !inFog(m, p)).map((p) => ({ id: p.id, x: Math.round(p.x), y: Math.round(p.y), name: p.name, state: p.state || 'novo' })),
      },
    };
  }
  // dentro de alguma área escondida e fora de qualquer área revelada = na névoa
  function inFog(m, p) {
    const inside = (a) => a.pts && a.pts.length > 2 && inPoly(p.x, p.y, a.pts);
    return m.areas.some((a) => !a.open && inside(a)) && !m.areas.some((a) => a.open && inside(a));
  }
  function tokInfo(t) {
    if (t.id.startsWith('pc:')) {
      const slug = t.id.slice(3), r = pcs.find((x) => x.slug === slug), p = r ? normPublic(r.data) : null;
      return { ...t, label: p ? (p.name || 'Sem nome') : '(removido)', img: p && p.portrait, color: p ? p.theme : '#8b9098', down: !!p && p.pv.cur <= 0, pv: p && p.pv, mine: mine().includes(slug) };
    }
    const nid = t.id.slice(4), n = npcs.find((x) => x.id === nid);
    if (master) return { ...t, npc: true, color: NPC_COLOR, label: n ? n.s.name : '(removida)', img: n && n.s.img, down: !!n && n.s.pv.cur <= 0 };
    const d = (n && n.data) || {};
    return { ...t, npc: true, color: NPC_COLOR, label: d.name || '???', img: d.img, down: d.status === 'Caído' };
  }

  // ---------------- salvar ----------------
  function status() {
    if (pendingDoc || docSaving || tokTimers.size) ctx.status('pending', 'Salvando…');
    else ctx.status(master ? 'ok' : 'local', master ? 'Mestre' : (mine().length ? 'Jogador' : 'Só leitura'));
  }
  function saveDoc(ms = 350) {
    clearTimeout(pendingDoc);
    pendingDoc = setTimeout(async () => {
      pendingDoc = null; docSaving = true; status();
      try { await store.saveMap(master, doc, pubOf()); }
      catch (e) { say(msgOf(e), true); if (e.code === 'pin_invalido') { master = ''; auth.clearMaster(); boot(); } }
      finally { docSaving = false; status(); }
    }, ms);
    status();
  }
  function saveTok(t, ms = 0) {
    clearTimeout(tokTimers.get(t.id));
    tokTimers.set(t.id, setTimeout(async () => {
      try { await store.setMapToken(master, t.map_id, t); } catch (e) { say(msgOf(e), true); }
      finally { tokTimers.delete(t.id); status(); }
    }, ms));
    status();
  }

  // ---------------- carregar ----------------
  async function loadPeople() {
    try {
      pcs = await store.list();
      if (master) { const md = await store.masterData(master); npcs = (md.npcs || []).map((n) => ({ id: n.id, visible: !!n.visible, s: Object.assign({ name: 'Ameaça', pv: { cur: 10, max: 10 }, img: null }, n.secret || {}) })); }
      else npcs = await store.listNpcs();
    } catch (e) { /* segue com o que tem */ }
  }
  async function loadImg(id, v) {
    const c = imgs.get(id);
    if (c && c.v === v) return c.src;
    try { const src = await store.getMapImage(id); imgs.set(id, { v, src }); return src; } catch (e) { return c ? c.src : null; }
  }
  const applyHold = (list) => list.map((t) => { const h = hold.get(t.id); return h && h.until > Date.now() ? { ...t, x: h.x, y: h.y } : t; });
  async function loadMap() {
    try {
      if (master) {
        const md = await store.mapMaster(master);
        if (!pendingDoc && !docSaving) doc = normDoc(md.doc);
        const busy = new Set(tokTimers.keys());
        const fresh = applyHold(md.tokens || []);
        toks = fresh.map((t) => (busy.has(t.id) ? (toks.find((x) => x.id === t.id && x.map_id === t.map_id) || t) : t));
        if (!ui.sel || !doc.maps[ui.sel]) ui.sel = doc.active || doc.order[0] || null;
      } else {
        pub = (await store.getMapState()) || { active: null };
        toks = pub.map ? applyHold(await store.listMapTokens(pub.map.id)) : [];
      }
      error = null;
    } catch (e) {
      if (e.code === 'pin_invalido' && master) { master = ''; auth.clearMaster(); return loadMap(); }
      error = e.code === 'desconhecido' ? 'Não consegui carregar o mapa. O mestre já rodou o arquivo supabase/mapa.sql no Supabase?' : msgOf(e);
    }
  }

  // ---------------- tela ----------------
  let mv = null;
  function skeleton() {
    root.innerHTML = `<div class="mapa${master ? ' is-m' : ''}">
      <div class="mapa-bar" id="mbar"></div>
      <div class="mapa-body">
        <div class="mapa-stage"><div class="mapa-mv" id="mvh"></div><div class="mapa-empty" id="mempty" hidden></div><div class="mapa-pop" id="mpop" hidden></div></div>
        ${master ? '<aside class="mapa-side" id="mside"></aside>' : ''}
      </div>
      ${master ? '' : `<details class="mesa-bar mapa-login"><summary>${IC.lock}<span>Sou o mestre</span></summary>${pinForm('master', 'PIN do mestre', 'Entrar')}</details>`}
    </div>`;
    if (mv) mv.destroy();
    mv = createMapView(root.querySelector('#mvh'), {
      tool: () => ui.tool,
      canMove: (kind, id) => {
        if (master) return true;
        return kind === 'tok' && id.startsWith('pc:') && mine().includes(id.slice(3));
      },
      onMove, onTap, onRect,
    });
  }

  function viewState() {
    const m = curMap(); if (!m) return null;
    const src = imgs.get(m.id);
    return {
      w: m.w, h: m.h, tok: m.tok, master: !!master, img: src ? src.src : null,
      areas: master ? m.areas : (m.areas || []).map((a) => ({ ...a, open: true })),
      pois: m.pois || [], tokens: mapToks().map(tokInfo), draft: ui.draft, selPoi: ui.selPoi, selArea: ui.selArea,
      focus: master ? null : revealedBox(m.areas),
    };
  }
  function drawMap() {
    const st = viewState(), empty = root.querySelector('#mempty');
    if (!st) {
      empty.hidden = false;
      empty.innerHTML = master
        ? `<div><span class="mapa-empty-ic">${IC.table}</span><h2>Nenhum mapa ainda</h2><p class="hint">Suba uma imagem pronta do mapa (do Canva, da internet…). Depois você marca as áreas e vai revelando na sessão.</p><button class="btn pri" data-act="map-new">+ Novo mapa</button></div>`
        : `<div><span class="mapa-empty-ic">${IC.eyeOff}</span><h2>Nenhum mapa aberto</h2><p class="hint">Quando o mestre mostrar um mapa, ele aparece aqui na hora.</p>${error ? `<p class="hint">${esc(error)}</p>` : ''}</div>`;
      return;
    }
    empty.hidden = true;
    mv.update(st);
  }
  function renderBar() {
    const bar = root.querySelector('#mbar');
    if (!master) {
      const m = pub.map, own = mine().filter((s) => toks.some((t) => t.id === 'pc:' + s));
      bar.innerHTML = `<div class="mb-l"><span class="tag">Mapa</span>${m ? `<b class="mb-name">${esc(m.name || '')}</b>` : ''}</div>
        <span class="hint">${m ? (own.length ? 'Arraste o seu token' : '') : ''}</span>`;
      return;
    }
    const m = doc.maps[ui.sel];
    const tools = [['move', 'Mover'], ['rect', 'Área ▭'], ['poly', 'Área ⬠'], ['poi', 'Ponto 🔍']];
    bar.innerHTML = `<div class="mb-l"><span class="tag">Mapa</span>
        ${doc.order.length ? `<select class="field mb-sel" data-f="map-sel" aria-label="Mapa em edição">${doc.order.map((id) => `<option value="${id}"${id === ui.sel ? ' selected' : ''}>${esc(doc.maps[id].name)}${id === doc.active ? ' · ao vivo' : ''}</option>`).join('')}</select>` : ''}
        <button class="btn sm" data-act="map-new">+ Novo mapa</button></div>
      ${m ? `<div class="seg mb-tools" role="group" aria-label="Ferramenta">${tools.map(([t, l]) => `<button type="button" class="${ui.tool === t ? 'on' : ''}" data-act="tool" data-t="${t}">${l}</button>`).join('')}</div>
      <div class="mb-r">
        <button class="chip mb-live${doc.active === ui.sel ? ' on' : ''}" data-act="active" title="Mostra este mapa pros jogadores">${doc.active === ui.sel ? IC.eye + ' Ao vivo' : IC.eyeOff + ' Mostrar pros jogadores'}</button>
        <button class="chip${doc.tv ? ' on' : ''}" data-act="tv" title="Mostra o mapa ao vivo na tela /tv">${IC.table} TV ${doc.tv ? 'ligada' : 'desligada'}</button>
      </div>` : ''}
      ${ui.tool === 'poly' && m ? `<p class="mb-help">Toque nos cantos do cômodo. ${ui.draft && ui.draft.pts && ui.draft.pts.length >= 3 ? '<button class="btn sm pri" data-act="poly-done">Concluir área</button>' : ''}${ui.draft && ui.draft.pts && ui.draft.pts.length ? '<button class="btn sm" data-act="poly-cancel">Cancelar</button>' : ''}</p>` : ''}
      ${ui.tool === 'rect' && m ? '<p class="mb-help">Arraste em cima do cômodo pra criar uma área.</p>' : ''}
      ${ui.tool === 'poi' && m ? '<p class="mb-help">Toque no mapa pra colocar um ponto de interesse.</p>' : ''}`;
  }
  function renderSide() {
    const side = root.querySelector('#mside'); if (!side) return;
    const m = doc.maps[ui.sel];
    if (!m) { side.innerHTML = '<p class="hint">Crie um mapa pra começar.</p>'; return; }
    const tabs = [['areas', `Áreas <small>${m.areas.length}</small>`], ['pois', `Pontos <small>${m.pois.length}</small>`], ['toks', `Tokens <small>${mapToks().length}</small>`], ['cfg', 'Mapa']];
    let body = '';
    if (ui.side === 'areas') {
      body = `<div class="ms-acts"><button class="btn sm" data-act="areas-all" data-v="1">Revelar tudo</button><button class="btn sm" data-act="areas-all" data-v="0">Esconder tudo</button></div>
        ${m.areas.map((a) => `<div class="ms-row${a.open ? ' on' : ''}${ui.selArea === a.id ? ' sel' : ''}"><button class="ms-eye" data-act="area-open" data-id="${a.id}" title="${a.open ? 'Esconder' : 'Revelar'}" aria-label="${a.open ? 'Esconder' : 'Revelar'} ${esc(a.name)}">${a.open ? IC.eye : IC.eyeOff}</button>
          <input class="inl" data-f="area-name" data-id="${a.id}" value="${esc(a.name)}" aria-label="Nome da área"><button class="x" data-act="area-del" data-id="${a.id}" aria-label="Apagar área">${ui.confirm === 'a:' + a.id ? '?' : '×'}</button></div>`).join('') || '<p class="hint">Use <b>Área ▭</b> (arrastar) ou <b>Área ⬠</b> (tocar nos cantos) pra marcar os cômodos. Tudo começa escondido; na sessão, toque no nome da área no mapa pra revelar.</p>'}`;
    } else if (ui.side === 'pois') {
      body = m.pois.map((p) => `<div class="ms-poi${ui.selPoi === p.id ? ' sel' : ''}" data-poi-row="${p.id}"><div class="ms-row${p.shown !== false ? ' on' : ''}"><button class="ms-eye" data-act="poi-show" data-id="${p.id}" aria-label="${p.shown !== false ? 'Esconder' : 'Mostrar'} ponto">${p.shown !== false ? IC.eye : IC.eyeOff}</button>
          <input class="inl" data-f="poi-name" data-id="${p.id}" value="${esc(p.name)}" aria-label="Nome do ponto">${p.shown !== false && inFog(m, p) ? '<span class="ms-fog" title="Está numa área escondida: os jogadores só veem quando a área for revelada">na névoa</span>' : ''}<button class="x" data-act="poi-del" data-id="${p.id}" aria-label="Apagar ponto">${ui.confirm === 'p:' + p.id ? '?' : '×'}</button></div>
          <div class="ms-poi-b"><select class="field sm" data-f="poi-state" data-id="${p.id}">${Object.entries(STATES).map(([k, l]) => `<option value="${k}"${(p.state || 'novo') === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
          <textarea class="field sm grow" data-f="poi-note" data-id="${p.id}" rows="1" placeholder="Nota do mestre (só você vê)">${esc(p.note || '')}</textarea></div></div>`).join('') || '<p class="hint">Use <b>Ponto 🔍</b> e toque no mapa. Dá pra arrastar o ponto depois.</p>';
    } else if (ui.side === 'toks') {
      const onMap = new Set(mapToks().map((t) => t.id));
      const freePcs = pcs.filter((r) => !onMap.has('pc:' + r.slug)), freeNpcs = npcs.filter((n) => !onMap.has('npc:' + n.id));
      body = `<div class="ms-add">
          <select class="field sm" data-f="tok-add-pc"><option value="">+ Personagem…</option>${freePcs.map((r) => `<option value="${r.slug}">${esc(normPublic(r.data).name || r.slug)}</option>`).join('')}</select>
          <select class="field sm" data-f="tok-add-npc"><option value="">+ Ameaça…</option>${freeNpcs.map((n) => `<option value="${n.id}">${esc(n.s.name)}</option>`).join('')}</select></div>
        ${freePcs.length > 1 ? '<button class="btn sm" data-act="tok-all-pcs">+ Todos os personagens</button>' : ''}
        ${mapToks().map(tokInfo).map((t) => `<div class="ms-row${t.hidden ? '' : ' on'}"><button class="ms-eye" data-act="tok-vis" data-id="${t.id}" aria-label="${t.hidden ? 'Mostrar' : 'Esconder'} token">${t.hidden ? IC.eyeOff : IC.eye}</button>
          <span class="ms-tok" style="--c:${esc(t.color)}"></span><span class="ms-n">${esc(t.label)}${t.npc ? ' <small>ameaça</small>' : ''}</span><button class="x" data-act="tok-del" data-id="${t.id}" aria-label="Tirar do mapa">×</button></div>`).join('')}
        ${npcs.length ? '' : '<p class="hint">As ameaças vêm da tela <b>Mesa</b>. Crie lá e elas aparecem aqui.</p>'}`;
    } else {
      body = `<label class="lb" for="mc-name">Nome</label><input class="field" id="mc-name" data-f="map-name" value="${esc(m.name)}">
        <label class="lb" for="mc-tok">Tamanho dos tokens <b>${m.tok}px</b></label><input type="range" id="mc-tok" data-f="map-tok" min="${Math.round(Math.min(m.w, m.h) / 40)}" max="${Math.round(Math.min(m.w, m.h) / 4)}" value="${m.tok}">
        <div class="ms-acts"><button class="btn sm" data-act="map-img">Trocar imagem</button><button class="btn sm${ui.confirm === 'map' ? ' armed' : ''}" data-act="map-del">${ui.confirm === 'map' ? 'Confirmar exclusão?' : 'Excluir mapa'}</button></div>
        <p class="hint">${m.w}×${m.h}px</p>`;
    }
    side.innerHTML = `<div class="ms-tabs" role="tablist">${tabs.map(([k, l]) => `<button role="tab" class="${ui.side === k ? 'on' : ''}" data-act="side" data-k="${k}">${l}</button>`).join('')}</div><div class="ms-body">${body}</div>`;
  }
  function renderPop() {
    const pop = root.querySelector('#mpop'), m = curMap();
    const p = ui.pop && m && (m.pois || []).find((x) => x.id === ui.pop);
    if (!p) { pop.hidden = true; return; }
    const own = mine().map((s) => pcs.find((r) => r.slug === s)).filter(Boolean);
    pop.hidden = false;
    pop.innerHTML = `<button class="x" data-act="pop-close" aria-label="Fechar">×</button>
      <h3>${esc(p.name || 'Ponto')}</h3>${(p.state || 'novo') !== 'novo' ? `<span class="pop-st">${STATES[p.state]}</span>` : ''}
      ${own.map((r) => `<button class="btn sm" data-act="anotar" data-slug="${r.slug}">Anotar${own.length > 1 ? ' na ficha de ' + esc(normPublic(r.data).name || r.slug) : ''}</button>`).join('')}`;
    placePop();
  }
  function placePop() {
    const pop = root.querySelector('#mpop'), m = curMap();
    const p = ui.pop && m && (m.pois || []).find((x) => x.id === ui.pop);
    if (!p || pop.hidden) return;
    const st = root.querySelector('.mapa-stage').getBoundingClientRect(), [sx, sy] = mv.screenOf(p.x, p.y);
    const w = pop.offsetWidth, hgt = pop.offsetHeight;
    let left = sx - st.left - w / 2, top = sy - st.top + 16;
    if (top + hgt > st.height - 8) top = sy - st.top - hgt - 16;
    left = Math.max(8, Math.min(st.width - w - 8, left)); top = Math.max(8, top);
    pop.style.left = left + 'px'; pop.style.top = top + 'px';
  }
  function render() { renderBar(); renderSide(); drawMap(); renderPop(); status(); }

  // ---------------- interação no mapa ----------------
  function onMove(kind, id, x, y, final) {
    x = Math.round(x); y = Math.round(y);
    if (kind === 'poi') { const p = doc.maps[ui.sel].pois.find((q) => q.id === id); if (p) { p.x = x; p.y = y; if (final) saveDoc(); } return; }
    hold.set(id, { x, y, until: Date.now() + 1500 });
    if (master) {
      const t = toks.find((q) => q.id === id && q.map_id === ui.sel); if (!t) return;
      t.x = x; t.y = y; saveTok(t, final ? 0 : 60);
    } else {
      const t = toks.find((q) => q.id === id); if (!t) return;
      t.x = x; t.y = y;
      const slug = id.slice(3);
      store.moveMyToken(slug, auth.get(slug), pub.active, x, y).catch((e) => { if (final) say(msgOf(e), true); });
    }
  }
  function onTap(hit) {
    const m = curMap(); if (!m) return;
    if (master && ui.tool === 'poly') {
      const pts = (ui.draft && ui.draft.pts) || [];
      if (pts.length >= 3 && Math.hypot(pts[0][0] - hit.x, pts[0][1] - hit.y) < (m.tok || 60) * 0.35) { finishPoly(); return; }
      ui.draft = { pts: [...pts, [Math.round(hit.x), Math.round(hit.y)]] };
      renderBar(); drawMap(); return;
    }
    if (master && ui.tool === 'poi') {
      const p = { id: 'p' + uid(), x: Math.round(hit.x), y: Math.round(hit.y), name: 'Ponto ' + (m.pois.length + 1), state: 'novo', shown: true, note: '' };
      m.pois.push(p); ui.selPoi = p.id; ui.side = 'pois'; saveDoc(); render();
      const inp = root.querySelector(`[data-f="poi-name"][data-id="${p.id}"]`); if (inp && window.matchMedia('(pointer: fine)').matches) { inp.focus(); inp.select(); }
      return;
    }
    if (master && hit.area) { toggleArea(hit.area); return; }
    if (master && hit.poi) { ui.selPoi = hit.poi; ui.side = 'pois'; render(); const row = root.querySelector(`[data-poi-row="${hit.poi}"]`); if (row) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); return; }
    if (hit.poi) { ui.pop = hit.poi; renderPop(); return; }
    if (ui.pop) { ui.pop = null; renderPop(); }
  }
  function onRect(x0, y0, x1, y1) {
    const m = doc.maps[ui.sel]; if (!m) return;
    const [a, b, c, d] = [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)].map(Math.round);
    const ar = { id: 'a' + uid(), name: 'Área ' + (m.areas.length + 1), pts: [[a, b], [c, b], [c, d], [a, d]], open: false };
    m.areas.push(ar); ui.selArea = ar.id; ui.side = 'areas'; saveDoc(); render();
  }
  function finishPoly() {
    const m = doc.maps[ui.sel], pts = ui.draft && ui.draft.pts;
    if (m && pts && pts.length >= 3) { const ar = { id: 'a' + uid(), name: 'Área ' + (m.areas.length + 1), pts, open: false }; m.areas.push(ar); ui.selArea = ar.id; ui.side = 'areas'; saveDoc(); }
    ui.draft = null; render();
  }
  function toggleArea(id) {
    const a = doc.maps[ui.sel].areas.find((x) => x.id === id); if (!a) return;
    a.open = !a.open; ui.selArea = id; saveDoc(150); render();
  }

  // ---------------- ações ----------------
  async function newMap(replaceId) {
    const f = await pickFile('image/*'); if (!f) return;
    try {
      say('Preparando a imagem…');
      const src = await resizeImage(f, 2400, 0.84);
      const [w, h] = await imgSize(src);
      const id = replaceId || ('m' + uid());
      await store.saveMapImage(master, id, src);
      const v = Date.now(); imgs.set(id, { v, src });
      if (replaceId) { const m = doc.maps[id]; const sx = w / m.w, sy = h / m.h; m.w = w; m.h = h; m.imgV = v;
        m.areas.forEach((a) => { a.pts = a.pts.map(([x, y]) => [Math.round(x * sx), Math.round(y * sy)]); }); m.pois.forEach((p) => { p.x *= sx; p.y *= sy; });
        toks.filter((t) => t.map_id === id).forEach((t) => { t.x *= sx; t.y *= sy; saveTok(t); });
      } else {
        doc.maps[id] = { id, name: (f.name || '').replace(/\.[a-z0-9]+$/i, '').slice(0, 40) || 'Mapa ' + (doc.order.length + 1), w, h, tok: Math.round(Math.min(w, h) / 12), imgV: v, areas: [], pois: [] };
        doc.order.push(id); ui.sel = id; ui.side = 'areas';
      }
      saveDoc(0); render(); mv.fit();
      say(replaceId ? 'Imagem trocada.' : 'Mapa criado. Agora marque as áreas (cômodos).');
    } catch (e) { say(e.code ? msgOf(e) : e.message, true); }
  }
  function addTok(id, hidden) {
    const m = doc.maps[ui.sel]; if (!m || toks.some((t) => t.id === id && t.map_id === ui.sel)) return;
    const n = mapToks().length, ang = n * 1.1, rad = m.tok * (0.8 + n * 0.15);
    const t = { map_id: ui.sel, id, x: Math.round(m.w / 2 + Math.cos(ang) * rad), y: Math.round(m.h / 2 + Math.sin(ang) * rad), hidden: !!hidden };
    toks.push(t); saveTok(t);
  }
  async function anotar(slug) {
    const m = curMap(), p = m && (m.pois || []).find((x) => x.id === ui.pop), pin = auth.get(slug);
    if (!p || !pin) return;
    try {
      const V = normPrivate(await store.getPrivate(slug, pin));
      if (V.pontos.some((x) => (x.t || '').trim().toLowerCase() === (p.name || '').trim().toLowerCase())) { say('Esse ponto já está nas suas anotações.'); return; }
      V.pontos.push({ id: uid(), aba: 0, t: p.name || 'Ponto', f1: '', f2: '', f3: '', text: '' });
      await store.savePrivate(slug, pin, V);
      say('Anotado em Investigação → Pontos de interesse.');
    } catch (e) { say(msgOf(e), true); }
  }

  function onClick(e) {
    const b = e.target.closest('[data-act]'); if (!b || !root.contains(b)) return;
    const d = b.dataset, m = doc.maps[ui.sel];
    if (d.act !== 'area-del' && d.act !== 'poi-del' && d.act !== 'map-del') ui.confirm = null;
    switch (d.act) {
      case 'pop-close': ui.pop = null; renderPop(); return;
      case 'anotar': anotar(d.slug); return;
    }
    if (!master) return;
    switch (d.act) {
      case 'map-new': newMap(); break;
      case 'map-img': if (m) newMap(m.id); break;
      case 'map-del':
        if (ui.confirm !== 'map') { ui.confirm = 'map'; renderSide(); return; }
        ui.confirm = null;
        store.deleteMap(master, ui.sel).catch((err) => say(msgOf(err), true));
        delete doc.maps[ui.sel]; doc.order = doc.order.filter((x) => x !== ui.sel); toks = toks.filter((t) => t.map_id !== ui.sel);
        if (doc.active === ui.sel) doc.active = null;
        ui.sel = doc.order[0] || null; saveDoc(0); render(); if (ui.sel) mv.fit();
        break;
      case 'tool': ui.tool = d.t; ui.draft = null; render(); break;
      case 'poly-done': finishPoly(); break;
      case 'poly-cancel': ui.draft = null; render(); break;
      case 'active': doc.active = doc.active === ui.sel ? null : ui.sel; saveDoc(0); render(); say(doc.active ? 'Mapa ao vivo pros jogadores.' : 'Mapa escondido dos jogadores.'); break;
      case 'tv': doc.tv = !doc.tv; saveDoc(0); render(); break;
      case 'side': ui.side = d.k; renderSide(); break;
      case 'area-open': toggleArea(d.id); break;
      case 'areas-all': m.areas.forEach((a) => { a.open = d.v === '1'; }); saveDoc(0); render(); break;
      case 'area-del':
        if (ui.confirm !== 'a:' + d.id) { ui.confirm = 'a:' + d.id; renderSide(); return; }
        m.areas = m.areas.filter((a) => a.id !== d.id); ui.confirm = null; saveDoc(); render(); break;
      case 'poi-show': { const p = m.pois.find((x) => x.id === d.id); if (p) { p.shown = p.shown === false; saveDoc(); render(); } break; }
      case 'poi-del':
        if (ui.confirm !== 'p:' + d.id) { ui.confirm = 'p:' + d.id; renderSide(); return; }
        m.pois = m.pois.filter((p) => p.id !== d.id); ui.confirm = null; saveDoc(); render(); break;
      case 'tok-vis': { const t = toks.find((x) => x.id === d.id && x.map_id === ui.sel); if (t) { t.hidden = !t.hidden; saveTok(t); doc.tokRev = (doc.tokRev || 0) + 1; saveDoc(); render(); } break; }
      case 'tok-del':
        toks = toks.filter((t) => !(t.id === d.id && t.map_id === ui.sel));
        store.delMapToken(master, ui.sel, d.id).catch((err) => say(msgOf(err), true));
        doc.tokRev = (doc.tokRev || 0) + 1; saveDoc(); render(); break;
      case 'tok-all-pcs': pcs.forEach((r) => addTok('pc:' + r.slug, false)); render(); break;
      default: break;
    }
  }
  function onInput(e) {
    const t = e.target, f = t.dataset.f; if (!f || !master) return;
    const m = doc.maps[ui.sel]; if (!m) return;
    if (f === 'area-name') { const a = m.areas.find((x) => x.id === t.dataset.id); if (a) { a.name = t.value; drawMap(); saveDoc(); } }
    else if (f === 'poi-name') { const p = m.pois.find((x) => x.id === t.dataset.id); if (p) { p.name = t.value; drawMap(); saveDoc(); } }
    else if (f === 'poi-note') { const p = m.pois.find((x) => x.id === t.dataset.id); if (p) { p.note = t.value; saveDoc(); } }
    else if (f === 'map-name') { m.name = t.value; saveDoc(); }
    else if (f === 'map-tok') { m.tok = +t.value; const lb = t.previousElementSibling && t.previousElementSibling.querySelector('b'); if (lb) lb.textContent = m.tok + 'px'; drawMap(); saveDoc(); }
  }
  function onChange(e) {
    const t = e.target, f = t.dataset.f; if (!f || !master) return;
    if (f === 'map-sel') { ui.sel = t.value; ui.draft = null; ui.pop = null; ui.selPoi = null; render(); loadImgFor(); mv.fit(); return; }
    const m = doc.maps[ui.sel]; if (!m) return;
    if (f === 'poi-state') { const p = m.pois.find((x) => x.id === t.dataset.id); if (p) { p.state = t.value; saveDoc(); drawMap(); } }
    else if (f === 'tok-add-pc' && t.value) { addTok('pc:' + t.value, false); render(); }
    else if (f === 'tok-add-npc' && t.value) { const n = npcs.find((x) => x.id === t.value); addTok('npc:' + t.value, n ? !n.visible : true); render(); }
    else if (f === 'map-name') renderBar();
  }
  function onSubmit(e) {
    const f = e.target;
    if (!f.matches('form[data-pinform="master"]')) return;
    e.preventDefault();
    const p = f.querySelector('input.pin').value.trim(), errEl = f.querySelector('.pin-err');
    if (!p) return;
    store.checkMaster(p).then((ok) => {
      if (ok) { master = p; auth.setMaster(p); say('Modo mestre ativado.'); boot(); } else errEl.textContent = 'PIN incorreto.';
    }).catch((err) => { errEl.textContent = msgOf(err); });
  }
  function onKey(e) {
    if (!master) return;
    if (e.key === 'Escape' && ui.draft) { ui.draft = null; render(); }
    if (e.key === 'Enter' && ui.tool === 'poly' && ui.draft && !e.target.closest('input,textarea,select')) finishPoly();
  }

  async function loadImgFor() {
    const m = curMap(); if (!m) return;
    const had = imgs.get(m.id);
    if (had && had.v === m.imgV) return;
    await loadImg(m.id, m.imgV);
    drawMap();
  }

  // ---------------- início + tempo real ----------------
  async function boot() {
    root.innerHTML = '<div class="loading">Abrindo o mapa…</div>';
    await Promise.all([loadPeople(), loadMap()]);
    skeleton(); render(); await loadImgFor();
  }
  await boot();
  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);
  root.addEventListener('submit', onSubmit);
  document.addEventListener('keydown', onKey);
  const onResize = () => placePop();
  window.addEventListener('resize', onResize);

  let t1 = null, t2 = null;
  const refreshMap = () => { clearTimeout(t1); t1 = setTimeout(async () => {
    if (mv && mv.dragging) { refreshMap(); return; }
    const before = JSON.stringify([master ? '' : pub.active, master ? '' : pub.map && pub.map.imgV]);
    await loadMap();
    if (!master && JSON.stringify([pub.active, pub.map && pub.map.imgV]) !== before) { ui.pop = null; await loadImgFor(); if (mv) mv.fit(); }
    render();
  }, 150); };
  const refreshPeople = () => { clearTimeout(t2); t2 = setTimeout(async () => { await loadPeople(); if (master) renderSide(); drawMap(); }, 300); };
  const unsubMap = store.subscribeMap(refreshMap);
  const unsubPcs = store.subscribe(null, refreshPeople);
  const unsubMesa = store.subscribeMesa ? store.subscribeMesa(refreshPeople) : () => {};
  const poll = setInterval(refreshMap, 30000);

  return () => {
    unsubMap(); unsubPcs(); unsubMesa(); clearInterval(poll); clearTimeout(t1); clearTimeout(t2);
    clearTimeout(pendingDoc); tokTimers.forEach((x) => clearTimeout(x));
    document.removeEventListener('keydown', onKey); window.removeEventListener('resize', onResize);
    if (mv) mv.destroy();
  };
}
