# MODDING.md — 二开索引（新增策略 / 干员）

本项目支持通过 `custom/` 与 `public/custom-assets/` **完全隔离原版文件**热加载新策略与新干员（`server/custom.js` 启动及热重载时内存合并，`/data/*.json` 与 `/custom-kits.js` 返回 `Cache-Control: no-store`）。

## 1. 目录速览

| 目录 / 文件 | 职责 |
|---|---|
| `custom/` | 自定义配置入口：`config.json`（总开关与开局测试席）、`bands.json`（策略）、`operators/<opId>/{operator.json,kit.js}`（干员与技能） |
| `public/custom-assets/` | 自定义静态资源：`bands/<bandId>.png`、`<opId>/`（头像/立绘/技能图标/GIF 拆帧精灵图） |
| `public/dev/editor.{html,js}` | 本机可视化 DIY 干员工作台（仅限 loopback 访问） |
| `data/` | 原版静态数据（勿直接改写）：`bands.json`、`chess.json`、`garrisons.json`、`bonds.json`、`effects.json`、`assets.json`、`config.json` |
| `public/assets/` | 原版静态资源（`.gitignore` 忽略，本地抓取）：`band/`、`char/{avatar,portrait}/`、`skill/`、`spine/` |
| `server/custom.js` | 自定义内容读取、语法校验（`validateModuleSyntax`）、内存合并（`mergeCustomIntoData`）与热重载 |
| `server/match/` | 局外对局引擎：`Match.js`、`PlayerState.js`、`effectsMeta.js`（钩子分发）、`gamedata.js` |
| `server/sim/` | 前后端同构战斗模拟：`Battle.js`、`professions.js`、`content/`（技能/特质/策略/盟约） |
| `shared/` | 前后端共享常量与协议：`constants.js`、`protocol.js`、`loadoutRecord.js` |
| `tools/` | 辅助工具：`unpack-gif.mjs`（GIF 2D 网格拆帧）、`stylize-band-icon.py`（策略全息头像转制） |

## 2. 新增策略（分队）路径

- **列表/血量配置（推荐隔离）**：`custom/bands.json`（键为 `bandId`，`server/custom.js` `validateBandRecord` 校验后合并进 `data.bands` / `data.effects` / `data.assets.bands`）；原版参考 `data/bands.json`。
- **开局血量结算**：`GameData.startLp(bandId)`（`server/match/gamedata.js`）直接读取 `totalHp`，与选队界面 `public/js/screens/bandDraft.js`（`allowedBands`）共用同一字段。
- **局外触发钩子**：`server/sim/content/bands/meta.js`（在 `K.<buffKey>` 注册，经 `registerMeta(registry)` 挂载；`BUILTIN_CUSTOM_BAND_BUFFS` 可兜底未进 `data/bands.json` 时的测试）。
  - 常用钩子（完整列表见 `server/match/effectsMeta.js` `HOOKS`）：`onRoundStart`、`onIncome`、`onPrepStart`、`onPrepEnd`、`onGain`、`onSold`、`onRefresh`、`onPrice`、`onBuy`、`onSpend`、`onMerge`、`onLevelUp`、`onLayers`、`onBattleStart`、`onBattleResult`。
- **局内战斗钩子**：`server/sim/content/bands/battle.js`（`BY_KEY`、`install(battle)`）。
- **最小配置示例**（`custom/bands.json`）：

```json
{
  "band_demo": {
    "bandId": "band_demo",
    "sortId": 43,
    "name": "示例分队",
    "iconId": "icon_demo",
    "avatar": "/custom-assets/bands/band_demo.png",
    "modeTypeList": ["LOCAL", "SINGLE", "MULTI"],
    "totalHp": 26,
    "effectId": "aceffect_band_demo",
    "effectName": "示例效果",
    "desc": "【示例效果】效果说明",
    "descRaw": "【示例效果】效果说明",
    "buffs": [{ "key": "your_buff_key", "bb": { "count": 2 }, "bbStr": {} }],
    "params": { "count": 2 },
    "bondIds": []
  }
}
```

## 3. 新增干员路径

- **基础面板/等阶/盟约（推荐隔离）**：`custom/operators/<opId>/operator.json`（含 `chess.<baseId>` 普通与 `chess.<goldenId>` 精锐两条完整记录；`validateChessRecord` 校验字段）；原版参考 `data/chess.json`。
- **开局测试发牌**：`custom/config.json` 中 `testBench: [{ "chessId": "<baseId>", "count": 1 }]`（或 `operator.json` 顶层 `"testBench": true`），第 1 回合由 `Match._grantCustomTestBench` 发至整备区（不占共享棋池）。
- **职业分支定义**：`server/sim/professions.js`（`PROFESSION_DEFAULTS`、`SUB`、`resolveProfile`、`KNOWN_SUBPROFESSIONS`）。
- **最小配置骨架**（`custom/operators/char_demo/operator.json`）：

```json
{
  "id": "char_demo",
  "enabled": true,
  "chess": {
    "chess_demo_a": {
      "chessId": "chess_demo_a", "baseId": "chess_demo_a", "goldenId": "chess_demo_b",
      "isGolden": false, "tier": 1, "visible": true, "isHidden": false, "isDiy": false,
      "charId": "char_demo", "name": "示例", "profession": "CASTER",
      "subProfessionId": "corecaster", "position": "RANGED",
      "bonds": ["lateranoShip"], "garrisonIds": ["garrison_16_a"],
      "price": 2, "sellPrice": 1, "upgradeNum": 3,
      "stats": { "maxHp": 1200, "atk": 450, "def": 100, "res": 15, "cost": 18, "blockCnt": 1, "bat": 1.6, "aspd": 100, "respawnTime": 70, "spRecovery": 1, "moveSpeed": 1, "tauntLevel": 0, "massLevel": 0 },
      "rangeGrid": [[0, 0], [0, 1], [0, 2]],
      "dmgType": "arts", "attackKind": "ranged", "projectile": "bolt", "canHitFly": true,
      "skill": { "skillId": "skchr_demo_1", "iconId": "skchr_demo_1", "name": "技能", "level": 4, "duration": 15, "spType": "INCREASE_WITH_TIME", "spCost": 18, "initSp": 10, "bb": { "atk": 0.5 }, "trigger": { "rule": "DEFAULT" } },
      "skills": [], "talents": [], "tokens": []
    },
    "chess_demo_b": { "...同上，isGolden: true, level: 7..." }
  },
  "assets": { "char": { "avatar": "/custom-assets/char_demo/avatar.png", "portrait": "/custom-assets/char_demo/portrait.png" }, "skills": { "skchr_demo_1": "/custom-assets/char_demo/skill.png" } }
}
```

## 4. 卫戍特质与战斗技能路径

- **局外特质（休整期/购买/出售/叠层等）**：
  - 数据：`data/garrisons.json`（含 `effectKey`、`eventType`、`bb`、`bbStr`）；
  - 事件映射：`server/match/effectsMeta.js` `GARRISON_HOOK`（`SERVER_GAIN`→`onGain`、`SERVER_PREP_START`→`onRoundStart`、`SERVER_PREP_FIN`→`onPrepEnd`、`SERVER_CHESS_SOLD`→`onSold`、`SERVER_PRICE`→`onPrice`、`SERVER_REFRESH_SHOP`→`onRefresh`、`SERVER_BATTLE_FIN`→`onBattleResult`）；
  - 实现：`server/sim/content/garrisons/meta.js`（`H.SERVER_*`）、规程扩展 `server/sim/content/garrisons/guichengMeta.js` 与 `regulation.js`。
- **局内战斗特质（战斗中叠层、触发、精锐强化）**：
  - `server/sim/content/garrisons/battle.js`（`install`、`fireGain`）、规程扩展 `server/sim/content/garrisons/guichengBattle.js`。
- **干员天赋与多技能切换（1/2/3 技能）**：
  - 入口与隔离：`server/sim/content/index.js`（`KITS`、`setCustomKits`、`wrapSafeCustomKit`、`selectSkillSpec`、`syncUnitLoadout`）；
  - 自定义脚本：`custom/operators/<opId>/kit.js` 默认导出 `(bb, chess, def) => ({ skill, skills, talents })`，运行时前后端同步（服务端 `syncServerCustomKits`，浏览器端 `/custom-kits.js`），报错自动捕获并回退；
  - 原版分阶技能：`server/sim/content/kits/tier1.js` ~ `tier6.js` 及规程 `server/sim/content/kits/guicheng.js`；
  - 通用技能模板（攻击力强化/攻速/治疗等兜底）：`server/sim/content/generic.js`（`genericKind`、`genericSkillSpec`、`genericKit`）。

## 5. 美术与文本资源路径

- **策略头像**：存放于 `public/custom-assets/bands/<bandId>.png`（原版在 `public/assets/band/`），规范 **`180×180` RGBA PNG**（透明渐变暗角 + 全息 CRT 扫描线）。
  - 一键转同款画风：`python3 tools/stylize-band-icon.py <input.png> public/custom-assets/bands/<bandId>.png`
- **干员资源**：存放于 `public/custom-assets/<opId>/`，由 `operator.json` 的 `assets` 字段映射（路径 `public/custom-assets/...` → URL `/custom-assets/...`）。
  - 上传/命名槽位（`server/custom.js` `ALLOWED_SLOTS`）：静态槽位 `avatar`、`avatarE2`、`portrait`、`portraitE2`、`skill`（PNG）；小人动作槽位 `idle`、`attack`、`skillAnim`、`die`、`back`（支持 PNG 或 GIF）。
  - **GIF 拆帧**：上传或调用 `node tools/unpack-gif.mjs <in.gif> <out_prefix> [--max-width=2048]` 自动按 **2D 网格**（默认最大宽 `2048px`）导出 `<slot>_sheet.png` + 帧延迟元数据，供 PixiJS 直接读取。
- **文本与富文本**：策略/干员/技能描述直接写在对应 JSON 的 `desc` / `descRaw` 字段中（支持 `<@ba.vup>...<>` 富文本标签）。

## 6. 最小改动清单

**新增 1 个策略（分队）**
- [ ] `public/custom-assets/bands/<bandId>.png`：放入 `180×180` RGBA 全息头像（可用 `tools/stylize-band-icon.py` 生成）
- [ ] `custom/bands.json`：追加 `<bandId>` 配置（`totalHp`、`buffs`、`avatar` 等）
- [ ] `server/sim/content/bands/meta.js`：在 `K.<buffKey>` 实现局外钩子（并在 `BUILTIN_CUSTOM_BAND_BUFFS` 补充兜底；需局内效果则加到 `bands/battle.js`）
- [ ] （可选）`test/custom-bands.test.js`：补充血量与核心机制验收测试

**新增 1 个干员（推荐直接用 `http://localhost:3000/dev/editor.html` 一键保存）**
- [ ] `public/custom-assets/<opId>/`：放入头像、立绘、技能图标及待机 PNG/GIF（GIF 用 `tools/unpack-gif.mjs` 拆 2D 网格）
- [ ] `custom/operators/<opId>/operator.json`：填写 `chess.<baseId>`（普通）与 `chess.<goldenId>`（精锐）及 `assets` 映射
- [ ] `custom/operators/<opId>/kit.js`：编写默认导出 `(bb, chess, def) => ({ skill, talents })`（可选，缺省回退 `generic.js`）
- [ ] （可选）`custom/config.json`：在 `testBench` 添加该 `<baseId>`，开局直发整备区测试

**常用命令**
```bash
npm start                      # 启动服务（默认 http://localhost:3000，编辑页 /dev/editor.html）
npm run dev                    # 监听文件变更自动重启
node --input-type=module --check < custom/operators/<opId>/kit.js   # 技能脚本语法校验
node --test test/custom-bands.test.js test/custom-operators.test.js # 运行自定义策略/干员测试
```
