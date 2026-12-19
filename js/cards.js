// ============================================================
// cards.js — 道具卡系统（#16）
// 玩家通过黑市淘卡 / 事件奖励 / 遗产遗物获得道具卡，
// 在自己回合内使用（不消耗回合），手牌上限 4 张。
// 本模块只放数据与效果原语；目标选择 UI 在 view-modal.js。
// ============================================================
import { G } from './state.js';
import { TILES } from './data.js';
import { log } from './view-core.js';

export const HAND_LIMIT = 4;
export const CARD_PRICE = 120;   // 黑市淘卡价

/**
 * 卡定义：rarity 影响黑市随机淘卡权重（common 72% / rare 20% / epic 8%）
 */
export const CARDS = [
  { id: 'march', name: '急行军', icon: '🏃', rarity: 'common', price: 60, desc: '本回合掷骰 +2 步（掷骰前使用）' },
  { id: 'pass', name: '通行证', icon: '🎁', rarity: 'common', price: 80, desc: '获得 1 张出狱卡' },
  { id: 'pardon', name: '特赦令', icon: '🕊', rarity: 'common', price: 90, desc: '道德 +2' },
  { id: 'shield', name: '护盾', icon: '🛡', rarity: 'common', price: 100, desc: '下次被收租或缴税时全额免除' },
  { id: 'plunder', name: '掠夺卡', icon: '💸', rarity: 'common', price: 110, desc: '从最富对手处抢 100 盖' },
  { id: 'deed', name: '购地卡', icon: '🏴', rarity: 'rare', price: 130, desc: '免费获得脚下无主地块' },
  { id: 'demolish', name: '拆迁令', icon: '💣', rarity: 'rare', price: 150, desc: '选对手一块地降 1 级' },
  { id: 'remote_dice', name: '遥控骰', icon: '🎲', rarity: 'rare', price: 150, desc: '指定下一次掷骰的点数和（2~12）' },
  { id: 'swap', name: '换地卡', icon: '🔄', rarity: 'epic', price: 200, desc: '与对手各选一块产权地对换' },
  { id: 'equalizer', name: '均富卡', icon: '⚖', rarity: 'epic', price: 200, desc: '全体存活玩家现金平均（致敬大富翁4）' },
  // ---- 行进卡（P1 卡牌行动层）----
  // 与普通道具卡的区别：它们在掷骰前替代默认的 2d6，改变的是「随机的分布形状」
  // （普通/稀有）或直接给出落点（史诗）。强度分层的理由见
  // docs/card-action-layer-design.md §3.1。
  { id: 'scout', name: '稳步侦察', icon: '🔭', rarity: 'common', price: 90, desc: '本回合移动改为 1d6 + 4（5–10 步），并亮出前方 7 格' },
  { id: 'advance', name: '猛冲', icon: '💨', rarity: 'common', price: 80, desc: '本回合移动改为 2d6 + 3（5–15 步）' },
  { id: 'holdfast', name: '固守', icon: '⛺', rarity: 'rare', price: 140, desc: '本回合不移动；到自己下回合开始前，地产被踩租 +50%（地标与流动地产除外）' },
  { id: 'raid', name: '突袭抢占', icon: '🎯', rarity: 'rare', price: 160, desc: '自选本回合移动 3–9 步' },
  { id: 'precision', name: '精确跃进', icon: '📍', rarity: 'epic', price: 220, desc: '自选本回合移动 2–12 步；跨过据点时不领补给' },
];

/**
 * 行进卡元数据。kind 决定游戏层如何把它变成步数：
 *  - 'dist'   掷 diceCount 个真骰；fixedSecond 给定时第二个骰子用固定值（如 1d6+4）；bonus 叠加到总步数
 *  - 'choice' 玩家在 [min, max] 内自选步数
 *  - 'hold'   不移动，改为给地产加 rentMult
 *
 * skipSalary：跨过起点（TILES_COUNT）时不发薪资。这是「精确落点」的代价——
 * 棋盘途中格本来不结算（只有跨越起点有补给），所以必须用这个真实损失来平衡
 * 确定性位移，否则自选落点是纯收益。见 docs/card-action-layer-design.md §3.3。
 */
export const MOVE_DEFS = {
  scout:     { kind: 'dist', diceCount: 1, fixedSecond: 4, info: 7, label: '1d6 + 4（5–10 步）' },
  advance:   { kind: 'dist', diceCount: 2, bonus: 3, label: '2d6 + 3（5–15 步）' },
  holdfast:  { kind: 'hold', rentMult: 1.5, label: '不移动 · 地产租 +50%' },
  raid:      { kind: 'choice', min: 3, max: 9, label: '自选 3–9 步' },
  precision: { kind: 'choice', min: 2, max: 12, skipSalary: true, label: '自选 2–12 步 · 跨据点无补给' },
};

export function moveDef(id) { return MOVE_DEFS[id] || null; }
export function isMoveCard(id) { return !!MOVE_DEFS[id]; }

export function cardDef(id) { return CARDS.find(c => c.id === id) || null; }
export function cardName(id) { const c = cardDef(id); return c ? c.name : id; }

/** 随机卡 id（按稀有度加权） */
export function randomCardId() {
  const r = Math.random();
  const tier = r < 0.72 ? 'common' : r < 0.92 ? 'rare' : 'epic';
  const pool = CARDS.filter(c => c.rarity === tier);
  return pool[Math.floor(Math.random() * pool.length)].id;
}

/** 发卡：手牌满时拒收（返回 false） */
export function giveCard(p, id) {
  if (!p || p.bankrupt) return false;
  p.cards = Array.isArray(p.cards) ? p.cards : [];
  if (p.cards.length >= HAND_LIMIT) {
    log(`🃏 ${p.name} 手牌已满（${HAND_LIMIT} 张），无法获得「${cardName(id)}」`);
    return false;
  }
  p.cards.push(id);
  return true;
}

/** 用掉一张卡（移除手牌中第一张同 id） */
export function removeCard(p, id) {
  if (!p.cards) return;
  const i = p.cards.indexOf(id);
  if (i >= 0) p.cards.splice(i, 1);
}

/** 当前时机能否使用（决定手牌弹窗中按钮是否可用） */
/**
 * 当前时机能否使用。forAI：AI 在回合开始自行用卡时置 true——
 * G.awaitingRoll 只在人类回合被置位，若卡住这个标志 AI 将永远用不了行进卡。
 */
export function canUseCard(p, id, forAI) {
  const atRollPhase = !!forAI || !!G.awaitingRoll;
  const t = TILES[p.pos];
  switch (id) {
    // march / remote_dice 只认人类回合的 G.awaitingRoll，AI 从不主动用这两张（既有行为）
    // 急行军与行进卡双向互斥：两者都会改写本次移动，叠加会算出两套步数
    case 'march':
      return !!G.awaitingRoll && !p.activeMove;
    // 遥控骰与行进卡互斥：两者都会改写本次移动，同时用会算出两套步数
    case 'remote_dice':
      return !!G.awaitingRoll && !p.activeMove;
    // 行进卡：同样是掷骰前使用，但一回合只能激活一张（隔离区流程不会进入此分支）
    // 本回合已用急行军（marchBonus > 0）时同样不可用——与 march 分支互为镜像
    case 'scout':
    case 'advance':
    case 'raid':
    case 'precision':
      return atRollPhase && !p.activeMove && G.forcedRoll == null && !(p.marchBonus > 0);
    case 'holdfast': {
      if (!atRollPhase || p.activeMove || G.forcedRoll != null || p.marchBonus > 0) return false;
      // 没有任何地产时「固守」没有作用对象，直接禁用而不是让玩家空耗一张卡
      return TILES.some(x => (x.type === 'prop' || x.type === 'rail' || x.type === 'util') && x.owner === p.id);
    }
    case 'deed':
      return !!(t && (t.type === 'prop' || t.type === 'rail' || t.type === 'util') && t.owner == null);
    case 'demolish':
      return TILES.some(x => x.type === 'prop' && x.owner != null && x.owner !== p.id && (x.level || 0) > 0);
    case 'swap':
      return TILES.some(x => x.type === 'prop' && x.owner != null && x.owner !== p.id)
        && TILES.some(x => x.type === 'prop' && x.owner === p.id);
    case 'plunder':
      return G.players.some(x => x !== p && !x.bankrupt);
    default:
      return true;
  }
}

// ---------------- 效果原语（返回 true = 成功生效） ----------------

export function applyPass(p) {
  p.getOut = (p.getOut || 0) + 1;
  log(`🎁 ${p.name} 使用通行证，获得 1 张出狱卡`);
  return true;
}

export function applyMarch(p) {
  p.marchBonus = (p.marchBonus || 0) + 2;
  log(`🏃 ${p.name} 使用急行军，本回合掷骰 +2 步`);
  return true;
}

export function applyShield(p) {
  p.shield = (p.shield || 0) + 1;
  log(`🛡 ${p.name} 展开护盾，下次被收租/缴税全额免除`);
  return true;
}

export function applyPardon(p) {
  p.moral = (p.moral || 0) + 2;
  log(`🕊 ${p.name} 使用特赦令，道德 +2（现 ${p.moral}）`);
  return true;
}

export function applyPlunder(p) {
  const targets = G.players.filter(x => x !== p && !x.bankrupt);
  if (!targets.length) return false;
  const richest = targets.reduce((a, b) => (b.caps > a.caps ? b : a));
  const amount = Math.min(100, Math.max(richest.caps, 0));
  richest.caps -= amount; p.caps += amount;
  log(`💸 ${p.name} 掠夺了 ${richest.name} ${amount} 盖！`);
  return amount > 0;
}

export function applyDeed(p) {
  const t = TILES[p.pos];
  if (!t || (t.type !== 'prop' && t.type !== 'rail' && t.type !== 'util') || t.owner != null) return false;
  t.owner = p.id; t.mortgaged = false;
  log(`🏴 ${p.name} 使用购地卡，免费获得「${t.name}」！`);
  return true;
}

export function applyDemolish(p, tile) {
  if (!tile || tile.owner == null || tile.owner === p.id || (tile.level || 0) <= 0) return false;
  const ownerName = G.players[tile.owner] ? G.players[tile.owner].name : '?';
  tile.level -= 1;
  log(`💣 ${p.name} 用拆迁令拆毁 ${ownerName} 的「${tile.name}」→ Lv${tile.level}`);
  return true;
}

export function applySwap(p, myTile, theirTile) {
  if (!myTile || !theirTile || myTile.owner !== p.id || theirTile.owner === p.id) return false;
  const theirOwner = G.players[theirTile.owner];
  myTile.owner = theirTile.owner;
  theirTile.owner = p.id;
  log(`🔄 ${p.name} 用换地卡：「${myTile.name}」 ⇄ ${theirOwner ? theirOwner.name + ' 的' : ''}「${theirTile.name}」`);
  return true;
}

export function applyEqualizer(p) {
  const alive = G.players.filter(x => !x.bankrupt);
  if (alive.length < 2) return false;
  const sum = alive.reduce((s, x) => s + Math.max(x.caps, 0), 0);
  const avg = Math.floor(sum / alive.length);
  if (alive.every(x => x.caps === avg)) return false;
  alive.forEach(x => { x.caps = avg; });
  log(`⚖ ${p.name} 使用均富卡！全体现金均分为 ${avg} 盖`);
  return true;
}

// ---------------- 行进卡（P1 卡牌行动层） ----------------

/**
 * 激活一张行进卡。只记录选择，不产生随机也不移动——步数由游戏层按 MOVE_DEFS 计算，
 * 这样「骰出什么」仍然发生在回合链里，可被动画与战报如实呈现。
 * choice 类必须同时给出合法步数，否则视为无效。
 */
export function activateMoveCard(p, id, steps) {
  if (!isMoveCard(id)) return false;
  const def = MOVE_DEFS[id];
  if (def.kind === 'choice') {
    const v = Math.floor(Number(steps));
    if (!Number.isFinite(v) || v < def.min || v > def.max) return false;
    p.activeMove = { id, steps: v };
  } else {
    p.activeMove = { id, steps: null };
  }
  return true;
}

export function clearActiveMove(p) { if (p) p.activeMove = null; }

/**
 * 消费当前激活的行进卡，返回本次移动的步数计划；未激活任何卡则返回 null。
 * rng 可注入以便单测（默认 1d6）。返回值统一带 def，供游戏层判断 skipSalary / info 等副作用。
 */
export function consumeMoveCard(p, rng) {
  const m = p.activeMove;
  if (!m) return null;
  const def = MOVE_DEFS[m.id];
  if (!def) {
    // 元数据缺失 = 激活态已不可信：清掉激活但不扣卡（卡还在手里，玩家可重试）。
    // 正常路径不可达（activateMoveCard 已挡），防御存档手改 id 的场景（审查 2026-11-28）。
    log(`⚠ 未知行进卡「${m.id}」已忽略`);
    p.activeMove = null;
    return null;
  }
  p.activeMove = null;
  removeCard(p, m.id);
  const d6 = typeof rng === 'function' ? rng : () => 1 + Math.floor(Math.random() * 6);
  if (def.kind === 'choice') {
    return { id: m.id, a: 0, b: m.steps, steps: m.steps, skipSalary: !!def.skipSalary, def };
  }
  if (def.kind === 'hold') return { id: m.id, a: 0, b: 0, steps: 0, def };
  const a = d6();
  const b = def.fixedSecond != null ? def.fixedSecond : (def.diceCount >= 2 ? d6() : 0);
  return { id: m.id, a, b, steps: a + b + (def.bonus || 0), info: def.info, skipSalary: !!def.skipSalary, def };
}

/** 固守：到自己下回合开始前，自己地产被踩时租金 ×rentMult（地标与流动地产除外，见 rules.js payRent）。 */
export function applyHoldfast(p) {
  const def = MOVE_DEFS.holdfast;
  p.holdfast = (p.holdfast || 0) + 1;
  log(`⛺ ${p.name} 固守阵地：到自己下回合开始前，地产被踩租 ×${def.rentMult}（地标与流动地产除外）`);
  return true;
}

/** 遥控骰：锁定下一次掷骰点数和 */
export function applyRemoteDice(p, sum) {
  const v = Math.min(12, Math.max(2, sum | 0));
  G.forcedRoll = v;
  log(`🎲 ${p.name} 使用遥控骰，下一次掷骰锁定为 ${v} 点`);
  return true;
}

/** 掷骰时消费 G.forcedRoll：把随机点数改写为锁定值（a/b 拆分保证各 1~6） */
export function applyForcedRoll(a, b) {
  if (G.forcedRoll == null) return { a, b };
  const x = Math.min(6, Math.max(1, G.forcedRoll - 6));
  const y = Math.min(6, Math.max(1, G.forcedRoll - x));
  log(`🎲 遥控骰锁定生效：掷出 ${x} + ${y} = ${x + y}`);
  G.forcedRoll = null;
  return { a: x, b: y };
}
