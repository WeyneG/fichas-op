// Camada de dados. Mesma interface para os dois modos:
//   - "cloud": Supabase (sincroniza entre aparelhos, tempo real)
//   - "local": só no navegador (quando config.js está vazio)

import { CONFIG } from './config.js';

const LOCAL_KEY = 'op2:local-db';
const LOCAL_MESA = 'op2:local-mesa';
const LOCAL_MAP = 'op2:local-mapa';
const LOCAL_ESC = 'op2:local-escudo';
const LOCAL_MASTER_PIN = '1234';

function err(code, msg) { const e = new Error(msg || code); e.code = code; return e; }

function mapError(e) {
  const m = String((e && (e.message || e.details || e.hint)) || e || '');
  for (const c of ['pin_invalido', 'pin_formato', 'slug_em_uso', 'slug_invalido', 'nao_encontrado', 'muito_grande']) {
    if (m.includes(c)) return err(c, m);
  }
  if (/fetch|network|Failed to fetch|NetworkError|timeout/i.test(m)) return err('offline', m);
  return err('desconhecido', m);
}

export const MESSAGES = {
  pin_invalido: 'PIN incorreto.',
  pin_formato: 'O PIN precisa ter de 4 a 8 números.',
  slug_em_uso: 'Já existe um personagem com esse endereço.',
  slug_invalido: 'Nome inválido para o endereço da ficha.',
  nao_encontrado: 'Ficha não encontrada.',
  muito_grande: 'A ficha ficou grande demais (provavelmente a imagem). Tente um retrato menor.',
  offline: 'Sem conexão com o servidor.',
  desconhecido: 'Algo deu errado.',
};
export const msgOf = (e) => MESSAGES[e && e.code] || MESSAGES.desconhecido;

// ---------------------------------------------------------------------
// Modo nuvem (Supabase)
// ---------------------------------------------------------------------
async function cloudStore() {
  const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
  const sb = createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const rpc = async (fn, args) => {
    const { data, error } = await sb.rpc(fn, args);
    if (error) throw mapError(error);
    return data;
  };
  const sel = 'slug,data,updated_at,created_at';
  return {
    mode: 'cloud',
    async list() {
      const { data, error } = await sb.from('characters').select(sel).order('created_at', { ascending: true });
      if (error) throw mapError(error);
      return data || [];
    },
    async get(slug) {
      const { data, error } = await sb.from('characters').select(sel).eq('slug', slug).maybeSingle();
      if (error) throw mapError(error);
      return data;
    },
    create: (slug, pin, pub, priv) => rpc('create_character', { p_slug: slug, p_pin: pin, p_data: pub, p_private: priv }),
    checkPin: (slug, pin) => rpc('check_pin', { p_slug: slug, p_pin: pin }),
    checkMaster: (pin) => rpc('check_master', { p_pin: pin }),
    savePublic: (slug, pin, data) => rpc('save_character', { p_slug: slug, p_pin: pin, p_data: data }),
    getPrivate: (slug, pin) => rpc('get_private', { p_slug: slug, p_pin: pin }),
    savePrivate: (slug, pin, data) => rpc('save_private', { p_slug: slug, p_pin: pin, p_data: data }),
    changePin: (slug, pin, newPin) => rpc('change_pin', { p_slug: slug, p_pin: pin, p_new_pin: newPin }),
    remove: (slug, pin) => rpc('delete_character', { p_slug: slug, p_pin: pin }),
    // ---- mesa: combate e NPCs ----
    async getEncounter() {
      const { data, error } = await sb.from('encounter').select('data').eq('id', 1).maybeSingle();
      if (error) throw mapError(error);
      return (data && data.data) || { active: false };
    },
    async listNpcs() {
      const { data, error } = await sb.from('npcs').select('id,sort,data').order('sort', { ascending: true });
      if (error) throw mapError(error);
      return data || [];
    },
    masterData: (pin) => rpc('master_data', { p_pin: pin }),
    saveNpc: (pin, n) => rpc('save_npc', { p_pin: pin, p_id: n.id, p_visible: !!n.visible, p_sort: n.sort || 0, p_data: n.data, p_secret: n.secret }),
    deleteNpc: (pin, id) => rpc('delete_npc', { p_pin: pin, p_id: id }),
    saveEncounter: (pin, pub, secret) => rpc('save_encounter', { p_pin: pin, p_data: pub, p_secret: secret }),
    subscribeMesa(cb) {
      const ch = sb.channel('mesa-' + Math.random().toString(36).slice(2, 6))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'npcs' }, () => cb())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'encounter' }, () => cb())
        .subscribe();
      return () => { try { sb.removeChannel(ch); } catch (e) { /* ok */ } };
    },
    // ---- mapa ----
    async getMapState() {
      const { data, error } = await sb.from('map_state').select('pub').eq('id', 1).maybeSingle();
      if (error) throw mapError(error);
      return (data && data.pub) || { active: null };
    },
    async listMapTokens(mapId) {
      const { data, error } = await sb.from('map_tokens').select('id,x,y').eq('map_id', mapId);
      if (error) throw mapError(error);
      return data || [];
    },
    async getMapImage(id) {
      const { data, error } = await sb.from('map_images').select('img').eq('id', id).maybeSingle();
      if (error) throw mapError(error);
      return (data && data.img) || null;
    },
    mapMaster: (pin) => rpc('map_master', { p_pin: pin }),
    saveMap: (pin, doc, pub) => rpc('map_save', { p_pin: pin, p_doc: doc, p_pub: pub }),
    saveMapImage: (pin, id, img) => rpc('map_image_save', { p_pin: pin, p_id: id, p_img: img }),
    deleteMap: (pin, id) => rpc('map_delete', { p_pin: pin, p_id: id }),
    setMapToken: (pin, mapId, t) => rpc('map_token_set', { p_pin: pin, p_map: mapId, p_id: t.id, p_x: t.x, p_y: t.y, p_hidden: !!t.hidden }),
    delMapToken: (pin, mapId, id) => rpc('map_token_del', { p_pin: pin, p_map: mapId, p_id: id }),
    moveMyToken: (slug, pin, mapId, x, y) => rpc('map_token_move', { p_slug: slug, p_pin: pin, p_map: mapId, p_x: x, p_y: y }),
    // ---- escudo do mestre ----
    listItems: (pin, kind) => rpc('master_items_list', { p_pin: pin, p_kind: kind }),
    saveItem: (pin, kind, it) => rpc('master_item_save', { p_pin: pin, p_kind: kind, p_id: it.id, p_sort: it.sort || 0, p_data: it.data }),
    delItem: (pin, kind, id) => rpc('master_item_del', { p_pin: pin, p_kind: kind, p_id: id }),
    async getTvShow() {
      const { data, error } = await sb.from('tv_show').select('data').eq('id', 1).maybeSingle();
      if (error) throw mapError(error);
      return (data && data.data) || { on: false };
    },
    setTvShow: (pin, data) => rpc('tv_show_set', { p_pin: pin, p_data: data }),
    inboxList: (slug, pin) => rpc('inbox_list', { p_slug: slug, p_pin: pin }),
    inboxAdd: (pin, slug, id, data) => rpc('inbox_add', { p_pin: pin, p_slug: slug, p_id: id, p_data: data }),
    inboxDel: (slug, pin, id) => rpc('inbox_del', { p_slug: slug, p_pin: pin, p_id: id }),
    subscribeTv(cb) {
      const ch = sb.channel('tvshow-' + Math.random().toString(36).slice(2, 6))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'tv_show' }, () => cb())
        .subscribe();
      return () => { try { sb.removeChannel(ch); } catch (e) { /* ok */ } };
    },
    subscribeMap(cb) {
      const ch = sb.channel('mapa-' + Math.random().toString(36).slice(2, 6))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'map_state' }, () => cb('state'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'map_tokens' }, (p) => cb('tokens', p))
        .subscribe();
      return () => { try { sb.removeChannel(ch); } catch (e) { /* ok */ } };
    },
    // cb({type:'upsert'|'delete', row})
    subscribe(slug, cb) {
      const opts = { event: '*', schema: 'public', table: 'characters' };
      if (slug) opts.filter = 'slug=eq.' + slug;
      const ch = sb.channel('fichas-' + (slug || 'todas') + '-' + Math.random().toString(36).slice(2, 6))
        .on('postgres_changes', opts, (p) => {
          if (p.eventType === 'DELETE') cb({ type: 'delete', row: p.old });
          else cb({ type: 'upsert', row: p.new });
        })
        .subscribe();
      return () => { try { sb.removeChannel(ch); } catch (e) { /* ok */ } };
    },
  };
}

// ---------------------------------------------------------------------
// Modo local (localStorage)
// ---------------------------------------------------------------------
function localStore() {
  const read = () => { try { return JSON.parse(localStorage.getItem(LOCAL_KEY) || '{}') || {}; } catch (e) { return {}; } };
  const write = (db) => {
    try { localStorage.setItem(LOCAL_KEY, JSON.stringify(db)); }
    catch (e) { throw err('muito_grande'); }
    listeners.forEach((l) => l());
  };
  const listeners = new Set();
  const mesaListeners = new Set();
  const mapListeners = new Set();
  const readMap = () => {
    let m; try { m = JSON.parse(localStorage.getItem(LOCAL_MAP) || '{}') || {}; } catch (e) { m = {}; }
    m.doc = m.doc || { active: null, maps: {} }; m.pub = m.pub || { active: null }; m.imgs = m.imgs || {}; m.tokens = m.tokens || {};
    return m;
  };
  const writeMap = (m, what = 'state') => {
    try { localStorage.setItem(LOCAL_MAP, JSON.stringify(m)); } catch (e) { throw err('muito_grande'); }
    mapListeners.forEach((l) => l(what));
  };
  const escListeners = new Set();
  const readEsc = () => { let m; try { m = JSON.parse(localStorage.getItem(LOCAL_ESC) || '{}') || {}; } catch (e) { m = {}; } m.items = m.items || {}; m.tv = m.tv || { on: false }; return m; };
  const writeEsc = (m) => { try { localStorage.setItem(LOCAL_ESC, JSON.stringify(m)); } catch (e) { throw err('muito_grande'); } escListeners.forEach((l) => l()); };
  const isM = (pin) => { if (pin !== LOCAL_MASTER_PIN) throw err('pin_invalido'); };
  window.addEventListener('storage', (e) => {
    if (e.key === LOCAL_KEY) listeners.forEach((l) => l());
    if (e.key === LOCAL_MESA) mesaListeners.forEach((l) => l());
    if (e.key === LOCAL_MAP) mapListeners.forEach((l) => l('state'));
    if (e.key === LOCAL_ESC) escListeners.forEach((l) => l());
  });
  const readMesa = () => {
    let m; try { m = JSON.parse(localStorage.getItem(LOCAL_MESA) || '{}') || {}; } catch (e) { m = {}; }
    m.npcs = m.npcs || {}; m.enc = m.enc || {}; return m;
  };
  const writeMesa = (m) => {
    try { localStorage.setItem(LOCAL_MESA, JSON.stringify(m)); } catch (e) { throw err('muito_grande'); }
    mesaListeners.forEach((l) => l());
  };
  const role = (db, slug, pin) => {
    if (!pin) return null;
    if (pin === LOCAL_MASTER_PIN) return 'master';
    if (slug && db[slug] && db[slug].pin === pin) return 'owner';
    return null;
  };
  const row = (slug, c) => ({ slug, data: c.data, updated_at: c.updated_at, created_at: c.created_at });
  const need = (db, slug, pin) => {
    if (!db[slug]) throw err('nao_encontrado');
    if (!role(db, slug, pin)) throw err('pin_invalido');
  };
  return {
    mode: 'local',
    localMasterPin: LOCAL_MASTER_PIN,
    async list() {
      const db = read();
      return Object.keys(db).map((s) => row(s, db[s])).sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
    },
    async get(slug) { const db = read(); return db[slug] ? row(slug, db[slug]) : null; },
    async create(slug, pin, pub, priv) {
      if (!/^[0-9]{4,8}$/.test(pin || '')) throw err('pin_formato');
      const db = read();
      if (db[slug]) throw err('slug_em_uso');
      const now = new Date().toISOString();
      db[slug] = { data: pub, priv, pin, created_at: now, updated_at: now };
      write(db); return slug;
    },
    async checkPin(slug, pin) { return role(read(), slug, pin); },
    async checkMaster(pin) { return pin === LOCAL_MASTER_PIN; },
    async savePublic(slug, pin, data) {
      const db = read(); need(db, slug, pin);
      db[slug].data = data; db[slug].updated_at = new Date().toISOString(); write(db);
      return db[slug].updated_at;
    },
    async getPrivate(slug, pin) { const db = read(); need(db, slug, pin); return db[slug].priv || {}; },
    async savePrivate(slug, pin, data) { const db = read(); need(db, slug, pin); db[slug].priv = data; write(db); },
    async changePin(slug, pin, newPin) {
      if (!/^[0-9]{4,8}$/.test(newPin || '')) throw err('pin_formato');
      const db = read(); need(db, slug, pin); db[slug].pin = newPin; write(db);
    },
    async remove(slug, pin) { const db = read(); need(db, slug, pin); delete db[slug]; write(db); },
    // ---- mesa: combate e NPCs ----
    async getEncounter() { return readMesa().enc.pub || { active: false }; },
    async listNpcs() {
      const m = readMesa();
      return Object.entries(m.npcs).filter(([, n]) => n.visible).map(([id, n]) => ({ id, sort: n.sort, data: n.data })).sort((a, b) => a.sort - b.sort);
    },
    async masterData(pin) {
      if (pin !== LOCAL_MASTER_PIN) throw err('pin_invalido');
      const m = readMesa();
      return { npcs: Object.entries(m.npcs).map(([id, n]) => ({ id, ...n })).sort((a, b) => a.sort - b.sort), encounter: m.enc.secret || { active: false } };
    },
    async saveNpc(pin, n) {
      if (pin !== LOCAL_MASTER_PIN) throw err('pin_invalido');
      const m = readMesa(); m.npcs[n.id] = { visible: !!n.visible, sort: n.sort || 0, data: n.data, secret: n.secret }; writeMesa(m);
    },
    async deleteNpc(pin, id) { if (pin !== LOCAL_MASTER_PIN) throw err('pin_invalido'); const m = readMesa(); delete m.npcs[id]; writeMesa(m); },
    async saveEncounter(pin, pub, secret) { if (pin !== LOCAL_MASTER_PIN) throw err('pin_invalido'); const m = readMesa(); m.enc = { pub, secret }; writeMesa(m); },
    subscribeMesa(cb) { mesaListeners.add(cb); return () => mesaListeners.delete(cb); },
    // ---- mapa ----
    async getMapState() { return readMap().pub; },
    async listMapTokens(mapId) { return Object.entries(readMap().tokens[mapId] || {}).filter(([, t]) => !t.hidden).map(([id, t]) => ({ id, x: t.x, y: t.y })); },
    async getMapImage(id) { return readMap().imgs[id] || null; },
    async mapMaster(pin) {
      isM(pin); const m = readMap();
      const tokens = []; Object.entries(m.tokens).forEach(([map_id, ts]) => Object.entries(ts).forEach(([id, t]) => tokens.push({ map_id, id, ...t })));
      return { doc: m.doc, tokens };
    },
    async saveMap(pin, doc, pub) { isM(pin); const m = readMap(); m.doc = doc; m.pub = pub; writeMap(m); },
    async saveMapImage(pin, id, img) { isM(pin); const m = readMap(); m.imgs[id] = img; writeMap(m); },
    async deleteMap(pin, id) { isM(pin); const m = readMap(); delete m.imgs[id]; delete m.tokens[id]; writeMap(m, 'tokens'); },
    async setMapToken(pin, mapId, t) { isM(pin); const m = readMap(); (m.tokens[mapId] = m.tokens[mapId] || {})[t.id] = { x: t.x, y: t.y, hidden: !!t.hidden }; writeMap(m, 'tokens'); },
    async delMapToken(pin, mapId, id) { isM(pin); const m = readMap(); if (m.tokens[mapId]) delete m.tokens[mapId][id]; writeMap(m, 'tokens'); },
    async moveMyToken(slug, pin, mapId, x, y) {
      if (!role(read(), slug, pin)) throw err('pin_invalido');
      const m = readMap(), t = (m.tokens[mapId] || {})['pc:' + slug];
      if (t && !t.hidden) { t.x = x; t.y = y; writeMap(m, 'tokens'); }
    },
    subscribeMap(cb) { mapListeners.add(cb); return () => mapListeners.delete(cb); },
    // ---- escudo do mestre ----
    async listItems(pin, kind) { isM(pin); return Object.entries(readEsc().items[kind] || {}).map(([id, v]) => ({ id, sort: v.sort || 0, data: v.data })).sort((a, b) => a.sort - b.sort); },
    async saveItem(pin, kind, it) { isM(pin); const m = readEsc(); (m.items[kind] = m.items[kind] || {})[it.id] = { sort: it.sort || 0, data: it.data }; writeEsc(m); },
    async delItem(pin, kind, id) { isM(pin); const m = readEsc(); if (m.items[kind]) delete m.items[kind][id]; writeEsc(m); },
    async getTvShow() { return readEsc().tv; },
    async setTvShow(pin, data) { isM(pin); const m = readEsc(); m.tv = data; writeEsc(m); },
    async inboxList(slug, pin) {
      if (!role(read(), slug, pin)) throw err('pin_invalido');
      return Object.entries((readEsc().inbox || {})[slug] || {}).map(([id, v]) => ({ id, data: v.data, at: v.at })).sort((a, b) => (a.at < b.at ? 1 : -1));
    },
    async inboxAdd(pin, slug, id, data) { isM(pin); const m = readEsc(); m.inbox = m.inbox || {}; (m.inbox[slug] = m.inbox[slug] || {})[id] = { data, at: new Date().toISOString() }; writeEsc(m); },
    async inboxDel(slug, pin, id) { if (!role(read(), slug, pin)) throw err('pin_invalido'); const m = readEsc(); if (m.inbox && m.inbox[slug]) delete m.inbox[slug][id]; writeEsc(m); },
    subscribeTv(cb) { escListeners.add(cb); return () => escListeners.delete(cb); },
    subscribe(slug, cb) {
      let last = JSON.stringify(read()[slug] || null);
      const fn = () => {
        const db = read();
        if (slug) {
          const now = JSON.stringify(db[slug] || null);
          if (now === last) return; last = now;
          if (!db[slug]) cb({ type: 'delete', row: { slug } }); else cb({ type: 'upsert', row: row(slug, db[slug]) });
        } else cb({ type: 'refresh' });
      };
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

let storePromise = null;
export function getStore() {
  if (!storePromise) {
    storePromise = (CONFIG.SUPABASE_URL && CONFIG.SUPABASE_ANON_KEY)
      ? cloudStore().catch((e) => { console.error('Falha ao carregar Supabase', e); return localStore(); })
      : Promise.resolve(localStore());
  }
  return storePromise;
}

// ---------------------------------------------------------------------
// PINs lembrados neste aparelho
// ---------------------------------------------------------------------
export const auth = {
  get(slug) { try { return localStorage.getItem('op2:pin:' + slug) || ''; } catch (e) { return ''; } },
  set(slug, pin) { try { localStorage.setItem('op2:pin:' + slug, pin); } catch (e) { /* ok */ } },
  clear(slug) { try { localStorage.removeItem('op2:pin:' + slug); } catch (e) { /* ok */ } },
  master() { try { return localStorage.getItem('op2:master') || ''; } catch (e) { return ''; } },
  setMaster(pin) { try { localStorage.setItem('op2:master', pin); } catch (e) { /* ok */ } },
  clearMaster() { try { localStorage.removeItem('op2:master'); } catch (e) { /* ok */ } },
};
