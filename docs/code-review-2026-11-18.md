# 废土大亨 2D 重制 · 今日 5 个提交独立代码审查（汇总报告）

- 日期：2026-11-18
- 分支：`fix/code-review-2026-11-12`（HEAD `8acde7e`，领先 `origin/master` 17）
- 范围：`260c388` / `c6cf369` / `a0bde88` / `518101e` / `8acde7e`，基线 `428da77`
- 方式：4 个并行子代理分区域审查 + 对每条结论独立验证；全程只读
- 说明：本报告由 4 份子报告合并而成。父会话在合成前中断（原因见文末「过程事故」），未改动任何文件、未提交、未 push。

---

## 1. 红线 R1–R7：全部未违反

| 红线 | 结论 | 关键证据 |
|---|---|---|
| R1 渲染层只读 `G`/`TILES` | 未违反 | diff 新增行无 `G`/`TILES` 赋值，无数组原地修改（grep 无命中） |
| R2 `SAVE_VERSION=4` + `normalizeSave` 白名单 | 未违反 | 未动 `js/state.js` / `js/view-save.js`；`SAVE_VERSION` 仍为 4 |
| R3 地块 id/artIndex/顺序 | 未违反 | 未动 `content/tiles.json` / `js/data.js` |
| R4 画质/缩放偏好不进 save | 未违反（空集） | 全仓无 `wasteland_prefs`，功能尚未实现，当前无可违反对象 |
| R5 DOM 降级路径保留 | 未违反 | `initBoardCanvas` 探测链完整；未引入必须 canvas 的新依赖 |
| R6 规则语义零改动 | 未违反 | 未动 `rules.js` / `rules-core.js` / `game.js` |
| R7 `render-parity.mjs` 可用且 0 差异 | 未违反（静态判断） | 脚本未被本批修改；新增 `strokeText` 不被录制，只会漏记不会假阳性。**未实跑，0 差异结论不可复核** |

提交链已核实：`260c388^` = `428da77`，5 个提交线性相连，逐提交文件与提交信息一致、无夹带，工作区干净。

---

## 2. 结论：能合，但需先补三项

**代码层面可以合入 master**：红线未破、规则语义未改、无运行期崩溃、无夹带。

但**不能算已验收**，合入前需先补：

1. **真机验证两项视觉**（唯一的潜在功能性风险）：
   - C2 冲击波 `vector-effect` 是否失效；
   - H1 接触阴影是否真的不可见。
2. **修 `lighting-check` 口径**，或在文档里明确标注现有 p95 口径无效、不可作验收证据，并同步 `remaster-plan.md` §2.4 的验收文字。
3. **修正文档里不可复现/夸大的数字**（§11.1、§11.2、§12.3 与提交信息口径）。

若 C2 真机验证为「越涨越粗」，则 D6b 的冲击波需回炉重做。

---

## 3. 按严重度清单

### Critical

**C1 · `scripts/lighting-check.mjs` 文字对比度门口径失效，可被构造性刷分**

三个独立缺陷叠加：

- **采样行根本不是文字行**（`:237-249`）：判据 `rowMean[k] < tileMed*0.72` 假设「底板+字形共同压暗行均」，但白色字形（L≈0.96）会**抬高**行均，于是判中的是最暗的、文字带上沿之外的艺术贴图行。用 `docs/shots/current/00-start.png` 复算：字形主体在行 43–58，脚本判中 `[40,41,42]`（白墨迹计数 0/0/0）；44 格中 **17 格**采样行内连一个 `L>0.25` 的像素都没有。对固定行 40–42 复算 p95：改造前→后 7.97→10.62（00-start）、8.03→11.58（01-round-2）——**指标升高来自方向光压暗底部，与文字底板无关**。按「含墨迹行」重算，01-round-2 最低 p95 仅 **3.88**、达标率 **84.1%**，而非文档的 100%/5.95。
- **`textRows=0 → Infinity`**（`:256`）：`cmdCheck` 把 `Infinity` 计为达标（`:316`），`Math.min` 又会自然忽略它，日志里的「识别文字行 x/y」没有任何门使用。实测 `.tmpcheck/m3-before` **6/264 格假通过**（全是 `r=1,c=0` 裂谷电站）。
- **`INK=0.25` 截断**（`:215,:245`）：`textMax`/`wholeBand` 只收 `L≤0.25`，结构性下限被钉在 `(0.9579+0.05)/(0.25+0.05)=3.36`。实测改造前后 `textMax` 3.37→3.37、`wholeBand` 3.36→3.36，**无区分度**；背景整体亮于 0.25 时样本为空 → 满分。门对「亮背景毁可读性」结构性失明。
- 与方案原文「文字对比度 ≥4.5:1」**不等价**：用 p95 而非最坏像素，且采样行非文字行。底板 α 是单调控制杆（L_art=0.5 时 α=.84→7.65:1、α=.95→13.08:1），门实测的是「底板不透明度」，不是「字 vs 贴图」。
- 影响：`docs/remaster-plan.md:417`、`docs/perf-baseline.md:513` 的「p95 最差 5.95、达标 100%」不能作为验收证据。
- 建议：用墨迹投影定位真实文字行与字形包围盒再取背景；`textRows===0` 判失败；主门改最坏像素（或明确写「p95 口径」并同步方案验收文字）；报告 α 敏感度。

**C2 · `js/fx-events.js:492-502` 冲击波 `vector-effect="non-scaling-stroke"` 与根 `<svg>` 的 WAAPI CSS transform 组合大概率失效**

- MDN 对 `non-scaling-stroke` 的定义只覆盖 SVG 自身坐标系，明确不覆盖 HTML 祖先上的 CSS transform；本环境 Chromium 44 是否把根 `<svg>` 的 CSS transform 计入 CTM **未验证**。
- 推算：旧方案视觉描边峰值 ~8–11px、均值 ≈3.07px。新方案若生效 = 恒定 3px（峰值变弱）；若**失效**，描边随 scale 线性放大：中段 4.8–12px，末段 **26–66px**——不是「粗环瞬间变细」，而是「越涨越粗」，比旧版更糟。
- 影响：核弹冲击波是结局主反馈，属明显视觉回归，静态门禁完全测不出。
- 建议：真机截一帧 t≈0.7 验证；稳妥写法是把缩放移到**内层 `<g>`**，或退回「固定视口 + 只动 opacity」。
- **未验证**：需真机。

### High

**H1 · `js/board-canvas.js:352-353` + `:272` 接触阴影在正常 Canvas 路径中被完全裁掉，不可见**

- 阴影偏移 (1.5,2)：落进格间空隙的部分在逐格拷贝源矩形 `[x,x+w]×[y,y+h]` 之外被丢弃；留在格内的部分又被 `:355` 的不透明底色盖住。像素验证：m3-before 与 current 对比，顶排横向格隙前两列平均 ΔRGB = **0.00/0.00**（纵向格隙的差异是 `shBottom/hiTop` 的 AA 渗色，不是投影）。
- 影响：`docs/perf-baseline.md:485-487`、`docs/remaster-plan.md:401-403` 声称「只在格间空隙露出右/下两条投影」，实际主路径看不到；方案 §2.4 的 AO/接触阴影未真正落地。
- 建议：① 静态层整幅上屏 `drawImage(staticCanvas,0,0,boardW,boardH)`；② 或源/目标矩形按 `castX/castY` 外扩；③ 或单独烘焙一层全棋盘投影底片。

**H2 · `css/style.css:865-875` `.csMissile` 改 scaleY 会压扁弹头并改变渐变相位**

- `::after` 9×9 圆点跟随父级纵向缩放：按 keyframes 计算 scaleY = 0.041@12% / 0.285@40% / 0.422@50% / 0.735@70% / 0.967@90%，圆点实际高度 0.4/2.6/3.8/6.6/8.7px；渐变全高绘制后压缩，中途可见底部段（偏橙红），亮尖迟到；`border-radius` 竖直半径同步压缩。旧 `height` 动画下圆点始终正圆、渐变铺满当前高度。
- 影响：过场 1.5s 内弹头明显扁，文档「视觉等价」不成立（`perf-baseline.md:425` 同类表述偏乐观）。你已声明可接受，子代理独立判断为**明显劣化**。
- 建议：拆分缩放子树（外层定位 + 内部 body scaleY + 弹头兄弟节点），或改用 `clip-path: inset()` 揭示；最低限度把渐变改纯色 / 把 `::after` 排除在缩放子树外。

**H3 · `css/style.css:297,300` `.fxMushStem` 的 scaleY 同样扭曲渐变与圆角**

- `to`-only keyframes 本身安全（不会回落，起始值由基础样式合成、`forwards` 保持终态）；但渐变全高绘制后压缩，p=0.5 时可见下半段（橙→暗红），苍白顶端要到 p≈0.9 才出现；`border-radius:4px 4px 0 0` 竖直半径随 p 压缩。
- 影响：蘑菇柄生长途中颜色分布与旧版不同，属可感知观感变化；文档写「视觉等价」不准确。
- 建议：同 H2；至少把文档措辞改为「近似，亮部出现时机推迟」。

**H4 · 基准截图版本不可钉死，文档同时把它当有效基准与废基准**

- `scripts/shot-baseline.mjs:33` 只有 `--out`，无 commit/ref；`--mode shoot` 永远渲染**当前工作树**。「baseline」只是目录名，不是版本快照。
- 时间戳：`docs/shots/states/*` = 11-17 14:06–14:09；`baseline/*` = 11-18 10:09–10:10；`current/*` = 11-18 13:13–13:14。**baseline 早于 `a0bde88` 的提交时刻（10:23）**。
- 因此 `perf-baseline.md:483`「改造前基准 = HEAD `a0bde88`」无法由 `docs/shots/baseline` 佐证；同时 §11.3 又说 baseline 是「旧 states 渲染、与当前 states 不匹配」——与时间戳直接冲突（states 早于 baseline 约 20 小时且此后未变）。真正失配源更可能是**代码版本**，文档却归因成 states。
- 建议：给 `shot-baseline` 加 `--ref`，文档标注 baseline 对应代码版本；统一口径。

### Medium

**视觉 / UI**

- **M1 · `css/board-v2.css:150-152` + `541-543` tpPulse 金光从瞬时脉冲变永久常驻**：`view-core.js:279-281` 每次 `syncActivePreview()` 都 remove+reflow+add `tpPulse`，全仓无永久移除路径；首次加类后 `.tpBody` 基础 `box-shadow` 永久保留，RM 块只写 `animation:none` 不清 box-shadow。超出「动画降级」的持久 UI 变化。建议加 `animationend`/超时移除，或 RM 显式 `box-shadow:none`，并在 docs 明示。
- **M2 · `css/style.css:879` `.csKeyDot` 在 RM 下仍不可见**：不是 opacity 问题（RM 已覆盖 `opacity:1`），而是同规则 `height:auto` 让空 `<span>`（`js/cutscene.js:52`）塌成 0 高。**D6b 前就存在**，但 D6b 把它变成「opacity 已修好却仍看不见」的更隐蔽状态。建议 RM 规则单独写 `height:14px`。
- **M3 · `js/fx.js:316-321` `pulseRow()` 仍以 WAAPI 动 `background`，不受 RM 约束**：全 js 目录唯一残留的 paint 属性 WAAPI；`canAnimate` 不判 RM。建议改合成器属性或 `if (RM) return;`。
- **M4 · 剩余 paint 类 transition 未纳入白名单**：`css/board-v2.css:179`（tile hover box-shadow）、`css/style.css:84`（filter/background-image）、`css/style.css:303`（`#board.board-nuked` 2.4s filter，核弹后必跑）。建议明确「白名单只管 keyframes」或一并列管。

**测量 / 门禁**

- **M5 · `scripts/css-anim-audit.mjs:331-351,359-374` 可被绕过 / 误报，覆盖面小于宣称**：`@KEYFRAMES`、`@-webkit-keyframes` 漏报；属性名大小写误报（`TRANSFORM` 判违规）；字符串内花括号会提前结束配对、静默吞掉后续声明。只读 `css/*.css` 顶层，不扫 `www/css/*`、tracked 的 `test/layout-b-preview/css/style.css`，也不管 WAAPI 与 transition。反例均已用 `node -e` 复现。`perf-baseline.md:450`「全仓已无例外」据此不成立。
- **M6 · `scripts/css-anim-probe.mjs` 方法学系统性污染数字**：固定先 A 后 B、单次采样；B 段同时关 transition；关动画把属性打回基础值；async 事件漏计、嵌套 complete 时长重复累加；`cdp.on` 监听器只增不减，B 的事件会塞进 A 的 chunks。结论：「idle Paint 0 次」**可信**；「+3.61ms/8s」属噪声量级，**不可当验收阈值**。
- **M7 · `lighting-check.mjs:116-128,270-280` geom 不记视口、check 不校验尺寸/状态**：geom 无 viewport/state/dpr（dpr 记了不用）；`cmdCheck` 从不比较 PNG 尺寸或捕获视口；`rgbAt`/`textContrast` 无越界钳制；A/B 文件名数量不一致时 `ea[idx]` 为 undefined 崩溃。换分辨率/state 套用会静默错位。
- **M8 · `lighting-check.mjs:214,237` 扫描窗只覆盖底部约 18 行**：`band=max(6,round(min(cellW,cellH)*0.30))=18`，扫描 `k∈[h-20,h-2]`；两行名第一行基线在 `h-2-lh≈38–39`，落在窗外。多行文字只测到最后一行附近，配合 C1 实际测量区与文字错位。
- **M9 · `lighting-check.mjs:184` 方向性采样带 0.05 与实现 `bandRatio=0.065` 不一致**：同 geom 复算 0.05→Δtop +0.0191、顶边符号 87.9%；0.065→+0.0202、**94.7%**。文档 `perf-baseline.md:510-512` 的 87.9% 来自偏窄的采样带。建议从 `LIGHT.bandRatio` 导出常量共用。
- **M10 · `js/board-canvas.js:511-514` 文字底板对 CJK ascender 略短；`[押]` 红字可能 <4.5 且不在口径内**：底板顶边 `y0+k*lh-fs*0.86`，加描边外沿后顶部约 1.5–2px 悬在底板外；`#d05a4a` 亮度 0.212，若底板下贴图 `L_u>0.04`，α=.84 时红字对比度即 <4.5；而脚本 `TEXT_RGB` 固定 `#f8fbf9`，红字 `L<0.25` 不被当墨迹排除，实际未测。
- **M11 · `js/board-canvas.js:302-303` 注释声称与 DOM `.tile-v2` box-shadow 同源，数值不符**：DOM 为 hiTop .06 / shBottom .35 / cast .28，`LIGHT` 为 .26/.42/.42，强度差 1.2–4.3 倍；DOM 也无文字底板/描边。R5/R7 的「两条路径一致」判断会被高估。

**测试覆盖**

- **M12 · M2.2 `trimFxLayer` 新逻辑在 `npm test` 中完全不执行**：`scripts/dom-stub.mjs:118-129` 无 `documentElement` → `fx-env.js:12` `DOM_READY=false` → `initFx()` 直接 return，`trimFxLayer()` 因 `layer=null` 直接 return；`#log` 无父节点 → chips/search 从不创建。`FX_HARD_LIMIT` 两段式、`candidate.remove()`、搜索隐藏摘要、摘要跳过过滤均无自动回归。建议给桩补 `documentElement` 与带 `insertBefore` 的父节点，或新增针对性用例。
- **M13 · `FX_HARD_LIMIT` 不是实际硬顶**：`js/fx.js:38` `hard = Math.max(FX_HARD_LIMIT, limit + 60)`；文档写「`FX_HARD_LIMIT = limit + 60` 硬顶」。当前 18 处调用全无参，恒为 180，无实际偏差；但调用方传 `limit>120` 即失真。建议改文档或改名。

**文档一致性**

- **M14 · §11.2「环带 5/6 张 0 差异」不可复现**：`shot-diff.mjs:37-78` 只逐像素比整幅 1600×900，全仓无「环带裁剪」实现；唯一留存报告 `docs/shots/current/diff/diff-report.json`（10:13）是 6/6 全差、整幅 ~1.9%、maxDelta 42–95，与文档不符，且其 `b` 目录已被覆盖。
- **M15 · §12.3「改造前 整带最亮像素 1.17–1.33」不可能由所提交脚本产生**：`bandMax` 只在 `L≤0.25` 时更新，`wholeBand` 最小值被钉在 3.36；要得 1.17 需 `bandMax≈0.816`，代码永不写入。该文件无更早 git 版本，属未提交中间版本或手工估算。
- **M16 · §11.1「全仓已无例外」夸大**：应限定为「`css/*.css` 内 48/48」；审计实跑与文档一致，夸大只在措辞。
- **M17 · §12 数字与代码口径偏差**：§12.1 说光照带宽 = 短边 ×0.065，而测量带是 ×0.05；§12.1 标题写「全部落在静态烘焙层」，但文字底板/描边在 `drawTileName()` **每帧**绘制，§12.4 性能表也未列这部分成本。
- **M18 · 提交信息与文档数字不一致**：`260c388` 称 DOM `851→644`，`perf-baseline.md` §9.1 为 `636/661`；`c6cf369` 称「剩余 14 个瞬态 keyframes」，§10.5 自述实际 15 个。

### Low（压缩清单）

- **审计脚本**：上报行号漂移最多 10 行（`stripComments` 删换行后算行号）；门禁未接 CI（`.github/workflows/test.yml` 只跑 `npm test`，`package.json` 无 audit 脚本）。
- **probe 脚本**：默认 `--out` 写盘；强制 1920×1080 与真实窗口不同；无重试/无游戏状态校验；`--no-launch` 选页逻辑宽松。
- **文档措辞**：`perf-baseline.md:425/427/450/457` 比实现/证据乐观；§12.2 未给出 0.72 系数；§10.3 跨不同窗口直接相减（+456ms/5s → +1.0ms/8s）。
- **过场时序**：`.csKeyOn` 改基础终态后，延迟期颜色提前（延迟期即显橙，旧版为灰）；冲击波整体偏移约 20px（`.fxShockwave` 的 `margin:-20px` 与 WAAPI `translate(-50%,-50%)` 叠加，**既有问题**）。
- **渲染健壮性**：移除 shadow 收尾重置后当前无实际泄漏，但 `lineJoin/lineWidth/strokeStyle/textAlign/textBaseline` 不再复原，依赖调用顺序；`fitCache` 键漏 `fontFamily`；缓存 `>=512` 整体清空偏粗暴（首帧约 0.9k 次 `measureText`，稳态 0）。
- **视图层**：`view-core.js:416-417` 注释被本提交自己推翻（称桩不实现 `parentNode`，实际已新增）；条目判定用 `className.indexOf('logEntry')` 子串而非 token（当前无碰撞）；`data-role="summary"` 是死元数据；`#log div` 收窄为 `#log .logEntry`（将来非 entry 子节点会丢基础样式）；`logSearching` 只挂 `input` 事件；dom-stub 的 `removeChild`/`insertBefore` 静默吞错、`prepend` 400 上限为桩专有。

---

## 4. 文档数字可复现性

| 项目 | 结论 |
|---|---|
| 提交链 / baseline / 领先 17 / 无夹带 / 工作区干净 | **已核实** |
| `smoke.test.mjs`、`balance-probe`、`subtype-test` | **已实跑，全绿** |
| `css-anim-audit` 48/0 | **已实跑，与文档一致**（但门本身可绕过，见 M5） |
| `npm test` 全量 | **未整体复跑** |
| `render-parity` 0 差异 | **未跑**（R7 仅静态判断） |
| `lighting-check` 全部数字（p95 5.95 / 达标 100% / 3.37 / 1.17–1.33） | **口径失效或不可复现**（C1 / M15） |
| `shot-diff` 环带 5/6 张 0 差异 | **不可复现**（M14） |
| `css-anim-probe` +3.61ms/8s | **不可当结论**（M6）；「Paint 0 次」可信 |
| 长局 DOM 851→644 | **与文档 636/661 不一致**（M18） |

---

## 5. 是否存在「为达标而调整口径」

**是，明确存在。** `lighting-check.mjs` 的口径（文字行反推 0.72 判据、`INK=0.25` 截断、p95 取背景）与方案原文「文字对比度 ≥4.5:1」不等价，且：

- 采样行不是文字行（C1-a）；
- `textRows=0` 直接满分（C1-b，已实测假通过）；
- 底板 α 是单调控分杆（C1-c）。

文档把该口径的产出写成验收证据。**这是本次审查最需要正视的一条**——不是代码 bug，但验收证据链不可靠。

---

## 6. 需要人工确认 / 未验证

- **真机**：冲击波 t≈0.7 一帧（C2）；接触阴影实际观感（H1）；`[押]` 红字对比度（M10）；盲测/手玩。
- **未实跑**：`shot-diff`、`css-anim-probe`、`perf-probe`（子代理只读约束）。`npm test`、`render-parity`、`lighting-check` 已在修复轮复跑（见 §8）。
- **不可考**：`docs/shots/baseline`/`current` 生成时的确切代码版本（无 ref 参数、产物未入库）。
- `vector-effect` 在 Chromium 44 对根 `<svg>` CSS transform 的实际行为。

---

## 7. 过程事故（为什么是合并而不是原会话交付）

父会话在 15:08:54 自己执行 sharp 命令，把 560×40 裁切 **`.resize(3)`** → 生成 3×1 像素的 `pill-before.png` / `pill-current.png`（各 96 字节），随后 `Read` 该图，图片块进入上下文。此后每轮请求重放该图，provider 返回 400 `invalid_parameter`（`Image too small (area=3px)`，`retryable=false`）。你 15:12 的两条消息同样被打回，会话进入 error 状态。4 个子代理报告在事故发生前已全部完成，未受影响；只读约束未被破坏（未改任何文件）。

---

## 8. 修复记录（2026-11-18，本会话）

按「先证据链、后视觉」的顺序修；未改游戏规则语义，未提交、未 push。

### 8.1 已修

| 项 | 改动 | 验证 |
|---|---|---|
| **C1** 对比度门口径 | `lighting-check.mjs`：文字行改为**墨迹聚类**（行内亮像素 L>0.5，从底部向上、允许 ≤2 行间隙）+ 字形列包围盒；背景取底板**中位**；`textRows=0` 返回 0（判不达标），不再 fail-open | 实跑 `.tmpcheck/m3-before` vs `docs/shots/current`：最差 4.40:1、达标 98.9%、识别失败 0/264 |
| **M7** geom 视口 | `geom` 记录 `viewport`/`state`；`check` 校验 PNG 尺寸与 A/B 文件名集合 | 重新生成 geom 后实跑通过 |
| **M8** 扫描窗 | 由「底部 18 行」改为墨迹聚类，多行名上部行可覆盖 | 同上 |
| **M9** 采样带 | 方向性采样带 0.05 → **0.065**（与 `LIGHT.bandRatio` 一致） | 顶边符号正确率 87.9% → **94.7%** |
| **M5/L1/L2** 审计门 | `css-anim-audit.mjs`：正则大小写不敏感 + 识别 `@-webkit-keyframes`；字符串/注释感知（保留换行，行号不漂移）；属性名小写比较；覆盖面加 `www/css` 与 `test/layout-b-preview/css`；接进 `pretest` 与 `npm run audit:css` | 反例自测：`@KEYFRAMES`/`@-webkit-keyframes` 命中、`TRANSFORM` 不误报、字符串内 `}}` 不再吞声明；仓库实跑 5 文件 / 97 keyframes / 违规 0 |
| **M12** 测试覆盖 | `dom-stub.mjs` 补 `documentElement`、`createElementNS`、`getAnimations`、`hidden`，并给 `#log` 带 `insertBefore` 的父节点；`smoke.test.mjs` 增加 FX 层淘汰回归 | `npm test` 通过（含新回归：装饰节点压到 limit 下、受保护节点硬顶内不淘汰） |
| **M2** RM 圆点 | `css/style.css` RM 块单独给 `.csKeyDot{height:14px}`（空 span 在 `height:auto` 下会塌成 0） | 静态检查 |
| **M3** pulseRow | `js/fx.js` 加 `if (RM) return`（全 js 仅存的 paint WAAPI） | 静态检查 |
| **M11/M13/L12** 注释 | `board-canvas.js` 光照注释（与 DOM 不同源、留 M3b）、`fx.js` 硬顶口径、`view-core.js` 摘要注释 | — |
| **L9** fitCache 脏读 | `board-canvas.js` `fitCache` 键补 `fontFamily`（换字体栈不再脏读） | 静态检查 |
| **H4** 基准版本 | `shot-baseline.mjs` 记录 `commit` 到 manifest，新增 `--ref` 校验 | 语法检查 |
| **M14–M18** 文档 | `perf-baseline.md` / `remaster-plan.md`：修正对比度口径与数字、方向性 94.7%、环带结论标「待复核」、baseline 归因、审计覆盖面 | — |

### 8.2 未修（需你决定 / 需真机）

- **C2 冲击波 `vector-effect`**：需真机截 t≈0.7 一帧判断是否失效；若失效需把缩放移到内层 `<g>`。
- **H1 接触阴影未落地**：需改静态层为上屏/外扩/单独烘焙，涉及性能与裁切，需真机验证。
- **H2/H3 scaleY 压扁弹头 / 蘑菇柄**：`csMissile` 你已声明可接受；`fxMushStem` 同类。是否改揭示方案由你定。
- **M1 tpPulse 常驻辉光**、**M4 paint transition 未列管**：产品/口径决定。
- **M10 底板对 CJK ascender 略短、`[押]` 红字**：需改底板几何并把红字纳入口径。
- **M6 probe 方法学**：需 A/B/A 交替 + 多次取中位数，工作量大。
- **未实跑**：`shot-diff`、`css-anim-probe`、`perf-probe`。`render-parity` 已复跑：**语义差异 0（R7 通过）**。
