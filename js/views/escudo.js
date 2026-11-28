// Escudo do mestre: painel do grupo, rolagens secretas, bestiário, pistas, roteiro e tabelas.
// Só funciona com o PIN do mestre. Tudo aqui é invisível pros jogadores
// (exceto o que o mestre mandar pra TV ou pra ficha de alguém).
import { normPublic, uid, SKILLS } from '../data.js';
import { auth, msgOf } from '../store.js';
import { esc, IC, say, pinForm, pickFile, resizeImage, rollExpression, rnd, accentVars } from '../ui.js';
import { rollTest, chance, stepDie, FUMBLE, DIE_STEPS } from '../dice.js';

const TABS = [['grupo', 'Grupo'], ['rolar', 'Rolagens'], ['bestiario', 'Bestiário'], ['pistas', 'Pistas'], ['roteiro', 'Roteiro'], ['tabelas', 'Tabelas']];
const ATTR_N = { fisico: 'Físico', mente: 'Mente', emocao: 'Emoção' };
const NOMES = ['Ana', 'Bruno', 'Carla', 'Diego', 'Elisa', 'Fábio', 'Gabriela', 'Heitor', 'Isadora', 'João', 'Larissa', 'Marcos', 'Natália', 'Otávio', 'Paula', 'Rafael', 'Sabrina', 'Tiago', 'Valéria', 'Wesley', 'Yara', 'Caio', 'Débora', 'Eduardo', 'Fernanda', 'Gustavo', 'Helena', 'Igor', 'Juliana', 'Leonardo', 'Mariana', 'Nicolas', 'Priscila', 'Renato', 'Simone', 'Thiago', 'Vitória', 'Antônio', 'Beatriz', 'Cláudio', 'Rosa', 'Sérgio', 'Lúcia', 'Raimundo', 'Francisca', 'Josué', 'Marta', 'Edson'];
const SOBRENOMES = ['Silva', 'Souza', 'Oliveira', 'Lima', 'Pereira', 'Costa', 'Rodrigues', 'Almeida', 'Nascimento', 'Carvalho', 'Araújo', 'Ribeiro', 'Gomes', 'Martins', 'Barbosa', 'Rocha', 'Dias', 'Teixeira', 'Moreira', 'Cardoso', 'Freitas', 'Mendes', 'Castro', 'Pinto', 'Bezerra', 'Monteiro', 'Cavalcante', 'Fonseca', 'Vieira', 'Batista'];
const pick = (a) => a[rnd(a.length) - 1];
const pad = (n) => String(n).padStart(2, '0');
const fmtTime = (ms) => { const s = Math.floor(ms / 1000); return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`; };
const dsel = (attr, val, extra = '') => `<select class="field sm dsel2" ${attr}>${extra}${DIE_STEPS.map((d) => `<option value="${d}"${+val === d ? ' selected' : ''}>d${d}</option>`).join('')}</select>`;

export async function mount(root, _params, ctx) {
  const { store } = ctx;
  document.title = 'Escudo do mestre — Ordem Paranormal';
  const ss = (k) => { try { return sessionStorage.getItem('op2:escudo:' + k); } catch (e) { return null; } };
  const ssSet = (k, v) => { try { sessionStorage.setItem('op2:escudo:' + k, v); } catch (e) { /* ok */ } };
  const ls = (k, d) => { try { return JSON.parse(localStorage.getItem('op2:escudo:' + k)) || d; } catch (e) { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem('op2:escudo:' + k, JSON.stringify(v)); } catch (e) { /* ok */ } };

  let master = '';
  let pcs = [], npcs = [];
  let beasts = [], clues = [], plan = null, tv = { on: false };
  const ui = {
    tab: ss('tab') || 'grupo', skill: ss('skill') || 'Percepção', dt: ss('dt') || '7', sel: new Set(), amt: '3', res: 'pv',
    src: ss('src') || 'pc', srcPc: ss('srcPc') || '', srcSkill: ss('srcSkill') || 'Percepção', fa: 6, fs: 4, b1: 0, b2: 0, passo: 0, rdt: '7', expr: '',
    rolls: ls('rolls', []), names: [], fumble: null, calcA: 8, calcS: 6, calcB: 0,
    editBeast: null, editClue: null, confirm: null, sendTo: {},
  };
  const pending = new Map(), pendingFns = new Map();
  let tick = null, error = null;

  const saved = auth.master();
  if (saved) { try { if (await store.checkMaster(saved)) master = saved; else auth.clearMaster(); } catch (e) { /* offline */ } }

  // ---------------- salvar ----------------
  function status() { ctx.status(pending.size ? 'pending' : 'ok', pending.size ? 'Salvando…' : (master ? 'Mestre' : 'Só leitura')); }
  function schedule(key, fn, ms = 500) {
    clearTimeout(pending.get(key)); pendingFns.set(key, fn);
    pending.set(key, setTimeout(async () => {
      pendingFns.delete(key);
      try { await fn(); } catch (e) { say(e.code === 'desconhecido' ? 'Falta rodar o arquivo supabase/escudo.sql no Supabase.' : msgOf(e), true); }
      finally { pending.delete(key); status(); }
    }, ms));
    status();
  }
  const savePc = (r) => schedule('pc:' + r.slug, () => store.savePublic(r.slug, master, r.data), 500);
  const saveItem = (kind, it, ms = 400) => schedule(kind + ':' + it.id, () => store.saveItem(master, kind, it), ms);

  // ---------------- carregar ----------------
  async function loadPcs() {
    try {
      const fresh = await store.list();
      pcs = fresh.map((r) => (pending.has('pc:' + r.slug) ? (pcs.find((x) => x.slug === r.slug) || r) : r));
    } catch (e) { error = msgOf(e); }
  }
  async function loadAll() {
    await loadPcs();
    if (!master) return;
    try { const md = await store.masterData(master); npcs = md.npcs || []; } catch (e) { /* ok */ }
    try {
      const [b, c, p] = await Promise.all([store.listItems(master, 'bestiario'), store.listItems(master, 'pista'), store.listItems(master, 'roteiro')]);
      beasts = b || []; clues = c || [];
      const main = (p || []).find((x) => x.id === 'main');
      plan = main || { id: 'main', sort: 0, data: { cenas: [], timer: { running: false, start: 0, acc: 0 } } };
      plan.data.cenas = plan.data.cenas || []; plan.data.timer = plan.data.timer || { running: false, start: 0, acc: 0 };
      tv = (await store.getTvShow()) || { on: false };
      error = null;
    } catch (e) {
      error = e.code === 'desconhecido' ? 'Falta rodar o arquivo supabase/escudo.sql no Supabase (bestiário, pistas e roteiro dependem dele).' : msgOf(e);
      plan = plan || { id: 'main', sort: 0, data: { cenas: [], timer: { running: false, start: 0, acc: 0 } } };
    }
  }

  // ---------------- helpers ----------------
  const pubOf = (r) => normPublic(r.data);
  const skillOf = (P, name) => P.skills.find((s) => s.n === name);
  const pcDice = (P, name) => { const s = skillOf(P, name); return s ? [P.attrs[s.a] || 4, s.d || 4] : null; };
  function bar(r, cls) {
    const pct = r.max > 0 ? Math.max(0, Math.min(100, (r.cur / r.max) * 100)) : 0;
    return `<span class="eb ${cls}${r.cur <= Math.ceil(r.max * 0.25) ? ' low' : ''}"><i style="width:${pct}%"></i></span>`;
  }
  const face = (x) => `<span class="face${x.x ? ' cancel' : ''}" title="d${x.d}: ${x.v}"><b>${x.v}</b><small>d${x.d}</small></span>`;
  const critTag = (r) => (r.crit === 'crit' ? '<span class="critb crit sm">Crítico</span>' : r.crit === 'fumble' ? '<span class="critb fumble sm">Falha crítica</span>' : '');

  // ---------------- abas ----------------
  function grupoView() {
    const dt = parseInt(ui.dt, 10);
    const rows = pcs.map((r) => {
      const P = pubOf(r), dice = pcDice(P, ui.skill), ch = dice && !Number.isNaN(dt) ? chance(dice, dt) : null;
      return { r, P, dice, ch };
    });
    const best = Math.max(-1, ...rows.map((x) => (x.ch == null ? -1 : x.ch)));
    const body = rows.map(({ r, P, dice, ch }) => {
      const down = P.pv.cur <= 0, sel = ui.sel.has(r.slug);
      const res = (k, lb) => `<div class="eg-res"><span class="eg-l">${lb}</span><button class="eg-pm" data-act="pm" data-slug="${r.slug}" data-res="${k}" data-d="-1" aria-label="${lb} menos 1">−</button>
        <b>${P[k].cur}<small>/${P[k].max}</small></b><button class="eg-pm" data-act="pm" data-slug="${r.slug}" data-res="${k}" data-d="1" aria-label="${lb} mais 1">+</button>${bar(P[k], k)}
        ${P[k].cur === 0 ? `<span class="eg-dt" title="DT do próximo teste de ${k === 'pv' ? 'Vigor' : 'Disciplina'}">DT ${P[k].dt || 7}</span>` : ''}</div>`;
      return `<tr class="${sel ? 'sel' : ''}${down ? ' down' : ''}" style="${accentVars(P.theme)}">
        <td><input type="checkbox" data-act="sel" data-slug="${r.slug}"${sel ? ' checked' : ''} aria-label="Selecionar ${esc(P.name)}"></td>
        <td class="eg-who"><span class="eg-av">${P.portrait ? `<img src="${P.portrait}" alt="">` : IC.user}</span><a href="/ficha/${r.slug}" data-link>${esc(P.name || r.slug)}</a>${down ? '<span class="st st-down">Caído</span>' : ''}</td>
        <td>${res('pv', 'PV')}</td><td>${res('pd', 'PD')}</td>
        <td class="eg-sk${ch === best && ch >= 0 ? ' best' : ''}">${dice ? `<span class="eg-dice">d${dice[0]}+d${dice[1]}</span>${ch != null ? `<b>${Math.round(ch * 100)}%</b>` : ''}` : '—'}</td></tr>`;
    }).join('');
    return `<section class="card">
      <div class="eg-top">
        <label class="eg-f"><span class="lb">Perícia</span><select class="field sm" data-f="skill">${SKILLS.map(([n]) => `<option${n === ui.skill ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
        <label class="eg-f eg-dtf"><span class="lb">DT</span><input class="field sm free" data-f="dt" inputmode="numeric" value="${esc(ui.dt)}"></label>
        <p class="hint">Mostra o dado de cada um e a chance de passar. O melhor fica destacado.</p>
      </div>
      <div class="eg-scroll"><table class="eg-tab"><thead><tr><th><input type="checkbox" data-act="sel-all" aria-label="Selecionar todos"${ui.sel.size && ui.sel.size === pcs.length ? ' checked' : ''}></th><th>Personagem</th><th>PV</th><th>PD</th><th>${esc(ui.skill)}</th></tr></thead>
        <tbody>${body || '<tr><td colspan="5" class="hint">Nenhuma ficha ainda.</td></tr>'}</tbody></table></div>
      <div class="eg-mass">
        <span class="lb">${ui.sel.size ? `${ui.sel.size} selecionado${ui.sel.size > 1 ? 's' : ''}` : 'Ninguém selecionado: vale pra todos'}</span>
        <input class="field sm free" data-f="amt" inputmode="numeric" value="${esc(ui.amt)}" aria-label="Quantidade">
        <div class="seg"><button class="${ui.res === 'pv' ? 'on' : ''}" data-act="res" data-v="pv">PV</button><button class="${ui.res === 'pd' ? 'on' : ''}" data-act="res" data-v="pd">PD</button></div>
        <button class="btn sm" data-act="mass" data-d="-1">Dano</button><button class="btn sm" data-act="mass" data-d="1">Cura</button>
      </div></section>`;
  }

  function rolarView() {
    const pcOpts = pcs.map((r) => `<option value="${r.slug}"${r.slug === ui.srcPc ? ' selected' : ''}>${esc(pubOf(r).name || r.slug)}</option>`).join('');
    let src = '';
    if (ui.src === 'pc') {
      const r = pcs.find((x) => x.slug === ui.srcPc) || pcs[0]; if (r && !ui.srcPc) ui.srcPc = r.slug;
      const P = r && pubOf(r), dice = P && pcDice(P, ui.srcSkill);
      src = `<select class="field sm" data-f="srcPc">${pcOpts}</select>
        <select class="field sm" data-f="srcSkill">${SKILLS.map(([n]) => `<option${n === ui.srcSkill ? ' selected' : ''}>${n}</option>`).join('')}</select>
        ${dice ? `<span class="hint">${ATTR_N[skillOf(P, ui.srcSkill).a]} d${dice[0]} + perícia d${stepDie(dice[1], ui.passo)}</span>` : ''}`;
    } else src = `<label class="eg-f"><span class="lb">Atributo</span>${dsel('data-f="fa"', ui.fa)}</label><label class="eg-f"><span class="lb">Perícia</span>${dsel('data-f="fs"', ui.fs)}</label>`;
    const hist = ui.rolls.map((r) => `<li class="${r.crit || ''}"><span class="h-t">${esc(r.t)}<small>${r.ra != null ? `RA ${r.ra} · RB ${r.rb}` : ''}${r.fe ? ' · ' + esc(r.fe) : ''}</small></span>
      <span class="h-d">${(r.dice || []).map(face).join('')}${r.mod ? `<span class="h-mod">${r.mod > 0 ? '+' : '−'}${Math.abs(r.mod)}</span>` : ''}</span>
      <span class="h-s">${r.sum}</span>${critTag(r)}${r.dt != null ? `<span class="pf ${r.ok ? 'ok' : 'no'}">${r.ok ? 'passou' : 'falhou'} <small>DT ${r.dt}</small></span>` : ''}</li>`).join('');
    return `<div class="er-grid">
      <section class="card"><div class="sec-h"><span class="tag">Rolagem secreta</span><span class="hint">só você vê</span></div>
        <div class="seg er-src"><button class="${ui.src === 'pc' ? 'on' : ''}" data-act="src" data-v="pc">Personagem</button><button class="${ui.src === 'livre' ? 'on' : ''}" data-act="src" data-v="livre">Ameaça / livre</button></div>
        <div class="er-row">${src}</div>
        <div class="er-row">
          <label class="eg-f"><span class="lb">Dado bônus</span><select class="field sm" data-f="b1"><option value="0">—</option>${DIE_STEPS.map((d) => `<option value="${d}"${+ui.b1 === d ? ' selected' : ''}>+d${d}</option>`).join('')}</select></label>
          <label class="eg-f"><span class="lb">Dado bônus</span><select class="field sm" data-f="b2"><option value="0">—</option>${DIE_STEPS.map((d) => `<option value="${d}"${+ui.b2 === d ? ' selected' : ''}>+d${d}</option>`).join('')}</select></label>
          <label class="eg-f"><span class="lb">Passos</span><span class="stepper2"><button data-act="passo" data-d="-1" aria-label="Menos um passo">−</button><b>${ui.passo > 0 ? '+' : ''}${ui.passo}</b><button data-act="passo" data-d="1" aria-label="Mais um passo">+</button></span></label>
          <label class="eg-f eg-dtf"><span class="lb">DT</span><input class="field sm free" data-f="rdt" inputmode="numeric" value="${esc(ui.rdt)}"></label>
        </div>
        <button class="btn pri er-go" data-act="roll">${IC.die} Rolar escondido</button>
        <form class="exprf" data-form="expr"><input class="field free" data-f="expr" placeholder="ou digite: 2d6+3" value="${esc(ui.expr)}" autocomplete="off"><button class="btn" type="submit">Rolar</button></form>
      </section>
      <section class="card"><div class="sec-h"><span class="tag">Histórico</span>${ui.rolls.length ? '<button class="link" data-act="clear-rolls">limpar</button>' : ''}</div>
        <ul class="hist">${hist || '<li class="empty">Nenhuma rolagem ainda.</li>'}</ul></section></div>`;
  }

  function bestiarioView() {
    const e = ui.editBeast && beasts.find((b) => b.id === ui.editBeast);
    const form = (b) => `<form class="eb-form" data-form="beast" data-id="${b ? b.id : ''}">
        <div class="eb-img" data-act="beast-img" role="button" tabindex="0" title="Imagem (opcional)">${b && b.data.img ? `<img src="${b.data.img}" alt="">` : `${IC.plus}<span>Imagem</span>`}</div>
        <div class="eb-fs"><input class="field" name="name" placeholder="Nome da criatura" value="${esc(b ? b.data.name : '')}" required>
          <label class="eb-pv"><span class="lb">PV</span><input class="field sm" name="pv" inputmode="numeric" value="${esc(b ? b.data.pv : 10)}"></label>
          <textarea class="field" name="notes" rows="2" placeholder="Notas: como age, fraquezas, ataques…">${esc(b ? b.data.notes || '' : '')}</textarea>
          <div class="eb-btns"><button class="btn pri sm" type="submit">${b ? 'Salvar' : '+ Adicionar ao bestiário'}</button>${b ? '<button class="btn sm" type="button" data-act="beast-cancel">Cancelar</button>' : ''}</div></div></form>`;
    const list = beasts.map((b) => (e && e.id === b.id ? `<article class="eb-card editing">${form(b)}</article>` : `<article class="eb-card">
        <div class="eb-th">${b.data.img ? `<img src="${b.data.img}" alt="">` : IC.threat}</div>
        <div class="eb-b"><h3>${esc(b.data.name)}</h3><span class="eb-meta">PV ${esc(b.data.pv)}</span>${b.data.notes ? `<p>${esc(b.data.notes)}</p>` : ''}
          <div class="eb-btns"><button class="btn sm pri" data-act="beast-mesa" data-id="${b.id}">Colocar na Mesa</button><button class="btn sm" data-act="beast-edit" data-id="${b.id}">Editar</button>
          <button class="btn sm${ui.confirm === 'b:' + b.id ? ' armed' : ''}" data-act="beast-del" data-id="${b.id}">${ui.confirm === 'b:' + b.id ? 'Confirmar?' : 'Apagar'}</button></div></div></article>`)).join('');
    return `<section class="card"><div class="sec-h"><span class="tag">Nova criatura</span></div>${e ? '<p class="hint">Editando uma criatura abaixo.</p>' : form(null)}</section>
      <div class="eb-list">${list || '<p class="hint">Salve aqui as criaturas que você usa. "Colocar na Mesa" cria a ameaça (escondida) com PV cheio. Depois é só revelar na Mesa e colocar no Mapa.</p>'}</div>`;
  }

  function pistasView() {
    const e = ui.editClue && clues.find((c) => c.id === ui.editClue);
    const form = (c) => `<form class="eb-form" data-form="clue" data-id="${c ? c.id : ''}">
        <div class="eb-img" data-act="clue-img" role="button" tabindex="0" title="Imagem (opcional)">${c && c.data.thumb ? `<img src="${c.data.thumb}" alt="">` : `${IC.plus}<span>Imagem</span>`}</div>
        <div class="eb-fs"><input class="field" name="title" placeholder="Título (ex.: Carta rasgada)" value="${esc(c ? c.data.title : '')}" required>
          <textarea class="field" name="text" rows="3" placeholder="Texto da pista (opcional)">${esc(c ? c.data.text || '' : '')}</textarea>
          <div class="eb-btns"><button class="btn pri sm" type="submit">${c ? 'Salvar' : '+ Criar pista'}</button>${c ? '<button class="btn sm" type="button" data-act="clue-cancel">Cancelar</button>' : ''}</div></div></form>`;
    const list = clues.map((c) => {
      if (e && e.id === c.id) return `<article class="eb-card editing">${form(c)}</article>`;
      const onTv = tv.on && tv.id === c.id, sent = c.data.sent || [];
      return `<article class="eb-card${onTv ? ' live' : ''}"><div class="eb-th">${c.data.thumb ? `<img src="${c.data.thumb}" alt="">` : IC.eye}</div>
        <div class="eb-b"><h3>${esc(c.data.title)}${onTv ? ' <span class="chip on">na TV</span>' : ''}</h3>${c.data.text ? `<p>${esc(c.data.text)}</p>` : ''}
          ${sent.length ? `<span class="eb-meta">Enviada pra: ${sent.map((s) => esc((pcs.find((r) => r.slug === s) && pubOf(pcs.find((r) => r.slug === s)).name) || s)).join(', ')}</span>` : ''}
          <div class="eb-btns"><button class="btn sm${onTv ? '' : ' pri'}" data-act="clue-tv" data-id="${c.id}">${onTv ? 'Tirar da TV' : 'Mostrar na TV'}</button>
            <select class="field sm" data-f="send" data-id="${c.id}"><option value="">Enviar pra ficha…</option>${pcs.map((r) => `<option value="${r.slug}">${esc(pubOf(r).name || r.slug)}${sent.includes(r.slug) ? ' ✓' : ''}</option>`).join('')}<option value="*">Todos</option></select>
            <button class="btn sm" data-act="clue-edit" data-id="${c.id}">Editar</button>
            <button class="btn sm${ui.confirm === 'c:' + c.id ? ' armed' : ''}" data-act="clue-del" data-id="${c.id}">${ui.confirm === 'c:' + c.id ? 'Confirmar?' : 'Apagar'}</button></div></div></article>`;
    }).join('');
    return `${tv.on ? `<div class="mesa-bar on">${IC.eye}<span>A TV está mostrando <b>${esc(tv.title || 'uma pista')}</b>.</span><button class="link" data-act="tv-off">tirar da TV</button></div>` : ''}
      <section class="card"><div class="sec-h"><span class="tag">Nova pista</span></div>${e ? '<p class="hint">Editando uma pista abaixo.</p>' : form(null)}</section>
      <div class="eb-list">${list || '<p class="hint">Cartas, fotos, documentos… Prepare antes e mostre na hora: na TV (tela cheia) ou direto na ficha de um jogador (aparece na aba Investigação dele).</p>'}</div>`;
  }

  function roteiroView() {
    const d = plan.data, t = d.timer, el = t.acc + (t.running ? Date.now() - t.start : 0);
    const cenas = d.cenas.map((c, i) => `<article class="rt-c${c.done ? ' done' : ''}">
        <input type="checkbox" data-act="cena-done" data-id="${c.id}"${c.done ? ' checked' : ''} aria-label="Cena concluída">
        <div class="rt-b"><input class="inl rt-t" data-f="cena-t" data-id="${c.id}" value="${esc(c.t)}" placeholder="Cena ${i + 1}">
          <textarea class="grow rt-n" data-f="cena-n" data-id="${c.id}" rows="1" placeholder="Notas: o que acontece, pistas, ganchos…">${esc(c.notes || '')}</textarea></div>
        <div class="rt-ctl"><button data-act="cena-mv" data-id="${c.id}" data-d="-1" aria-label="Subir">↑</button><button data-act="cena-mv" data-id="${c.id}" data-d="1" aria-label="Descer">↓</button>
          <button data-act="cena-del" data-id="${c.id}" aria-label="Apagar cena">${ui.confirm === 'r:' + c.id ? '?' : '×'}</button></div></article>`).join('');
    const done = d.cenas.filter((c) => c.done).length;
    return `<section class="card rt-timer"><div class="sec-h"><span class="tag">Sessão</span></div>
        <div class="rt-clock"><b id="rt-time">${fmtTime(el)}</b>
          <button class="btn sm${t.running ? '' : ' pri'}" data-act="timer">${t.running ? 'Pausar' : (el ? 'Continuar' : 'Começar sessão')}</button>
          ${el ? `<button class="btn sm${ui.confirm === 'timer' ? ' armed' : ''}" data-act="timer-reset">${ui.confirm === 'timer' ? 'Zerar mesmo?' : 'Zerar'}</button>` : ''}</div></section>
      <section class="card"><div class="sec-h"><span class="tag">Roteiro</span><span class="hint">${d.cenas.length ? `${done}/${d.cenas.length} cenas` : ''}</span></div>
        <div class="rt-list">${cenas || '<p class="hint">Liste as cenas planejadas e marque conforme acontecem.</p>'}</div>
        <button class="btn sm" data-act="cena-add">+ Cena</button></section>`;
  }

  function tabelasView() {
    const ab = [+ui.calcA, +ui.calcS, +ui.calcB].filter(Boolean);
    const dts = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
    return `<div class="et-grid">
      <section class="card"><div class="sec-h"><span class="tag">Falha crítica</span><button class="btn sm" data-act="fumble">Rolar d8</button></div>
        <ol class="et-fum">${FUMBLE.map((t, i) => `<li class="${ui.fumble === i + 1 ? 'on' : ''}"><b>${i + 1}</b>${esc(t)}</li>`).join('')}</ol></section>
      <section class="card"><div class="sec-h"><span class="tag">Nomes de NPC</span><button class="btn sm" data-act="names">Gerar</button></div>
        <div class="et-names">${ui.names.map((n) => `<button class="chip" data-act="copy" data-v="${esc(n)}" title="Copiar">${esc(n)}</button>`).join('') || '<p class="hint">Toque em "Gerar". Clique num nome pra copiar.</p>'}</div></section>
      <section class="card"><div class="sec-h"><span class="tag">Chance de passar</span></div>
        <div class="er-row"><label class="eg-f"><span class="lb">Atributo</span>${dsel('data-f="calcA"', ui.calcA)}</label><label class="eg-f"><span class="lb">Perícia</span>${dsel('data-f="calcS"', ui.calcS)}</label>
          <label class="eg-f"><span class="lb">Bônus</span><select class="field sm dsel2" data-f="calcB"><option value="0">—</option>${DIE_STEPS.map((d) => `<option value="${d}"${+ui.calcB === d ? ' selected' : ''}>+d${d}</option>`).join('')}</select></label></div>
        <div class="et-ch">${dts.map((dt) => { const p = chance(ab, dt); return `<div class="et-c" style="--p:${p}"><span>DT ${dt}</span><b>${Math.round(p * 100)}%</b></div>`; }).join('')}</div>
        <p class="hint">Já conta crítico (passa sempre) e falha crítica (falha sempre).</p></section>
      <section class="card"><div class="sec-h"><span class="tag">DTs das regras</span><button class="qbtn" data-rules="testes" aria-label="Abrir regras">?</button></div>
        <table class="rtab"><tbody>
          <tr><td>Padrão</td><td><b>7</b>, quando nada diz outra coisa</td></tr>
          <tr><td>Recapitular</td><td>Intuição <b>DT 10</b></td></tr>
          <tr><td>Compartilhar</td><td>Pesquisa <b>DT 10</b> (ação livre)</td></tr>
          <tr><td>Alcançar arriscado</td><td>Acrobacia <b>DT +3</b></td></tr>
          <tr><td>Vários agressores</td><td>os extras fazem Luta <b>DT 7</b></td></tr>
          <tr><td>0 PV / 0 PD</td><td>Vigor / Disciplina <b>DT 7</b>, +3 por teste</td></tr>
          <tr><td>Destrancar</td><td>tentativas por rodada: Crime d4=1, d6=2, d8=3, d10=4, d12=5</td></tr>
        </tbody></table></section></div>`;
  }

  function render() {
    if (!master) {
      root.innerHTML = `<div class="locked-panel esc-lock"><span class="esc-ic">${IC.lock}</span><h2>Escudo do mestre</h2>
        <p class="hint">Painel do grupo, rolagens secretas, bestiário, pistas, roteiro e tabelas. Só com o PIN do mestre.</p>${pinForm('master', 'PIN do mestre', 'Entrar')}</div>`;
      status(); return;
    }
    const views = { grupo: grupoView, rolar: rolarView, bestiario: bestiarioView, pistas: pistasView, roteiro: roteiroView, tabelas: tabelasView };
    const ae = document.activeElement, fk = ae && ae.dataset && ae.dataset.f ? `[data-f="${ae.dataset.f}"]${ae.dataset.id ? `[data-id="${ae.dataset.id}"]` : ''}` : null;
    const selS = ae && ae.selectionStart, selE = ae && ae.selectionEnd;
    root.innerHTML = `<div class="escudo">
      <div class="esc-head"><span class="tag">Escudo do mestre</span>${error ? `<span class="hint err">${esc(error)}</span>` : ''}</div>
      <nav class="esc-tabs" role="tablist">${TABS.map(([k, l]) => `<button role="tab" class="${ui.tab === k ? 'on' : ''}" data-act="tab" data-k="${k}">${l}</button>`).join('')}</nav>
      <div class="esc-body">${views[ui.tab] ? views[ui.tab]() : ''}</div></div>`;
    if (fk) { const el = root.querySelector(fk); if (el) { el.focus(); try { if (selS != null) el.setSelectionRange(selS, selE); } catch (e) { /* ok */ } } }
    root.querySelectorAll('textarea.grow').forEach(autosize);
    status();
  }
  function autosize(t) { t.style.height = 'auto'; t.style.height = t.scrollHeight + 'px'; }

  // ---------------- ações ----------------
  function setRes(r, k, v) {
    const P = normPublic(r.data), from = P[k].cur;
    P[k].cur = Math.max(0, Math.min(P[k].max, v));
    if (from === 0 && P[k].cur > 0) P[k].dt = 7;
    r.data = P; savePc(r);
  }
  function doRoll() {
    let types, t;
    if (ui.src === 'pc') {
      const r = pcs.find((x) => x.slug === ui.srcPc); if (!r) return;
      const P = pubOf(r), dice = pcDice(P, ui.srcSkill); if (!dice) return;
      types = [stepDie(dice[1], ui.passo), dice[0]]; t = `${P.name}: ${ui.srcSkill}`;
    } else { types = [stepDie(+ui.fs, ui.passo), +ui.fa]; t = `Livre d${ui.fa}+d${stepDie(+ui.fs, ui.passo)}`; }
    if (ui.passo) t += ` ${ui.passo > 0 ? '▲' : '▼'}${Math.abs(ui.passo)}`;
    types.push(+ui.b1, +ui.b2);
    const dt = ui.rdt === '' ? null : parseInt(ui.rdt, 10);
    const r = rollTest(types, dt); r.t = t;
    pushRoll(r);
  }
  function pushRoll(r) {
    ui.rolls.unshift(r); ui.rolls = ui.rolls.slice(0, 30); lsSet('rolls', ui.rolls);
    render();
    const li = root.querySelector('.hist li'); if (li) li.classList.add('new');
  }
  async function imgFor(kind) {
    const f = await pickFile('image/*'); if (!f) return null;
    try {
      if (kind === 'beast') return { img: await resizeImage(f, 360, 0.8) };
      return { img: await resizeImage(f, 1400, 0.82), thumb: await resizeImage(f, 900, 0.72) };
    } catch (e) { say(e.message, true); return null; }
  }
  let draftImg = null; // imagem escolhida no formulário de criação
  async function sendClue(c, slug) {
    const targets = slug === '*' ? pcs.map((r) => r.slug) : [slug];
    let ok = 0;
    for (const s of targets) {
      try {
        await store.inboxAdd(master, s, c.id, { title: c.data.title, text: c.data.text || '', img: c.data.thumb || null });
        ok++; c.data.sent = [...new Set([...(c.data.sent || []), s])];
      } catch (e) { say(e.code === 'desconhecido' ? 'Falta rodar o arquivo supabase/escudo.sql no Supabase.' : `${msgOf(e)} (${s})`, true); }
    }
    saveItem('pista', c, 0); render();
    if (ok) say(ok > 1 ? `Pista enviada pra ${ok} fichas.` : 'Pista enviada. Aparece na aba Investigação da ficha.');
  }

  async function onClick(e) {
    const b = e.target.closest('[data-act]'); if (!b || !root.contains(b)) return;
    const d = b.dataset;
    if (!['beast-del', 'clue-del', 'cena-del', 'timer-reset'].includes(d.act)) ui.confirm = null;
    switch (d.act) {
      case 'tab': ui.tab = d.k; ssSet('tab', d.k); render(); break;
      // grupo
      case 'sel': if (b.checked) ui.sel.add(d.slug); else ui.sel.delete(d.slug); render(); break;
      case 'sel-all': ui.sel = b.checked ? new Set(pcs.map((r) => r.slug)) : new Set(); render(); break;
      case 'pm': { const r = pcs.find((x) => x.slug === d.slug); if (r) { setRes(r, d.res, normPublic(r.data)[d.res].cur + (+d.d)); render(); } break; }
      case 'res': ui.res = d.v; render(); break;
      case 'mass': {
        const n = Math.max(0, parseInt(ui.amt, 10) || 0); if (!n) return;
        const targets = pcs.filter((r) => !ui.sel.size || ui.sel.has(r.slug));
        targets.forEach((r) => setRes(r, ui.res, normPublic(r.data)[ui.res].cur + n * (+d.d)));
        say(`${+d.d < 0 ? 'Dano' : 'Cura'} de ${n} ${ui.res.toUpperCase()} em ${targets.length} personagem${targets.length > 1 ? 's' : ''}.`);
        render(); break;
      }
      // rolagens
      case 'src': ui.src = d.v; ssSet('src', d.v); render(); break;
      case 'passo': ui.passo = Math.max(-4, Math.min(4, ui.passo + (+d.d))); render(); break;
      case 'roll': doRoll(); break;
      case 'clear-rolls': ui.rolls = []; lsSet('rolls', []); render(); break;
      // bestiário
      case 'beast-img': { const im = await imgFor('beast'); if (!im) return; const form = b.closest('form'); if (form.dataset.id) { const x = beasts.find((y) => y.id === form.dataset.id); x.data.img = im.img; } else draftImg = im; b.innerHTML = `<img src="${im.img}" alt="">`; break; }
      case 'beast-edit': ui.editBeast = d.id; render(); break;
      case 'beast-cancel': ui.editBeast = null; await loadAll(); render(); break;
      case 'beast-del':
        if (ui.confirm !== 'b:' + d.id) { ui.confirm = 'b:' + d.id; render(); return; }
        beasts = beasts.filter((x) => x.id !== d.id); ui.confirm = null; store.delItem(master, 'bestiario', d.id).catch((err) => say(msgOf(err), true)); render(); break;
      case 'beast-mesa': {
        const x = beasts.find((y) => y.id === d.id); if (!x) return;
        const pv = Math.max(1, parseInt(x.data.pv, 10) || 10);
        const sort = npcs.reduce((m, n) => Math.max(m, n.sort || 0), 0) + 1;
        const n = { id: 'npc-' + uid(), visible: false, sort, data: { name: x.data.name, status: 'Ileso' },
          secret: { name: x.data.name, pv: { cur: pv, max: pv }, showHp: false, notes: x.data.notes || '', img: x.data.img || null } };
        try { await store.saveNpc(master, n); npcs.push(n); say(`${x.data.name} está na Mesa (escondida).`); } catch (err) { say(msgOf(err), true); }
        break;
      }
      // pistas
      case 'clue-img': { const im = await imgFor('clue'); if (!im) return; const form = b.closest('form'); if (form.dataset.id) { const x = clues.find((y) => y.id === form.dataset.id); Object.assign(x.data, im); } else draftImg = im; b.innerHTML = `<img src="${im.thumb}" alt="">`; break; }
      case 'clue-edit': ui.editClue = d.id; render(); break;
      case 'clue-cancel': ui.editClue = null; await loadAll(); render(); break;
      case 'clue-del':
        if (ui.confirm !== 'c:' + d.id) { ui.confirm = 'c:' + d.id; render(); return; }
        clues = clues.filter((x) => x.id !== d.id); ui.confirm = null; store.delItem(master, 'pista', d.id).catch((err) => say(msgOf(err), true));
        if (tv.on && tv.id === d.id) { tv = { on: false }; store.setTvShow(master, tv).catch(() => {}); }
        render(); break;
      case 'clue-tv': {
        const c = clues.find((y) => y.id === d.id); if (!c) return;
        tv = tv.on && tv.id === c.id ? { on: false } : { on: true, id: c.id, title: c.data.title, text: c.data.text || '', img: c.data.img || null, at: Date.now() };
        try { await store.setTvShow(master, tv); say(tv.on ? 'Pista na TV.' : 'Pista tirada da TV.'); } catch (err) { say(msgOf(err), true); }
        render(); break;
      }
      case 'tv-off': tv = { on: false }; store.setTvShow(master, tv).catch((err) => say(msgOf(err), true)); render(); break;
      // roteiro
      case 'timer': { const t = plan.data.timer; if (t.running) { t.acc += Date.now() - t.start; t.running = false; } else { t.start = Date.now(); t.running = true; } saveItem('roteiro', plan, 0); render(); break; }
      case 'timer-reset':
        if (ui.confirm !== 'timer') { ui.confirm = 'timer'; render(); return; }
        ui.confirm = null; plan.data.timer = { running: false, start: 0, acc: 0 }; saveItem('roteiro', plan, 0); render(); break;
      case 'cena-add': { const id = uid(); plan.data.cenas.push({ id, t: '', notes: '', done: false }); saveItem('roteiro', plan); render(); const el = root.querySelector(`[data-f="cena-t"][data-id="${id}"]`); if (el) el.focus(); break; }
      case 'cena-done': { const c = plan.data.cenas.find((x) => x.id === d.id); if (c) { c.done = b.checked; saveItem('roteiro', plan, 0); render(); } break; }
      case 'cena-mv': { const a = plan.data.cenas, i = a.findIndex((x) => x.id === d.id), j = i + (+d.d); if (j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; saveItem('roteiro', plan); render(); break; }
      case 'cena-del':
        if (ui.confirm !== 'r:' + d.id) { ui.confirm = 'r:' + d.id; render(); return; }
        ui.confirm = null; plan.data.cenas = plan.data.cenas.filter((x) => x.id !== d.id); saveItem('roteiro', plan, 0); render(); break;
      // tabelas
      case 'fumble': ui.fumble = rnd(8); render(); break;
      case 'names': ui.names = Array.from({ length: 6 }, () => `${pick(NOMES)} ${pick(SOBRENOMES)}`); render(); break;
      case 'copy': try { await navigator.clipboard.writeText(d.v); say('Copiado: ' + d.v); } catch (err) { say(d.v); } break;
      default: break;
    }
  }
  function onInput(e) {
    const t = e.target, f = t.dataset.f; if (!f) return;
    if (t.tagName === 'TEXTAREA' && t.classList.contains('grow')) autosize(t);
    if (f === 'dt') { ui.dt = t.value; ssSet('dt', t.value); render(); }
    else if (f === 'amt') ui.amt = t.value;
    else if (f === 'rdt') ui.rdt = t.value;
    else if (f === 'expr') ui.expr = t.value;
    else if (f === 'cena-t' || f === 'cena-n') { const c = plan.data.cenas.find((x) => x.id === t.dataset.id); if (c) { c[f === 'cena-t' ? 't' : 'notes'] = t.value; saveItem('roteiro', plan, 700); } }
  }
  function onChange(e) {
    const t = e.target, f = t.dataset.f; if (!f) return;
    if (f === 'skill') { ui.skill = t.value; ssSet('skill', t.value); render(); }
    else if (f === 'srcPc') { ui.srcPc = t.value; ssSet('srcPc', t.value); render(); }
    else if (f === 'srcSkill') { ui.srcSkill = t.value; ssSet('srcSkill', t.value); render(); }
    else if (['fa', 'fs', 'b1', 'b2', 'calcA', 'calcS', 'calcB'].includes(f)) { ui[f] = +t.value; render(); }
    else if (f === 'send' && t.value) { const c = clues.find((y) => y.id === t.dataset.id); if (c) sendClue(c, t.value); t.value = ''; }
  }
  async function onSubmit(e) {
    const f = e.target;
    if (f.matches('form[data-pinform="master"]')) {
      e.preventDefault();
      const p = f.querySelector('input.pin').value.trim(), errEl = f.querySelector('.pin-err');
      if (!p) return;
      try { if (await store.checkMaster(p)) { master = p; auth.setMaster(p); say('Modo mestre ativado.'); await loadAll(); render(); } else errEl.textContent = 'PIN incorreto.'; }
      catch (err) { errEl.textContent = msgOf(err); }
      return;
    }
    if (f.matches('form[data-form="expr"]')) {
      e.preventDefault();
      const r = rollExpression(ui.expr, rnd); if (!r) { say('Expressão inválida. Ex.: 2d6+3', true); return; }
      pushRoll({ t: r.text, dice: r.dice.map((x) => ({ d: x.d, v: x.v })), mod: r.mod, sum: r.sum });
      return;
    }
    if (f.matches('form[data-form="beast"]') || f.matches('form[data-form="clue"]')) {
      e.preventDefault();
      const fd = new FormData(f), isB = f.dataset.form === 'beast', kind = isB ? 'bestiario' : 'pista', list = isB ? beasts : clues;
      let it = f.dataset.id && list.find((x) => x.id === f.dataset.id);
      if (!it) { it = { id: (isB ? 'b' : 'c') + uid(), sort: list.reduce((m, x) => Math.max(m, x.sort || 0), 0) + 1, data: {} }; list.push(it); if (draftImg) Object.assign(it.data, draftImg); draftImg = null; }
      if (isB) Object.assign(it.data, { name: String(fd.get('name') || '').trim() || 'Criatura', pv: Math.max(1, parseInt(fd.get('pv'), 10) || 10), notes: String(fd.get('notes') || '') });
      else Object.assign(it.data, { title: String(fd.get('title') || '').trim() || 'Pista', text: String(fd.get('text') || '') });
      if (isB) ui.editBeast = null; else ui.editClue = null;
      saveItem(kind, it, 0); render(); say(isB ? 'Criatura salva no bestiário.' : 'Pista salva.');
    }
  }
  function onKey(e) {
    if (e.key === 'Enter' && e.target.dataset && e.target.dataset.f === 'rdt') { e.preventDefault(); doRoll(); }
  }

  // ---------------- início + tempo real ----------------
  root.innerHTML = '<div class="loading">Abrindo o escudo…</div>';
  await loadAll(); render();
  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);
  root.addEventListener('submit', onSubmit);
  root.addEventListener('keydown', onKey);
  tick = setInterval(() => {
    const el = root.querySelector('#rt-time'); if (!el || !plan) return;
    const t = plan.data.timer; el.textContent = fmtTime(t.acc + (t.running ? Date.now() - t.start : 0));
  }, 1000);
  let tt = null;
  const refresh = () => { clearTimeout(tt); tt = setTimeout(async () => {
    if (ui.tab !== 'grupo' && ui.tab !== 'rolar') { await loadPcs(); return; }
    const ae = document.activeElement; if (ae && root.contains(ae) && /INPUT|TEXTAREA|SELECT/.test(ae.tagName) && ae.type !== 'checkbox') { await loadPcs(); return; }
    await loadPcs(); render();
  }, 300); };
  const unsub = store.subscribe(null, refresh);

  return () => { unsub(); clearInterval(tick); clearTimeout(tt); pending.forEach((x) => clearTimeout(x)); pendingFns.forEach((fn) => fn().catch(() => {})); };
}
