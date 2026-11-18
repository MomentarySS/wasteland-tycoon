#!/usr/bin/env node
/**
 * scripts/lighting-check.mjs —— M3 光照模型的验收工具（不改应用代码）
 *
 * 方案 remaster-plan.md §M3 的验收要求：
 *   ① 地块文字对比度 ≥ 4.5:1
 *   ② 所有档位（含 reduced-motion）下状态可读
 *   ③ 「不再像贴纸」——需要有可量化的方向光证据
 *
 * 本脚本提供两条：
 *   A. 方向性：对**同一份局面**的前后两张截图，逐格比较四条边的平均亮度差。
 *      画面内容（贴图）在两张图里相同，因此差值只剩光照的贡献：
 *      顶/左应为正（受光），底/右应为负（背光）。用 Δ 而不用绝对亮度，
 *      是为了抵消「某些贴图本身上亮下暗」的干扰。
 *   B. 对比度：文字色 #f8fbf9（drawTileName 的字色）vs 文字实际占据的底板亮度
 *      （从图像反推文字行 + 字形包围盒，取底板亮度中位），按 WCAG 相对亮度公式算比值。
 *
 * 用法：
 *   node scripts/lighting-check.mjs geom --state 01-round-2 --out .tmpcheck/geom.json
 *   node scripts/lighting-check.mjs check --geom .tmpcheck/geom.json --a <改造前目录> --b <改造后目录>
 *
 * 几何来源与应用同源：--cell-w / --cell-h / --gap（:root computed style）+ #boardInner 矩形，
 * 与 js/board-metrics.js 的 getCellMetrics() / getTileRect() 同一套数据。
 */

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WWW_INDEX = path.join(ROOT, 'www', 'index.html');
const STATES_DIR = path.join(ROOT, 'docs', 'shots', 'states');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const argv = process.argv.slice(2);
function argVal(name, def) {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
}
const CMD = argv[0] || 'check';
function log(s) { process.stdout.write(String(s) + '\n'); }

// ---------------- CDP（与 shot-baseline / render-parity 同构） ----------------
class Cdp {
  constructor(wsUrl) { this.ws = new WebSocket(wsUrl); this.id = 0; this.pending = new Map(); }
  async open() {
    await new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; });
    this.ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && this.pending.has(m.id)) { this.pending.get(m.id)(m); this.pending.delete(m.id); }
    };
  }
  send(method, params = {}) {
    return new Promise((res, rej) => {
      const id = ++this.id;
      this.pending.set(id, (m) => (m.error ? rej(new Error(method + ': ' + JSON.stringify(m.error))) : res(m.result)));
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() { try { this.ws.close(); } catch (_) {} }
}

async function launch() {
  const require = createRequire(import.meta.url);
  const electronBin = require('electron');
  const PORT = parseInt(argVal('port', '9700'), 10) || 9700;
  const proc = spawn(electronBin, [
    '.', `--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(ROOT, '.tmp-light-profile')}`,
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
  ], { stdio: ['ignore', 'pipe', 'pipe'], cwd: ROOT, windowsHide: true });
  let targets = null;
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/json/list`); if (r.ok) { targets = await r.json(); break; } } catch (_) {}
    await sleep(250);
  }
  if (!targets) { proc.kill(); throw new Error('CDP 端口无响应'); }
  const page = targets.find((t) => t.type === 'page');
  const cdp = new Cdp(page.webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  const ev = async (expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('页面执行异常: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
    return r.result ? r.result.value : undefined;
  };
  return { proc, cdp, ev };
}

async function cmdGeom() {
  if (!existsSync(WWW_INDEX)) throw new Error('www/index.html 不存在，请先跑 node scripts/sync-www.mjs');
  const out = path.resolve(argVal('out', '.tmpcheck/geom.json'));
  const stateArg = argVal('state', '');
  const stName = stateArg || readdirSync(STATES_DIR).find((f) => f.endsWith('.state.json')).replace('.state.json', '');
  const st = JSON.parse(readFileSync(path.join(STATES_DIR, stName + '.state.json'), 'utf8'));

  const { proc, cdp, ev } = await launch();
  const vw = parseInt(argVal('width', '1600'), 10), vh = parseInt(argVal('height', '900'), 10);
  try {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: vw, height: vh,
      deviceScaleFactor: 1, mobile: false,
    });
    // 与截图口径一致：关掉 CSS/WAAPI 动画，避免相位进几何测量
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await cdp.send('Page.navigate', { url: 'file:///' + WWW_INDEX.replace(/\\/g, '/') });
    for (let i = 0; i < 120; i++) {
      if (await ev(`!!(document.querySelector('#startBtn') || document.querySelector('#loadBtn'))`).catch(() => false)) break;
      await sleep(250);
    }
    await ev(`(() => { localStorage.setItem('wasteland_save', ${JSON.stringify(st.save)}); return true; })()`);
    await ev(`(() => { const b=document.querySelector('#loadBtn'); if(b) b.click(); return true; })()`);
    await sleep(parseInt(argVal('settle', '3500'), 10));
    const geom = await ev(`(() => {
      const inner = document.getElementById('boardInner');
      if (!inner) return null;
      const r = inner.getBoundingClientRect();
      const cs = getComputedStyle(document.documentElement);
      return {
        left: r.left, top: r.top, width: r.width, height: r.height,
        cellW: parseFloat(cs.getPropertyValue('--cell-w')) || 0,
        cellH: parseFloat(cs.getPropertyValue('--cell-h')) || 0,
        gap: parseFloat(cs.getPropertyValue('--gap')) || 0,
        dpr: window.devicePixelRatio || 1,
      };
    })()`);
    if (!geom || !geom.cellW || !geom.cellH) throw new Error('几何读取失败：' + JSON.stringify(geom));
    // 记录视口与局面：check 时校验截图尺寸，避免换分辨率/换 state 静默错位（M7）
    geom.viewport = { width: vw, height: vh, dpr: 1 };
    geom.state = stName;
    writeFileSync(out, JSON.stringify(geom, null, 2));
    log(`几何已写入 ${out}`);
    log(JSON.stringify(geom));
  } finally {
    cdp.close();
    proc.kill();
  }
}

// ---------------- 像素分析 ----------------
// 棋盘固定 12×12，只有外环 44 格是地块（inner 10×10 是背景）。
// 不从 js/data.js 取 positions：那是应用运行时由 loadContent() 填充的，Node 侧导入是空数组。
const N = 12;
const RING_CELLS = [];
for (let r = 0; r < N; r++) {
  for (let c = 0; c < N; c++) {
    if (r === 0 || r === N - 1 || c === 0 || c === N - 1) RING_CELLS.push([r, c]);
  }
}

const TEXT_RGB = [0xf8, 0xfb, 0xf9]; // drawTileName 的字色

function lum(r, g, b) {
  const f = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
const L_TEXT = lum(...TEXT_RGB);

async function loadRaw(file) {
  return sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
}
function rgbAt(info, data, x, y) {
  const i = (y * info.width + x) * info.channels;
  return [data[i], data[i + 1], data[i + 2]];
}
/** 矩形带内的平均相对亮度 */
function bandLum(img, x0, y0, x1, y1) {
  const { info, data } = img;
  let sum = 0, n = 0;
  for (let y = Math.max(0, Math.round(y0)); y < Math.min(info.height, Math.round(y1)); y++) {
    for (let x = Math.max(0, Math.round(x0)); x < Math.min(info.width, Math.round(x1)); x++) {
      sum += lum(...rgbAt(info, data, x, y)); n++;
    }
  }
  return n ? sum / n : 0;
}
const median = (arr) => {
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** 逐格四条边的亮度（同一张图内），返回每格四项 */
function edgeLums(img, geom) {
  // 与 board-canvas.js 的 LIGHT.bandRatio 保持一致（0.065），否则方向性采样灵敏度被稀释（M9）
  const band = Math.max(1, Math.round(Math.min(geom.cellW, geom.cellH) * 0.065));
  const out = [];
  for (let i = 0; i < RING_CELLS.length; i++) {
    const [r, c] = RING_CELLS[i];
    const x = geom.left + c * (geom.cellW + geom.gap);
    const y = geom.top + r * (geom.cellH + geom.gap);
    const w = geom.cellW, h = geom.cellH;
    out.push({
      i,
      top: bandLum(img, x, y, x + w, y + band),
      left: bandLum(img, x, y, x + band, y + h),
      bottom: bandLum(img, x, y + h - band, x + w, y + h),
      right: bandLum(img, x + w - band, y, x + w, y + h),
    });
  }
  return out;
}

/**
 * 文字对比度：字色 vs 文字实际占据区域的背景亮度。
 *
 * 先**从图像反推文字行**：字色 #f8fbf9 的相对亮度 ≈0.958，底板合成后 ≈0.02–0.16，
 * 因此「行内亮像素（L>0.5）」即字形墨迹。取最底部一个墨迹行，向上连续聚类
 * （允许 ≤2 行间隙，跨过字形间墨迹较少的行），得到文字块；再取这些行的字形列包围盒，
 * 只在包围盒内、排除墨迹后取背景。多行名字的上部行因此也能覆盖到。
 *
 * 报三个数：
 *  - text：主口径，包围盒内背景亮度的**中位值** —— 底板估计。抗锯齿边缘（0.2–0.5）
 *    是非墨迹里的少数，用中位可稳定落在底板簇内；真最大值会被 1px 边缘主导。
 *  - textMax：同一包围盒内背景亮度的最大值（最坏像素，含边缘，偏保守）
 *  - wholeBand：整个底部文字带的真实最亮像素（上限参考，含文字未覆盖的贴图）
 *
 * 文字行识别失败（textRows=0）时 text/textMax 返回 0 —— 计为不达标，
 * 不再像旧版那样返回 Infinity 被误判为满分。
 */
function textContrast(img, geom) {
  const band = Math.max(6, Math.round(Math.min(geom.cellW, geom.cellH) * 0.30));
  const INK = 0.5; // 字色 L≈0.958，底板 L≈0.02–0.16；0.5 分开墨迹与背景
  const out = [];
  for (let i = 0; i < RING_CELLS.length; i++) {
    const [r, c] = RING_CELLS[i];
    const x = Math.round(geom.left + c * (geom.cellW + geom.gap));
    const y = Math.round(geom.top + r * (geom.cellH + geom.gap));
    const w = Math.round(geom.cellW), h = Math.round(geom.cellH);
    const x0 = x + 2, x1 = x + w - 2;
    const cols = x1 - x0;
    const rowLum = [];
    for (let yy = y; yy < y + h; yy++) {
      const arr = [];
      for (let xx = x0; xx < x1; xx++) arr.push(lum(...rgbAt(img.info, img.data, xx, yy)));
      rowLum.push(arr);
    }
    // 1) 每行墨迹（亮像素）计数
    const inkRow = rowLum.map((arr) => {
      let n = 0;
      for (const L of arr) if (L > INK) n++;
      return n;
    });
    // 2) 从最底部的墨迹行向上聚类文字块（允许 ≤2 行间隙，跨过字形间墨迹较少的行）
    let k = h - 1;
    while (k >= 0 && inkRow[k] < 1) k--;
    const textRows = [];
    if (k >= 0) {
      let miss = 0;
      for (; k >= 0; k--) {
        if (inkRow[k] >= 1) { textRows.push(k); miss = 0; }
        else { miss++; if (miss > 2) break; }
      }
      textRows.sort((a, b) => a - b);
    }
    const inText = new Set(textRows);
    // 3) 字形列包围盒
    let c0 = cols, c1 = -1;
    for (const kk of textRows) {
      const arr = rowLum[kk];
      for (let xx = 0; xx < cols; xx++) if (arr[xx] > INK) { if (xx < c0) c0 = xx; if (xx > c1) c1 = xx; }
    }
    // 4) 背景 = 文字行 × 包围盒内、非墨迹像素
    const bg = [];
    let bandMax = 0;
    const bandTop = Math.max(0, h - band);
    for (let kk = 0; kk < h; kk++) {
      const arr = rowLum[kk];
      const inBand = kk >= bandTop;
      for (let xx = 0; xx < cols; xx++) {
        const L = arr[xx];
        if (inBand && L > bandMax) bandMax = L;
        if (!inText.has(kk)) continue;
        if (c1 >= 0 && xx >= c0 && xx <= c1 && L <= INK) bg.push(L);
      }
    }
    bg.sort((a, b) => a - b);
    // 主口径取中位：底板是大片暗色簇（L≈0.00–0.15），抗锯齿边缘是 0.2–0.5 的少数尾部。
    const p50 = bg.length ? bg[Math.min(bg.length - 1, Math.floor(bg.length * 0.50))] : 0;
    const mx = bg.length ? bg[bg.length - 1] : 0;
    out.push({
      i,
      textRows: textRows.length,
      text: bg.length ? (L_TEXT + 0.05) / (p50 + 0.05) : 0,
      textMax: bg.length ? (L_TEXT + 0.05) / (mx + 0.05) : 0,
      wholeBand: bandMax ? (L_TEXT + 0.05) / (bandMax + 0.05) : Infinity,
    });
  }
  return out;
}
const range = (a, b) => Array.from({ length: Math.max(0, b - a) }, (_, k) => a + k);

async function cmdCheck() {
  const geomPath = path.resolve(argVal('geom', '.tmpcheck/geom.json'));
  const dirA = path.resolve(argVal('a', ''));
  const dirB = path.resolve(argVal('b', 'docs/shots/current'));
  if (!existsSync(geomPath)) throw new Error('缺几何文件：' + geomPath + '（先跑 geom 子命令）');
  const geom = JSON.parse(readFileSync(geomPath, 'utf8'));
  if (!geom.viewport || !geom.viewport.width || !geom.viewport.height) {
    throw new Error('几何文件缺少 viewport（M7）：请用新版 geom 子命令重新生成 ' + geomPath);
  }
  const files = readdirSync(dirA).filter((f) => f.endsWith('.png')).sort();
  const filesB = readdirSync(dirB).filter((f) => f.endsWith('.png')).sort();
  if (!files.length) throw new Error('目录没有 PNG：' + dirA);
  if (!filesB.length) throw new Error('目录没有 PNG：' + dirB);
  const setA = new Set(files), setB = new Set(filesB);
  const onlyA = files.filter((f) => !setB.has(f)), onlyB = filesB.filter((f) => !setA.has(f));
  if (onlyA.length || onlyB.length) {
    throw new Error('A/B 文件名不一致：仅 A ' + (onlyA.join(',') || '无') + '；仅 B ' + (onlyB.join(',') || '无'));
  }
  const expectW = Math.round(geom.viewport.width * geom.dpr);
  const expectH = Math.round(geom.viewport.height * geom.dpr);

  log('== A. 方向性（Δ = 改造后 − 改造前，平均相对亮度）==');
  const perFile = [];
  const sign = [0, 0, 0, 0];
  let signOk = 0, total = 0;
  for (const f of files) {
    const [A, B] = await Promise.all([loadRaw(path.join(dirA, f)), loadRaw(path.join(dirB, f))]);
    for (const [tag, im] of [['A', A], ['B', B]]) {
      if (im.info.width !== expectW || im.info.height !== expectH) {
        throw new Error(`${f} ${tag} 图尺寸 ${im.info.width}×${im.info.height} 与 geom 视口 ${expectW}×${expectH} 不符（换分辨率/换 state 会静默错位）`);
      }
    }
    const ea = edgeLums(A, geom), eb = edgeLums(B, geom);
    const mean = (k) => eb.reduce((s, e, idx) => s + (e[k] - ea[idx][k]), 0) / eb.length;
    const d = { top: mean('top'), left: mean('left'), bottom: mean('bottom'), right: mean('right') };
    log(`  ${f}：Δtop ${d.top >= 0 ? '+' : ''}${d.top.toFixed(4)}  Δleft ${d.left >= 0 ? '+' : ''}${d.left.toFixed(4)}  `
      + `Δbottom ${d.bottom >= 0 ? '+' : ''}${d.bottom.toFixed(4)}  Δright ${d.right >= 0 ? '+' : ''}${d.right.toFixed(4)}`);
    perFile.push(d);
    for (let k = 0; k < eb.length; k++) {
      total++;
      const dt = eb[k].top - ea[k].top, dl = eb[k].left - ea[k].left;
      const db = eb[k].bottom - ea[k].bottom, dr = eb[k].right - ea[k].right;
      if (dt > 0) sign[0]++;
      if (dl > 0) sign[1]++;
      if (db < 0) sign[2]++;
      if (dr < 0) sign[3]++;
      if (dt > 0 && dl > 0 && db < 0 && dr < 0) signOk++;
    }
  }
  const mm = (k) => perFile.reduce((s, v) => s + v[k], 0) / perFile.length;
  log(`  合计：Δtop ${mm('top').toFixed(4)} / Δleft ${mm('left').toFixed(4)} / Δbottom ${mm('bottom').toFixed(4)} / Δright ${mm('right').toFixed(4)}`);
  log(`  各边符号正确率：顶>0 ${(sign[0] / total * 100).toFixed(1)}%   左>0 ${(sign[1] / total * 100).toFixed(1)}%`
    + `   底<0 ${(sign[2] / total * 100).toFixed(1)}%   右<0 ${(sign[3] / total * 100).toFixed(1)}%`);
  log(`  四边同时正确：${signOk}/${total}（${(signOk / total * 100).toFixed(1)}%）—— 逐格全对易被图标/产权条等覆盖物干扰，看上面四行`);

  log('\n== B. 文字对比度（WCAG，字色 #f8fbf9；主口径 = 字形包围盒内底板亮度中位）==');
  const allT = [], allTm = [], allW = [];
  let noText = 0, cellTotal = 0;
  for (const f of files) {
    const B = await loadRaw(path.join(dirB, f));
    if (B.info.width !== expectW || B.info.height !== expectH) {
      throw new Error(`${f} B 图尺寸 ${B.info.width}×${B.info.height} 与 geom 视口 ${expectW}×${expectH} 不符`);
    }
    const rs = textContrast(B, geom);
    const t = rs.map((o) => o.text), tm = rs.map((o) => o.textMax), w = rs.map((o) => o.wholeBand);
    allT.push(...t); allTm.push(...tm); allW.push(...w);
    noText += rs.filter((o) => o.textRows === 0).length;
    cellTotal += rs.length;
    log(`  ${f}：底板 最差 ${Math.min(...t).toFixed(2)} / 中位 ${median(t).toFixed(2)}`
      + `   |  包围盒最大值 最差 ${Math.min(...tm).toFixed(2)}（最坏像素）`
      + `   |  整带参考 最差 ${Math.min(...w).toFixed(2)}`
      + `   （识别文字行 ${rs.filter((o) => o.textRows > 0).length}/${rs.length}）`);
  }
  const p = (arr, th) => (arr.filter((v) => v >= th).length / arr.length * 100).toFixed(1);
  log(`  总体底板：最差 ${Math.min(...allT).toFixed(2)} / 中位 ${median(allT).toFixed(2)}`
    + `   |  包围盒最大值：最差 ${Math.min(...allTm).toFixed(2)}`);
  log(`  文字行识别失败：${noText}/${cellTotal}（计为不达标）`);
  log(`  底板口径达标率：≥4.5:1 → ${p(allT, 4.5)}%   ≥3:1 → ${p(allT, 3)}%`);
}

if (CMD === 'geom') await cmdGeom();
else await cmdCheck();