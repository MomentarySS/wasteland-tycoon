// 本地存档 / 读档（v4：含回合 UI、规则状态、地块价格 + 校验）
import { G } from './state.js';
import { TILES, restoreBoardOrder, resetBoardOrder, resetTiles } from './data.js';
import { TILES_COUNT } from './config.js';
import { buildTokens, render, log } from './view-core.js';
import { hideWin, showWin, showNukeWin, showCampaignEnding } from './view-modal.js';
import { restoreTurnUI } from './game.js';
import { netWorth } from './rules.js';
import { evaluateCampaign, evaluateCampaignCoop, campaignCount } from './campaign.js';
import { MUTATOR_FIELDS, MUTATOR_POOL, resetMutatorFields } from './mutators.js';
import { cardDef, HAND_LIMIT } from './cards.js';

const SAVE_KEY = 'wasteland_save';
const SAVE_VERSION = 4;
const SAVE_RULE_FIELDS = [
  ...Object.keys(MUTATOR_FIELDS),
  'goodEventBonus', 'aiCoopBonus', 'randomStart', 'startRepPenalty', 'narrativeSeed',
];

function cloneSaveValue(value) {
  if (value == null || typeof value !== 'object') return value;
  return JSON.parse(JSON.stringify(value));
}

function pendingTilePos() {
  if (!G.pendingTile) return null;
  const idx = TILES.indexOf(G.pendingTile);
  return idx >= 0 ? idx : null;
}

function validateSave(d) {
  if (!d || typeof d !== 'object') return '存档格式无效';
  if (d.v !== 2 && d.v !== 3 && d.v !== 4) return '存档版本不支持（v' + d.v + '）';
  if (!Array.isArray(d.tiles) || d.tiles.length !== TILES.length) {
    return '地块数据与当前棋盘不匹配（期望 ' + TILES.length + ' 格）';
  }
  if (!Array.isArray(d.players) || d.players.length < 1) return '玩家数据无效';
  for (let i = 0; i < d.tiles.length; i++) {
    const t = d.tiles[i];
    if (!t || typeof t !== 'object') return '地块 #' + i + ' 数据损坏';
  }
  for (const p of d.players) {
    if (p == null || typeof p.id !== 'number' || typeof p.pos !== 'number') return '玩家数据损坏';
    if (p.pos < 0 || p.pos >= TILES_COUNT) return '玩家位置无效';
  }
  if (typeof d.current !== 'number' || d.current < 0 || d.current >= d.players.length) {
    return '当前玩家索引无效';
  }
  if (!d.gameOver && d.players.every(p => p.bankrupt)) {
    return '存档状态异常：全员破产但对局未结束';
  }
  return null;
}

/** 存档来自 localStorage，等同「不可信输入」：所有字段在进入游戏状态前逐项收敛。
 *  这里的目标不是完整迁移（旧版本兼容由 validateSave 管），而是保证：
 *  数字一定是有限数、枚举一定在表内、数组元素类型受控、id 指向真实玩家。 */
const SAVE_MODES = new Set(['versus', 'campaign', 'coop', 'survival', 'legacy']);
const SAVE_END_KINDS = new Set(['win', 'draw', 'campaign', 'campaignLose', 'nuke', 'survival']);
const SAVE_DIFFICULTIES = new Set(['easy', 'standard', 'nightmare']);
const COLOR_RE = /^#[0-9a-f]{3,8}$/i;

function num(value, fallback = 0, min = -1e9, max = 1e9) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
function int(value, fallback = 0, min = 0, max = 1e9) {
  return Math.floor(num(value, fallback, min, max));
}
function str(value, max = 128) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}
function idList(value, max = 200) {
  return Array.isArray(value)
    ? value.filter(v => typeof v === 'string' && v.length > 0 && v.length <= 64).slice(0, max)
    : [];
}
function plainObjectLimited(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  let count = 0;
  for (const [k, v] of Object.entries(value)) {
    if (count++ >= 16) break;
    if (k.length > 32) continue;
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = num(v, 0, -1e6, 1e6);
    else if (typeof v === 'string') out[k] = str(v, 120);
    else if (typeof v === 'boolean') out[k] = v;
  }
  return out;
}
function ruleValue(value, sample) {
  if (typeof sample === 'number') return num(value, sample, -1e9, 1e9);
  if (typeof sample === 'boolean') return !!value;
  if (typeof sample === 'string') return str(value, 64);
  if (sample === null) return value == null ? null : plainObjectLimited(value);
  return value;
}

export function normalizeSave(d) {
  const src = (d && typeof d === 'object') ? d : {};
  const out = {};
  out.v = int(src.v, 0, 0, 999);
  out.mode = SAVE_MODES.has(src.mode) ? src.mode : 'versus';
  out.campaign = int(src.campaign, 0, 0, 5);
  out.turn = int(src.turn, 0, 0, 1e9);
  out.SALARY = int(src.SALARY, 200, 0, 1e9);
  out.STARTCAPS = int(src.STARTCAPS, 1500, 0, 1e9);
  out.targetWealth = int(src.targetWealth, 0, 0, 1e9);
  out.difficulty = SAVE_DIFFICULTIES.has(src.difficulty) ? src.difficulty : 'standard';
  out.taxMult = num(src.taxMult, 1, 0, 100);
  out.aiBuyAggro = num(src.aiBuyAggro, 1, 0, 10);
  out.aiBidAggro = num(src.aiBidAggro, 1, 0, 10);
  out.aiUpgradeChance = num(src.aiUpgradeChance, 0.6, 0, 1);
  out.gameOver = !!src.gameOver;
  out.endKind = SAVE_END_KINDS.has(src.endKind) ? src.endKind : null;
  out.awaitingRoll = !!src.awaitingRoll;
  out.lastRoll = int(src.lastRoll, 0, 0, 15);   // advance（2d6+3）可掷出 13–15
  out.activeMutatorIds = idList(src.activeMutatorIds, 50);
  out.pendingTilePos = src.pendingTilePos == null ? null : int(src.pendingTilePos, -1, 0, TILES_COUNT - 1);
  if (out.pendingTilePos != null && out.pendingTilePos < 0) out.pendingTilePos = null;

  // 玩家：id 必须是互不重复的非负整数，供地块 owner / turnPlayerId 校验
  const players = Array.isArray(src.players) ? src.players : [];
  const seenIds = new Set();
  out.players = players.slice(0, 8).map((p, index) => {
    const raw = (p && typeof p === 'object') ? p : {};
    let pid = int(raw.id, index, 0, 1e6);
    if (seenIds.has(pid)) pid = index;
    seenIds.add(pid);
    return {
      id: pid,
      name: str(raw.name, 32),
      short: str(raw.short, 16),
      isAI: !!raw.isAI,
      color: COLOR_RE.test(String(raw.color || '')) ? String(raw.color) : '',
      caps: int(raw.caps, 0, -1e9, 1e9),
      pos: int(raw.pos, 0, 0, TILES_COUNT - 1),
      skipNext: !!raw.skipNext,
      bankrupt: !!raw.bankrupt,
      inJail: !!raw.inJail,
      jailTurns: int(raw.jailTurns, 0, 0, 99),
      getOut: int(raw.getOut, 0, 0, 99),
      doubles: int(raw.doubles, 0, 0, 9),
      extraRoll: !!raw.extraRoll,
      luckyUsed: !!raw.luckyUsed,
      moral: int(raw.moral, 0, -1e6, 1e6),
      // 头像只接受 data:image/ 前缀，避免把 http(s) 资源塞进 <img src>
      avatar: (typeof raw.avatar === 'string' && raw.avatar.startsWith('data:image/')) ? raw.avatar.slice(0, 700000) : '',
      flags: idList(raw.flags, 100),
      missionDone: idList(raw.missionDone, 200),
      // 手牌按当前卡表白名单过滤：未知 id 不再进入渲染 / 使用流程
      cards: idList(raw.cards, 100).filter(id => cardDef(id)).slice(0, HAND_LIMIT),
      shield: int(raw.shield, 0, 0, 99),
      marchBonus: int(raw.marchBonus, 0, 0, 99),
      factionRep: (() => {
        const rep = plainObjectLimited(raw.factionRep) || {};
        return {
          eagle: int(rep.eagle, 0, 0, 999),
          survivor: int(rep.survivor, 0, 0, 999),
          tech: int(rep.tech, 0, 0, 999),
        };
      })(),
    };
  });

  const validOwner = (value) => {
    if (value == null) return null;
    const id = Number(value);
    return Number.isInteger(id) && seenIds.has(id) ? id : null;
  };
  const tiles = Array.isArray(src.tiles) ? src.tiles : [];
  out.tiles = tiles.slice(0, TILES_COUNT).map(t => {
    const raw = (t && typeof t === 'object') ? t : {};
    return {
      owner: validOwner(raw.owner),
      level: int(raw.level, 0, 0, 2),
      mortgaged: !!raw.mortgaged,
      price: num(raw.price, 0, 0, 1e9),
    };
  });

  out.current = int(src.current, 0, 0, Math.max(0, out.players.length - 1));
  out.turnPlayerId = src.turnPlayerId == null ? null : validOwner(src.turnPlayerId);
  out.endWinnerId = src.endWinnerId == null ? null : validOwner(src.endWinnerId);

  // 布局必须是合法排列（0..N-1 各出现一次），否则交给 resetBoardOrder 兜底
  const order = Array.isArray(src.boardArtOrder) ? src.boardArtOrder : null;
  out.boardArtOrder = (order
    && order.length === TILES_COUNT
    && order.every((v, i) => Number.isInteger(v) && v >= 0 && v < TILES_COUNT)
    && new Set(order).size === TILES_COUNT) ? order.slice() : null;

  // 规则字段只接受已知键，并按默认值类型收敛
  out.ruleState = {};
  if (src.ruleState && typeof src.ruleState === 'object') {
    for (const key of SAVE_RULE_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(src.ruleState, key)) continue;
      const sample = Object.prototype.hasOwnProperty.call(MUTATOR_FIELDS, key)
        ? MUTATOR_FIELDS[key]
        : (key === 'narrativeSeed' || key === 'startRepPenalty' ? null : undefined);
      if (sample === undefined) continue;
      out.ruleState[key] = ruleValue(src.ruleState[key], sample);
    }
  }
  return out;
}

function inferGameOverUI() {
  const alive = G.players.filter(p => !p.bankrupt);
  if (alive.length === 0) {
    showWin('协议中断', '无人幸存');
    return;
  }
  if (G.mode === 'campaign' || G.mode === 'coop') {
    const human = G.players.find(p => !p.isAI) || G.players[0];
    const ally = G.players.find(p => p.isAI);
    // 合作模式：任一队友破产即失败
    if (G.mode === 'coop' && human && human.bankrupt) { showWin(human.name, '合作失败'); return; }
    if (G.mode === 'coop' && ally && ally.bankrupt) { showWin(ally.name, '合作失败'); return; }
    if (G.mode === 'campaign' && human && human.bankrupt) { showWin(human.name, '闯关失败'); return; }
    if (human && G.campaign >= campaignCount() - 1) {
      const r = G.mode === 'coop'
        ? evaluateCampaignCoop(human, ally, { TILES, netWorth }, G.campaign)
        : evaluateCampaign(human, { TILES, netWorth }, G.campaign);
      if (r.done) {
        if (G.mode === 'coop') {
          showWin(human.name + (ally ? ' & ' + ally.name : ''), '合作通关');
        } else {
          showCampaignEnding(human);
        }
        return;
      }
    }
  }
  if (alive.length === 1) {
    showWin(alive[0].name);
    return;
  }
  const winner = alive.reduce((a, b) => netWorth(b) > netWorth(a) ? b : a);
  showWin(winner.name);
}

function restoreGameOverUI(d) {
  const kind = d.endKind || G.endKind;
  const winnerId = d.endWinnerId != null ? d.endWinnerId : G.endWinnerId;
  const winner = winnerId != null ? G.players.find(p => p.id === winnerId) : null;

  if (kind === 'draw') {
    showWin('协议中断', '无人幸存');
    return;
  }
  if (kind === 'campaign' && winner) {
    showCampaignEnding(winner);
    return;
  }
  if (kind === 'campaignLose' && winner) {
    showWin(winner.name, '闯关失败');
    return;
  }
  if (kind === 'nuke' && winner) {
    showNukeWin(winner.name);
    return;
  }
  if (kind === 'win' && winner) {
    showWin(winner.name);
    return;
  }
  inferGameOverUI();
}

export function saveGame() {
  const data = {
    v: SAVE_VERSION,
    mode: G.mode,
    campaign: G.campaign,
    turn: G.turn || 0,
    current: G.current,
    SALARY: G.SALARY,
    STARTCAPS: G.STARTCAPS,
    targetWealth: G.targetWealth,
    difficulty: G.difficulty || 'standard',
    taxMult: G.taxMult != null ? G.taxMult : 1,
    aiBuyAggro: G.aiBuyAggro != null ? G.aiBuyAggro : 1,
    aiBidAggro: G.aiBidAggro != null ? G.aiBidAggro : 1,
    aiUpgradeChance: G.aiUpgradeChance != null ? G.aiUpgradeChance : 0.6,
    gameOver: G.gameOver,
    endKind: G.endKind || null,
    endWinnerId: G.endWinnerId != null ? G.endWinnerId : null,
    awaitingRoll: G.awaitingRoll,
    pendingTilePos: pendingTilePos(),
    turnPlayerId: G.turnPlayer ? G.turnPlayer.id : null,
    lastRoll: G.lastRoll || 0,
    activeMutatorIds: Array.isArray(G.activeMutators) ? G.activeMutators.map(m => m.id).filter(Boolean) : [],
    ruleState: Object.fromEntries(SAVE_RULE_FIELDS.map(k => [k, cloneSaveValue(G[k])])),
    boardArtOrder: TILES.map(t => t.artIndex ?? t.id),
    tiles: TILES.map(t => ({ owner: t.owner, level: t.level, mortgaged: t.mortgaged, price: t.price })),
    players: G.players.map(p => ({
      id: p.id, name: p.name, short: p.short, isAI: p.isAI, color: p.color,
      caps: p.caps, pos: p.pos, skipNext: p.skipNext, bankrupt: p.bankrupt,
      inJail: p.inJail, jailTurns: p.jailTurns, getOut: p.getOut, doubles: p.doubles,
      extraRoll: !!p.extraRoll,
      luckyUsed: !!p.luckyUsed,   // 「幸运开局」已用标记：不存档会在读档后重复发放
      moral: p.moral || 0, avatar: p.avatar || '',
      flags: Array.isArray(p.flags) ? p.flags.slice() : [],
      missionDone: Array.isArray(p.missionDone) ? p.missionDone.slice() : [],
      cards: Array.isArray(p.cards) ? p.cards.slice() : [],
      shield: p.shield || 0, marchBonus: p.marchBonus || 0,
      factionRep: p.factionRep && typeof p.factionRep === 'object' ? { ...p.factionRep } : { eagle: 0, survivor: 0, tech: 0 }
    }))
  };
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(data)); log('游戏已存档（本地 v' + SAVE_VERSION + '）'); }
  catch (e) { alert('存档失败：' + e.message); }
}

export function loadGame() {
  let raw;
  try { raw = localStorage.getItem(SAVE_KEY); } catch (e) {
    alert('读取存档失败：' + e.message);
    return;
  }
  if (!raw) { alert('没有可用存档'); return; }

  let d;
  try { d = JSON.parse(raw); } catch (e) {
    alert('存档已损坏，无法解析 JSON');
    return;
  }

  d = normalizeSave(d);
  const err = validateSave(d);
  if (err) { alert('无法读档：' + err); return; }

  // 读档会替换当前内存局面；先清掉当前局规则，缺少 v4 字段的旧档按基础规则兼容。
  resetMutatorFields(G);
  G.goodEventBonus = 0;
  G.aiCoopBonus = 0;
  G.randomStart = false;
  G.startRepPenalty = null;
  G.narrativeSeed = null;

  G.mode = d.mode || 'versus';
  G.campaign = d.campaign != null ? d.campaign : 0;
  G.turn = d.turn || 0;
  G.SALARY = d.SALARY;
  G.STARTCAPS = d.STARTCAPS;
  G.targetWealth = d.targetWealth;
  G.difficulty = d.difficulty || 'standard';
  G.taxMult = d.taxMult != null ? d.taxMult : 1;
  G.aiBuyAggro = d.aiBuyAggro != null ? d.aiBuyAggro : 1;
  G.aiBidAggro = d.aiBidAggro != null ? d.aiBidAggro : 1;
  G.aiUpgradeChance = d.aiUpgradeChance != null ? d.aiUpgradeChance : 0.6;
  G.gameOver = !!d.gameOver;
  G.endKind = d.endKind || null;
  G.endWinnerId = d.endWinnerId != null ? d.endWinnerId : null;
  G.awaitingRoll = !!d.awaitingRoll;
  G.lastRoll = d.lastRoll || 0;

  if (d.ruleState && typeof d.ruleState === 'object') {
    for (const key of SAVE_RULE_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(d.ruleState, key)) {
        G[key] = cloneSaveValue(d.ruleState[key]);
      }
    }
  }
  const mutatorIds = Array.isArray(d.activeMutatorIds) ? d.activeMutatorIds : [];
  G.activeMutators = mutatorIds
    .map(id => MUTATOR_POOL.find(m => m.id === id))
    .filter(Boolean);

  // 还原地块模板价格，避免从遗产局读档时沿用当前局的突变价格。
  resetTiles();
  if (Array.isArray(d.boardArtOrder) && d.boardArtOrder.length === TILES.length) {
    restoreBoardOrder(d.boardArtOrder);
  } else {
    // 缺布局信息的旧档：还原成原始顺序，否则地块状态会被套到上一局的随机布局上
    resetBoardOrder();
  }

  TILES.forEach((t, i) => {
    t.owner = d.tiles[i].owner;
    t.level = d.tiles[i].level;
    t.mortgaged = !!d.tiles[i].mortgaged;
    if (Number.isFinite(d.tiles[i].price) && d.tiles[i].price > 0) t.price = d.tiles[i].price;
  });

  // 必须在 restoreBoardOrder 之后取值：否则引用的是被替换掉的旧 TILES 数组中的对象
  G.pendingTile = d.pendingTilePos != null ? TILES[d.pendingTilePos] : null;

  G.players = d.players.map(p => ({
    ...p,
    // 这三个字段会原样进 innerHTML（renderPlayers / view-manage），存档可被手改，
    // 故在此统一规整：name/short 收敛为字符串，moral 收敛为有限数值。
    name: String(p.name ?? ''),
    short: String(p.short ?? ''),
    moral: Number.isFinite(Number(p.moral)) ? Number(p.moral) : 0,
    extraRoll: !!p.extraRoll,
    luckyUsed: !!p.luckyUsed,
    flags: Array.isArray(p.flags) ? p.flags.slice() : [],
    missionDone: Array.isArray(p.missionDone) ? p.missionDone.slice() : [],
    cards: Array.isArray(p.cards) ? p.cards.slice() : [],
    shield: p.shield || 0, marchBonus: p.marchBonus || 0,
    factionRep: p.factionRep && typeof p.factionRep === 'object' ? { ...p.factionRep } : { eagle: 0, survivor: 0, tech: 0 },
    tokenEl: null
  }));
  G.current = d.current;
  G.turnPlayer = d.turnPlayerId != null
    ? G.players.find(p => p.id === d.turnPlayerId) || G.players[G.current]
    : null;

  const overlay = document.getElementById('overlay');
  if (overlay) overlay.style.display = 'none';
  hideWin();
  buildTokens();
  render();
  log('已读取存档（v' + d.v + '）');
  if (G.gameOver) restoreGameOverUI(d);
  else restoreTurnUI();
}
