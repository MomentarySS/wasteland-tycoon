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
// 未捕获异常必须显式收集：默认行为是直接崩进程，这里改成记录 + 末尾断言，
// 否则「回合链被打断」只会表现为少跑几个回合（与 smoke.test.mjs 同一考虑）。
const errors = [];
process.on('unhandledRejection', e => { errors.push(String((e && e.stack) || e)); });
process.on('uncaughtException', e => { errors.push(String((e && e.stack) || e)); });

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

// ---------------- 5. 突变 × 行进卡（const steps 回归门） ----------------
console.log('=== 突变 × 行进卡 ===');
startVersus(2);
const mutIdx = G.current;
const mutP = G.players[mutIdx];
G.luckyDice = 3;            // 幸运开局：首次掷骰额外步数
G.brokeRush = true;         // 绝境狂奔：现金 < 200 时 +3 步
mutP.caps = 150;
mutP.activeMove = { id: 'advance', steps: null };
mutP.cards.push('advance');
const posBefore = mutP.pos;
ok(await until(() => G.current !== mutIdx), '突变 + 行进卡回合正常结束（回合链未被打断）');
const delta = (((mutP.pos - posBefore) % data.TILES.length) + data.TILES.length) % data.TILES.length;
ok(delta > 0, `玩家确实移动了（位移 ${delta}）`);
G.gameOver = true;
await tick();

startVersus(2);
const sdIdx = G.current;
const sdP = G.players[sdIdx];
G.speedDie = true;          // 超频骰：AI 自动决策是否付费加步
sdP.activeMove = { id: 'advance', steps: null };
sdP.cards.push('advance');
ok(await until(() => G.current !== sdIdx), '超频骰 + 行进卡回合正常结束');
G.gameOver = true;
await tick();

// ---------------- 6. 隔离区 ----------------
console.log('=== 隔离区 ===');
getEl('mode').value = 'versus';
getEl('slot0').value = 'human';
getEl('slot1').value = 'ai';
getEl('slot2').value = 'off';
getEl('slot3').value = 'off';
getEl('startCaps').value = '1500';
getEl('target').value = '0';
data.TILES.forEach(t => { if ('owner' in t) { t.owner = null; t.level = 0; t.mortgaged = false; } });
game.startGame();
const jailHuman = G.players.find(p => !p.isAI);
jailHuman.inJail = true; jailHuman.jailTurns = 0;
await game.takeTurn();
ok(G.awaitingRoll === false, '隔离区面板不置 awaitingRoll');
// DOM 桩按 id 自动造元素，getEl('moveBtn') 恒为真——必须看操作条实际 HTML
ok(!String(getEl('actions').innerHTML || '').includes('moveBtn'),
  '隔离区操作条没有「行进方式」入口');
ok(!cards.canUseCard(jailHuman, 'scout'), '隔离区回合不能用行进卡');
const jb2 = getEl('jb2');
jb2 && jb2.onclick && jb2.onclick();     // 付保释
await tick();
ok(jailHuman.inJail === false && G.awaitingRoll === true, '保释后回到掷骰阶段');
ok(cards.canUseCard(jailHuman, 'scout'), '保释后行进卡恢复可用');
G.gameOver = true;
await tick();

// AI 被关押时预设的 activeMove 不能跨回合残留
startVersus(2);
const aIdx = G.current;
const bIdx = (aIdx + 1) % 2;
const jailed = G.players[bIdx];
jailed.inJail = true; jailed.jailTurns = 0;
jailed.activeMove = { id: 'scout', steps: null };
ok(await until(() => G.current === bIdx), '轮到被关押的 AI');
ok(await until(() => G.current !== bIdx), 'AI 隔离区回合结束');
ok(jailed.activeMove === null,
  `隔离区回合边界清空 activeMove（实际 ${jailed.activeMove && jailed.activeMove.id}）`);
G.gameOver = true;
await tick();

// ---------------- 7. coop 模式状态清理 ----------------
console.log('=== coop 模式 ===');
getEl('mode').value = 'coop';
getEl('slot0').value = 'human';
getEl('slot1').value = 'ai';
getEl('slot2').value = 'off';
getEl('slot3').value = 'off';
getEl('startCaps').value = '1500';
getEl('target').value = '0';
data.TILES.forEach(t => { if ('owner' in t) { t.owner = null; t.level = 0; t.mortgaged = false; } });
game.startGame();
const chGo = getEl('chGo');
// DOM 桩按 id 自动造元素，getEl 恒返回对象——断言必须看按钮是否真的被接线
ok(typeof chGo.onclick === 'function', '章节叙事「继续」按钮已接线');
chGo && chGo.onclick && chGo.onclick();     // → takeTurn() → 人类掷骰条
await tick();
const coopIdx = G.current;
const coopHuman = G.players[coopIdx];
coopHuman.activeMove = { id: 'holdfast', steps: null };
coopHuman.cards.push('holdfast');
const coopRoll = getEl('rollBtn');
coopRoll && coopRoll.onclick && coopRoll.onclick();
const actionsHtml = () => String(getEl('actions').innerHTML || '');
ok(await until(() => actionsHtml().includes('endBtn'), 15000), '固守后操作条出现「结束回合」按钮');
const coopEnd = getEl('endBtn');
coopEnd && coopEnd.onclick && coopEnd.onclick();
ok(await until(() => G.current !== coopIdx), 'coop 回合推进到 AI');
ok(coopHuman.activeMove === null, 'coop 回合边界清空 activeMove');
ok(coopHuman.holdfast === 1, `coop 下固守加成同样跨回合存活（实际 ${coopHuman.holdfast}）`);
G.gameOver = true;
await tick();

// ---------------- 8. 读档往返 ----------------
console.log('=== 读档往返 ===');
startVersus(2);
const sP = G.players[G.current];
sP.activeMove = { id: 'scout', steps: null };
sP.cards.push('scout');
const cardsBefore = sP.cards.length;
const saveMod = await load('view-save.js');
saveMod.saveGame();
saveMod.loadGame();
const loadedP = G.players.find(p => p.id === sP.id);
// 读档后回合链会立刻恢复，AI 可能自行激活另一张卡（advance 等）；
// 这里断言的是「预设的激活态没有被存档带回来」，不是「activeMove 一定为空」。
const restoredMove = loadedP.activeMove && loadedP.activeMove.id;
ok(restoredMove !== 'scout', `读档不恢复预设的激活态（实际 ${restoredMove}）`);
ok((loadedP.holdfast || 0) === 0, `读档后 holdfast 为 0（实际 ${loadedP.holdfast}）`);
ok(loadedP.cards.length === cardsBefore,
  `读档后手牌张数不变（${loadedP.cards.length} vs ${cardsBefore}）`);
G.gameOver = true;
await tick();

// ---------------- 9. 急行军残留的两条漏网路径 ----------------
console.log('=== 急行军残留：早退与隔离区路径 ===');
// 三双数会在 handleAfterRoll 里早退（enterJail → endTurn → return），
// 清零若排在早退之后就漏了；forcedRoll=2 会掷出 1+1。
startVersus(2);
const eIdx = G.current;
const early = G.players[eIdx];
early.doubles = 2;
early.marchBonus = 2;
G.forcedRoll = 2;
ok(await until(() => G.current !== eIdx), '第三次双数后回合结束');
ok(early.marchBonus === 0, `三双数早退路径也要清 marchBonus（实际 ${early.marchBonus}）`);
G.gameOver = true;
await tick();

// 隔离区掷骰（jailRoll）根本不经过 handleAfterRoll，残留只能由回合入口清
startVersus(2);
const kIdx = (G.current + 1) % 2;
const jailedMarcher = G.players[kIdx];
jailedMarcher.inJail = true; jailedMarcher.jailTurns = 0;
jailedMarcher.marchBonus = 2;
ok(await until(() => G.current === kIdx), '轮到被关押的 AI');
ok(jailedMarcher.marchBonus === 0,
  `回合开始时清掉上一回合残留的 marchBonus（实际 ${jailedMarcher.marchBonus}）`);
G.gameOver = true;
await tick();

// ---------------- 结果 ----------------
ok(errors.length === 0, `全程没有未捕获异常（实际 ${errors.length} 条）`);
if (errors.length) console.error(errors.join('\n'));
console.log(`\n${fail === 0 ? '✅' : '❌'} MOVE-CARD TURN TEST ${fail === 0 ? 'PASSED' : 'FAILED'} — pass=${pass} fail=${fail}`);
process.exitCode = fail === 0 ? 0 : 1;
process.exit(process.exitCode);
