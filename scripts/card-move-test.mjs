#!/usr/bin/env node
// P1 卡牌行动层 · 行进卡纯函数回归。
// 只驱动 cards.js / rules.js / rules-core.js 的真实模块，不跑完整对局。
//
// 编码约定：逻辑依赖的中文字符串字面量一律 \uXXXX 转义（如卡文案关键词比对），
// 注释与断言失败消息可用中文——与 scripts/subtype-test.mjs 同一考虑：
// 避免被 ANSI 重编码的工具重写本文件时吃掉字符串、或让断言静默失真。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installDomStub, loadModule } from './dom-stub.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const { getEl } = installDomStub({ root: ROOT });

const load = f => loadModule(ROOT, f);
const cards = await load('cards.js');
const state = await load('state.js');
const rules = await load('rules.js');
const subtypes = await load('subtypes.js');
const data = await load('data.js');
await data.loadContent();

let pass = 0, fail = 0;
const ok = (cond, msg) => {
  if (cond) { pass++; console.log('  PASS: ' + msg); }
  else { fail++; console.error('  FAIL: ' + msg); }
};

// ---------------- 1. 卡片注册与元数据 ----------------
console.log('=== 行进卡注册 ===');
const MOVE_IDS = ['scout', 'advance', 'holdfast', 'raid', 'precision'];
for (const id of MOVE_IDS) {
  ok(cards.cardDef(id), `${id} 已在 CARDS 注册`);
  ok(cards.isMoveCard(id), `${id} 被识别为行进卡`);
  ok(!!cards.moveDef(id), `${id} 有移动元数据`);
}
ok(Object.keys(cards.MOVE_DEFS).length === 5, `行进卡恰好 5 张（实际 ${Object.keys(cards.MOVE_DEFS).length}）`);
ok(!cards.isMoveCard('march') && !cards.isMoveCard('shield'), '旧道具卡不被误判为行进卡');
ok(cards.HAND_LIMIT === 4, `手牌上限仍为 4（实际 ${cards.HAND_LIMIT}）`);

// 强度分层：普通档改分布、稀有档给确定性落点
ok(cards.MOVE_DEFS.scout.kind === 'dist' && cards.MOVE_DEFS.advance.kind === 'dist',
  '普通档 scout/advance 都是「改分布」');
ok(cards.MOVE_DEFS.raid.kind === 'choice' && cards.MOVE_DEFS.precision.kind === 'choice',
  '稀有档 raid/precision 都是「自选落点」');
ok(cards.MOVE_DEFS.precision.skipSalary === true, '精确跃进带跨据点无补给的代价');

// ---------------- 2. 激活边界 ----------------
console.log('=== 激活校验 ===');
const q = { cards: [], activeMove: null };
ok(!cards.activateMoveCard(q, 'precision', 1), 'precision 拒绝小于下限的步数');
ok(!cards.activateMoveCard(q, 'precision', 13), 'precision 拒绝大于上限的步数');
ok(!cards.activateMoveCard(q, 'precision', Number.NaN), 'precision 拒绝 NaN');
ok(!cards.activateMoveCard(q, 'march', 5), '非行进卡不能被激活');
ok(cards.activateMoveCard(q, 'precision', 7), 'precision 接受合法步数 7');
ok(q.activeMove && q.activeMove.steps === 7, '激活结果写入 activeMove.steps');

// ---------------- 3. 消费与步数计算（注入 rng） ----------------
console.log('=== 步数计算 ===');
const mk = (id, rng) => ({ p: { cards: [id], activeMove: { id, steps: null } }, rng });
{
  const { p, rng } = mk('scout', () => 3);
  const plan = cards.consumeMoveCard(p, rng);
  ok(plan.steps === 7, `scout 1d6+4，d6=3 → 7（实际 ${plan && plan.steps}）`);
  ok(p.cards.length === 0, 'scout 用后即消耗');
  ok(p.activeMove === null, '消费后 activeMove 清空');
}
{
  let n = 0; const seq = [2, 5];
  const { p, rng } = mk('advance', () => seq[n++]);
  const plan = cards.consumeMoveCard(p, rng);
  ok(plan.steps === 10, `advance 2d6+3，骰 2/5 → 10（实际 ${plan && plan.steps}）`);
}
{
  // choice 类的步数在「激活」时就定下，消费时直接用：构造要与真实路径一致
  const p = { cards: ['precision'], activeMove: null };
  cards.activateMoveCard(p, 'precision', 7);
  const plan = cards.consumeMoveCard(p, () => 99);
  ok(plan.steps === 7 && plan.skipSalary === true, 'precision 使用选定值并保留 skipSalary');
  ok(plan.def.label.indexOf('\u65e0\u8865\u7ed9') > -1, 'precision label marks the no-salary cost');
}
{
  const { p } = mk('holdfast', () => 1);
  const plan = cards.consumeMoveCard(p);
  ok(plan.steps === 0 && plan.def.kind === 'hold', '固守步数为 0');
}
{
  // 与真实路径一致：走 activateMoveCard（choice 类在此校验 min/max），不要手工构造 activeMove
  const p = { cards: ['raid'], activeMove: null };
  cards.activateMoveCard(p, 'raid', 9);
  const plan = cards.consumeMoveCard(p);
  ok(plan.steps === 9, 'raid 经 activateMoveCard 激活后消费步数正确');
}
{
  const none = cards.consumeMoveCard({ cards: [], activeMove: null }, () => 1);
  ok(none === null, '未激活时 consume 返回 null');
}

// ---------------- 4. 使用时机 ----------------
console.log('=== 使用时机 ===');
const pl = { cards: ['scout'], pos: 0, activeMove: null };
state.G.awaitingRoll = true;
state.G.forcedRoll = null;
ok(cards.canUseCard(pl, 'scout'), '掷骰前可用 scout');
state.G.awaitingRoll = false;
ok(!cards.canUseCard(pl, 'scout'), '非掷骰阶段不可用');
ok(cards.canUseCard(pl, 'scout', true), 'AI 在回合开始自行用卡时不受 awaitingRoll 限制');
state.G.forcedRoll = 7;
ok(!cards.canUseCard(pl, 'scout', true), '遥控骰已锁定时行进卡互斥');
state.G.forcedRoll = null;
pl.activeMove = { id: 'scout', steps: null };
ok(!cards.canUseCard(pl, 'advance', true), '已激活一张后本回合不能再激活另一张');
ok(cards.canUseCard(pl, 'remote_dice', true) === false, '已激活行进卡后遥控骰不可用');
// 固守需要至少一处地产
state.G.awaitingRoll = true;
ok(!cards.canUseCard({ cards: ['holdfast'], pos: 0, activeMove: null }, 'holdfast'),
  '没有任何地产时「固守」禁用');
// 急行军与行进卡双向互斥：只挡单向等于没挡
state.G.awaitingRoll = true;
pl.activeMove = { id: 'scout', steps: null };
ok(!cards.canUseCard(pl, 'march'), '已激活行进卡后急行军不可用');
pl.activeMove = null;
pl.marchBonus = 2;
ok(!cards.canUseCard(pl, 'scout'), '本回合已用急行军时不能再激活行进卡');
ok(!cards.canUseCard(pl, 'precision'), '本回合已用急行军时精确跃进也不可用');
pl.marchBonus = 0;
ok(cards.canUseCard(pl, 'scout'), '急行军加成清零后行进卡恢复可用');

// ---------------- 5. 固守的租金效果 ----------------
// 注意：本段只验证「倍率取数」——手工置 B.holdfast = 1 再调 payRent，绕开了回合链。
// 固守在真实回合链里能否被读到（跨回合存活）由 scripts/move-card-turn-test.mjs 覆盖。
console.log('=== 固守租金 ===');
state.resetSession();
const A = { id: 0, name: 'A', short: 'a', caps: 1000, shield: 0, moral: 0, bankrupt: false, isAI: true };
const B = { id: 1, name: 'B', short: 'b', caps: 1000, holdfast: 0, bankrupt: false, isAI: true };
state.G.players = [A, B];
state.G.lastRoll = 6;
const t = data.TILES.find(x => x.type === 'prop');
t.owner = 1; t.level = 0; t.mortgaged = false; delete t.subType;
const base = subtypes.propBaseRent(t, 6);
rules.payRent(A, t);
const paidNormal = 1000 - A.caps;
ok(paidNormal === base, `无固守时租金 ${paidNormal} == 基础 ${base}`);
// 期望倍率读 MOVE_DEFS 而非硬编码 1.5：否则 rentMult 被误改时断言照样通过（审查 2026-11-28）
const holdMult = cards.MOVE_DEFS.holdfast.rentMult;
A.caps = 1000;
B.holdfast = 1;
rules.payRent(A, t);
const paidHold = 1000 - A.caps;
ok(paidHold === Math.floor(base * holdMult), `固守时租金 ${paidHold} == 基础×${holdMult} = ${Math.floor(base * holdMult)}`);
B.holdfast = 0;
A.caps = 1000;
rules.payRent(A, t);
ok(1000 - A.caps === base, '固守清零后租金回到基础值');
// 边界：固守只对「地主本人」生效——非持有者的 holdfast 不得影响租金判定（审查 2026-11-28）
A.holdfast = 1;
A.caps = 1000;
rules.payRent(A, t);
ok(1000 - A.caps === base, '非地主的固守不影响租金');
A.holdfast = 0;

// 边界：landmark 不吃固守加成——否则 Lv2 + 垄断单次收租 276 盖，越过 8% 设计锚（245）
t.subType = 'landmark';
const landmarkBase = subtypes.propBaseRent(t, 6);
A.caps = 1000; B.holdfast = 1;
rules.payRent(A, t);
ok(1000 - A.caps === landmarkBase,
  `landmark 不吃固守加成（实际 ${1000 - A.caps}，基础 ${landmarkBase}）`);
B.holdfast = 0;

// 边界：volatile（租金随骰点浮动）同样不吃固守加成——advance 的 15 点会把基础租金推到 226，
// 再叠 ×1.5 就是 339 盖（约 11% 净值），越过 8% 设计锚
t.subType = 'volatile';
const volBase = subtypes.propBaseRent(t, 6);
A.caps = 1000; B.holdfast = 1;
rules.payRent(A, t);
ok(1000 - A.caps === volBase,
  `volatile 不吃固守加成（实际 ${1000 - A.caps}，基础 ${volBase}）`);
B.holdfast = 0;
delete t.subType;

// ---------------- 5b. AI 行进卡决策 ----------------
console.log('=== AI 行进卡决策 ===');
const resetTileOwners = () => data.TILES.forEach(x => {
  if ('owner' in x) { x.owner = null; x.level = 0; x.mortgaged = false; }
});
const mkAI = id => ({ id, name: 'AI' + id, short: 'a' + id, caps: 1000, shield: 0, moral: 0,
  bankrupt: false, isAI: true, cards: [], activeMove: null, pos: 0 });
state.resetSession();
state.G.forcedRoll = null;
const aiP = mkAI(0);
const aiFoe = mkAI(1);
state.G.players = [aiP, aiFoe];

const grp = data.TILES.find(x => x.type === 'prop').group;
const grpTiles = data.TILES.filter(x => x.type === 'prop' && x.group === grp);
const need = Math.ceil(grpTiles.length * 2 / 3);

// 用例 A：只持有同组 1 块（不足 2/3）→ 不用固守（当前实现「≥1 处地产」会误用）
resetTileOwners();
grpTiles.forEach((x, i) => { delete x.subType; x.owner = i === 0 ? aiP.id : aiFoe.id; });
aiP.cards = ['holdfast']; aiP.activeMove = null;
rules.aiPickMoveCard(aiP);
ok(aiP.activeMove === null,
  `只持有同组 1/${grpTiles.length} 时不用固守（实际 ${aiP.activeMove && aiP.activeMove.id}）`);

// 用例 B：持有同组 2/3 以上 → 用固守
resetTileOwners();
grpTiles.forEach((x, i) => { delete x.subType; x.owner = i < need ? aiP.id : aiFoe.id; });
aiP.cards = ['holdfast']; aiP.activeMove = null;
rules.aiPickMoveCard(aiP);
ok(aiP.activeMove && aiP.activeMove.id === 'holdfast',
  `持有同组 ${need}/${grpTiles.length} 时用固守（实际 ${aiP.activeMove && aiP.activeMove.id}）`);

// ---------------- 5c. 租金显示上限 / 存档 lastRoll 钳位 ----------------
console.log('=== volatile 显示上限 / 存档 lastRoll 钳位 ===');
const rulesCore = await load('rules-core.js');
const viewSave = await load('view-save.js');
const volTile = data.TILES.find(x => x.type === 'prop');
resetTileOwners();
volTile.owner = 0; volTile.level = 0; volTile.mortgaged = false; volTile.subType = 'volatile';
ok(subtypes.subTypeDef(volTile).dice === true, '测试地块是 volatile（随骰点浮动）');
const expectDisplay = `${subtypes.propBaseRent(volTile, 1)}–${subtypes.propBaseRent(volTile, 15)}`;
ok(rulesCore.rentDisplay(volTile) === expectDisplay,
  `volatile 租金显示上限按 15 步（实际 ${rulesCore.rentDisplay(volTile)}，期望 ${expectDisplay}）`);
const savedRoll = viewSave.normalizeSave({ lastRoll: 15 }).lastRoll;
ok(savedRoll === 15, `存档 lastRoll 钳位放宽到 15（实际 ${savedRoll}）`);

// ---------------- 5d. AI 猛冲门槛（净值末位） ----------------
console.log('=== AI 猛冲门槛 ===');
state.resetSession();
state.G.forcedRoll = null;
resetTileOwners();
const a1 = mkAI(0), a2 = mkAI(1), a3 = mkAI(2);
a1.caps = 1000; a2.caps = 500; a3.caps = 2000;   // 净值：a2 末位，a1 居中
state.G.players = [a1, a2, a3];
a1.cards = ['advance']; a1.activeMove = null;
rules.aiPickMoveCard(a1);
ok(a1.activeMove === null, `净值排中间时不用猛冲（实际 ${a1.activeMove && a1.activeMove.id}）`);
a2.cards = ['advance']; a2.activeMove = null;
rules.aiPickMoveCard(a2);
ok(a2.activeMove && a2.activeMove.id === 'advance',
  `净值末位时用猛冲（实际 ${a2.activeMove && a2.activeMove.id}）`);

// 并列不算末位：开局双方净值相等时，谁都不该白烧一张猛冲
resetTileOwners();
const t1 = mkAI(0), t2 = mkAI(1);
t1.caps = 1000; t2.caps = 1000;
state.G.players = [t1, t2];
t1.cards = ['advance']; t1.activeMove = null;
rules.aiPickMoveCard(t1);
ok(t1.activeMove === null, `净值并列时不用猛冲（实际 ${t1.activeMove && t1.activeMove.id}）`);

// ---------------- 6. UI 接线（DOM 桩，只验证「点得到、激活成功」） ----------------
// 掷骰之后的整条回合链已由 smoke.test.mjs 覆盖，这里不重复推进，避免与它互相干扰。
console.log('=== UI 接线 ===');
const view = await load('view.js');
const game = await load('game.js');
view.initView(); view.buildSetup();
getEl('mode').value = 'versus';
getEl('slot0').value = 'human';
getEl('slot1').value = 'ai';
getEl('slot2').value = 'off';
getEl('slot3').value = 'off';
getEl('startCaps').value = '1500';
getEl('salary').value = '200';
getEl('target').value = '0';
state.resetSession();
data.TILES.forEach(t => { if ('owner' in t) { t.owner = null; t.level = 0; t.mortgaged = false; } });
game.startGame();

const human = state.G.players.find(p => !p.isAI);
ok(!!human, '开局后存在人类玩家');
ok(state.G.awaitingRoll === true, '人类先手进入待掷骰状态');
ok(!!getEl('moveBtn'), '操作条出现「行进方式」按钮');
const before = human.cards.length;
getEl('moveBtn').onclick && getEl('moveBtn').onclick();
ok(!!getEl('mv0'), '点击后弹出进卡面板并列出卡牌');
getEl('mv0').onclick && getEl('mv0').onclick();
// 断言精确到卡与字段，而非仅“存在 activeMove”——否则 mv0 接错卡也发现不了（审查 2026-11-28）
ok(human.activeMove && human.activeMove.id === 'scout', '点击 mv0 激活的是 scout');
ok(human.activeMove && human.activeMove.steps === null, 'dist 类激活时 steps 为 null（步数掷骰时才定）');
ok(human.cards.length === before, '激活阶段不消耗卡牌（消费发生在掷骰时）');

// 道具弹窗里的行进卡必须与「行进方式」入口同效（否则是点了没反应的死按钮）
human.activeMove = null;
view.showHand(human);
const uc0 = getEl('uc0');
// DOM 桩按 id 自动造元素，getEl 恒返回对象——断言必须看按钮是否真的被接线
ok(typeof uc0.onclick === 'function', '道具弹窗的「使用」按钮已接线');
uc0 && uc0.onclick && uc0.onclick();
ok(human.activeMove && human.activeMove.id === 'scout',
  `道具弹窗点击后激活 scout（实际 ${human.activeMove && human.activeMove.id}）`);

// 不可用时按钮必须真的渲染成 disabled：onclick 直调会绕过 disabled 属性，
// 只有读渲染出的 HTML 才能钉住这条。
view.showHand(human);   // 此时 activeMove 已存在 → 行进卡全部不可用
const modalHtml = String(getEl('modalBox').innerHTML || '');
ok(/id="uc0"[^>]*disabled/.test(modalHtml),
  `不可用的行进卡按钮渲染为 disabled（实际 ${(modalHtml.match(/<button id="uc0"[^>]*>/) || ['未找到'])[0]}）`);

// ---------------- 结果 ----------------
console.log(`\n${fail === 0 ? '✅' : '❌'} CARD-MOVE TEST ${fail === 0 ? 'PASSED' : 'FAILED'} — pass=${pass} fail=${fail}`);
process.exitCode = fail === 0 ? 0 : 1;
process.exit(process.exitCode);
