#!/usr/bin/env node
// P1 行进卡 · 真实回合链回归。
// 与 scripts/card-move-test.mjs 的分工：那边只驱动纯函数，这边用 DOM 桩跑真实回合链，
// 覆盖纯函数测试结构性看不到的缺陷——状态跨回合存活、加成在真实租金结算里是否读得到。
//
// 编码约定同 card-move-test.mjs：逻辑依赖的中文字面量一律 \uXXXX 转义，
// 注释与断言失败消息可用中文。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installDomStub, loadModule } from './dom-stub.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const { getEl, tick } = installDomStub({ root: ROOT });

const load = f => loadModule(ROOT, f);
const data = await load('data.js');
const state = await load('state.js');
const view = await load('view.js');
const game = await load('game.js');
const cards = await load('cards.js');
await data.loadContent();
view.initView();
view.buildSetup();

const G = state.G;
let pass = 0, fail = 0;
const ok = (cond, msg) => {
  if (cond) { pass++; console.log('  PASS: ' + msg); }
  else { fail++; console.error('  FAIL: ' + msg); }
};

/** 开一局 versus：n 个 AI 槽位，其余 off */
function startVersus(n) {
  getEl('mode').value = 'versus';
  for (let i = 0; i < 4; i++) getEl('slot' + i).value = i < n ? 'ai' : 'off';
  getEl('startCaps').value = '1500';
  getEl('salary').value = '200';
  getEl('target').value = '0';
  data.TILES.forEach(t => { if ('owner' in t) { t.owner = null; t.level = 0; t.mortgaged = false; } });
  game.startGame();
}

/** 推进回合链直到 pred 为真；超时或对局结束返回 false */
async function until(pred, ms = 20000) {
  const t0 = Date.now();
  while (!pred()) {
    if (G.gameOver) return false;
    if (Date.now() - t0 > ms) return false;
    await tick();
  }
  return true;
}

/** 扫战报节点，统计「固守」相关的两类日志（WeakSet 去重，跨 tick 不重复计数） */
function makeScanner() {
  const seen = new WeakSet();
  const hits = { activated: 0, rentApplied: 0, march: 0 };
  return {
    hits,
    scan() {
      const el = getEl('log');
      if (!el || !Array.isArray(el.children)) return;
      for (const c of el.children) {
        if (!c || seen.has(c)) continue;
        seen.add(c);
        const t = (c.dataset && c.dataset.text) || '';
        if (t.includes('\u56fa\u5b88')) {                        // 固守
          if (t.includes('\u672c\u6b21\u79df\u91d1')) hits.rentApplied++;   // 本次租金
          else if (t.includes('\u6fc0\u6d3b')) hits.activated++;           // 激活
        }
        if (t.includes('\u6025\u884c\u519b') && t.includes('\u989d\u5916')) hits.march++;   // 急行军 + 额外
      }
    },
  };
}

// ---------------- 1. 固守生命周期（跨回合存活） ----------------
console.log('=== 固守生命周期（真实回合链） ===');
startVersus(4);
// startGame() 返回时 0 号玩家正停在 aiRoll 的 sleep 里：此时同步预设 activeMove，
// 会被随后的 doRoll 消费——不用赌 AI 会不会自己选固守。
const ownerIdx = G.current;
const owner = G.players[ownerIdx];
owner.activeMove = { id: 'holdfast', steps: null };
owner.cards.push('holdfast');

ok(await until(() => G.current !== ownerIdx), '固守回合结束，回合推进到其它玩家');
ok(owner.holdfast === 1, `跨过自己的回合边界后 holdfast 仍为 1（实际 ${owner.holdfast}）`);
ok(await until(() => G.current === ownerIdx), '回到该玩家的下一个回合');
ok(owner.holdfast === 0, `自己的下一个回合开始时 holdfast 清零（实际 ${owner.holdfast}）`);
G.gameOver = true;
await tick();

// ---------------- 2. 固守租金端到端（强制掷骰命中地主地产） ----------------
console.log('=== 固守租金端到端 ===');
const scanner = makeScanner();
startVersus(2);
const landIdx = G.current;
const landowner = G.players[landIdx];
const payerIdx = G.players.findIndex(p => p !== landowner);
const payer = G.players[payerIdx];

// 找一块 prop，让付款方下一次（被遥控骰锁定的）掷骰正好落在上面；找不到就把付款方挪到某块地前 6 格
let target = null;
let steps = 0;
data.TILES.forEach((t, i) => {
  if (target || t.type !== 'prop') return;
  const d = (((i - payer.pos) % data.TILES.length) + data.TILES.length) % data.TILES.length;
  if (d >= 2 && d <= 12) { target = t; steps = d; }
});
if (!target) {
  const i = data.TILES.findIndex(t => t.type === 'prop');
  payer.pos = (((i - 6) % data.TILES.length) + data.TILES.length) % data.TILES.length;
  target = data.TILES[i];
  steps = 6;
}
target.owner = landowner.id; target.level = 0; target.mortgaged = false; delete target.subType;
payer.shield = 0;

landowner.activeMove = { id: 'holdfast', steps: null };
landowner.cards.push('holdfast');
G.forcedRoll = steps;   // 固守回合不走默认掷骰分支，forcedRoll 会留到付款方那回合生效

ok(await until(() => G.current === payerIdx), '地主的固守回合结束，轮到付款方');
ok(landowner.holdfast === 1, `付款方回合开始时地主 holdfast 仍为 1（实际 ${landowner.holdfast}）`);
ok(await until(() => G.current !== payerIdx), '付款方回合结束');
scanner.scan();
ok(scanner.hits.rentApplied >= 1,
  `付款方踩中地主地产时固守加成生效（战报命中 ${scanner.hits.rentApplied} 次）`);
G.gameOver = true;
await tick();

// ---------------- 3. 急行军加成不跨回合残留 ----------------
console.log('=== 急行军 + 固守：加成不残留 ===');
startVersus(2);
const mIdx = G.current;
const marcher = G.players[mIdx];
marcher.marchBonus = 2;
marcher.activeMove = { id: 'holdfast', steps: null };
marcher.cards.push('holdfast');
ok(await until(() => G.current !== mIdx), '固守回合结束，回合推进');
ok(marcher.marchBonus === 0, `固守回合结束后 marchBonus 清零（实际 ${marcher.marchBonus}）`);
G.gameOver = true;
await tick();

// 反向保护：普通掷骰回合的急行军加成仍然生效（这次改动动了那一行）
console.log('=== 急行军 + 普通掷骰：加成仍生效 ===');
const marchScanner = makeScanner();
startVersus(2);
const nIdx = G.current;
const normal = G.players[nIdx];
normal.marchBonus = 2;
ok(await until(() => G.current !== nIdx), '普通掷骰回合结束');
marchScanner.scan();
ok(marchScanner.hits.march >= 1, `急行军加成在普通回合仍然生效（战报命中 ${marchScanner.hits.march} 次）`);
ok(normal.marchBonus === 0, `普通回合结束后 marchBonus 已清零（实际 ${normal.marchBonus}）`);
G.gameOver = true;
await tick();

// ---------------- 4. 行进卡回合不清零双数计数 ----------------
// 用固守而不是 scout：固守不移动、不落格，避免落地踩到隔离区格把 doubles 重置成假失败。
console.log('=== 行进卡回合的双数计数 ===');
startVersus(4);
const dIdx = G.current;
const doubler = G.players[dIdx];
doubler.doubles = 2;
doubler.activeMove = { id: 'holdfast', steps: null };
doubler.cards.push('holdfast');
ok(await until(() => G.current !== dIdx), '行进卡回合结束');
ok(doubler.doubles === 2, `行进卡回合不清零已有双数计数（实际 ${doubler.doubles}）`);
G.gameOver = true;
await tick();

// ---------------- 结果 ----------------
console.log(`\n${fail === 0 ? '✅' : '❌'} MOVE-CARD TURN TEST ${fail === 0 ? 'PASSED' : 'FAILED'} — pass=${pass} fail=${fail}`);
process.exitCode = fail === 0 ? 0 : 1;
process.exit(process.exitCode);
