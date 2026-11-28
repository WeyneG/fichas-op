// Regras de teste do Playtest Alpha v1.1 (usadas pelo Escudo do mestre):
// soma dos dados (máx. 4 rolados, só os 3 maiores somam); crítico = 2+ dados iguais com valor >= 6;
// falha crítica = todos os dados em 1; RA/RB = maior e menor dado.
import { rnd } from './ui.js';

export const DIE_STEPS = [4, 6, 8, 10, 12];
export const FUMBLE = ['Vexame: descreva a ação do jeito mais vergonhoso.', 'Machucado: Físico −1 passo até o fim da cena.',
  'Desatenção: Mente −1 passo até o fim da cena.', 'Irritação: Emoção −1 passo até o fim da cena.', 'Acidente: perde 1d4 PV.',
  'Frustração: perde 1d4 PD.', 'Perda: um item que carrega se perde.', 'Nada além da falha.'];

export function stepDie(d, n) {
  const i = DIE_STEPS.indexOf(d); if (i < 0) return d;
  return DIE_STEPS[Math.max(0, Math.min(DIE_STEPS.length - 1, i + (n || 0)))];
}

function judge(vals) {
  const crit = vals.some((v, j) => v >= 6 && vals.indexOf(v) !== j);
  const fumble = vals.length > 0 && vals.every((v) => v === 1);
  return fumble ? 'fumble' : crit ? 'crit' : null;
}
const top3 = (vals) => [...vals].sort((a, b) => b - a).slice(0, 3).reduce((s, v) => s + v, 0);

// dice: [4, 8, 6] → { dice:[{d,v,x?}], sum, crit, ra, rb, ok?, dt?, fe? }
export function rollTest(types, dt) {
  const dice = types.filter(Boolean).slice(0, 4).map((d) => ({ d, v: rnd(d) }));
  if (dice.length > 3) { let lo = 0; dice.forEach((x, j) => { if (x.v < dice[lo].v) lo = j; }); dice[lo].x = true; }
  const vals = dice.map((x) => x.v);
  const r = { dice, sum: top3(vals), crit: judge(vals), ra: Math.max(...vals), rb: Math.min(...vals) };
  if (dt != null && !Number.isNaN(dt)) { r.dt = dt; r.ok = r.crit === 'crit' ? true : r.crit === 'fumble' ? false : r.sum >= dt; }
  if (r.crit === 'fumble') { const n = rnd(8); r.fe = `d8 = ${n} · ${FUMBLE[n - 1]}`; }
  return r;
}

// chance exata de passar (conta todas as combinações)
export function chance(types, dt) {
  const t = types.filter(Boolean).slice(0, 4);
  let ok = 0, tot = 0;
  const vals = new Array(t.length);
  (function rec(i) {
    if (i === t.length) {
      tot++; const j = judge(vals);
      if (j === 'crit' || (j !== 'fumble' && top3(vals) >= dt)) ok++;
      return;
    }
    for (let v = 1; v <= t[i]; v++) { vals[i] = v; rec(i + 1); }
  })(0);
  return tot ? ok / tot : 0;
}
