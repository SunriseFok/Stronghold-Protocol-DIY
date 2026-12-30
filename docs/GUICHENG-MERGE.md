# 规程第三期下半干员合并

来源：`Stronghold-Protocol_guicheng/data/versions/act3autochess-v3_1_1`，来源项目标注的 12 月 2 日更新，版本 `act3autochess@V3_1_1`。

范围：该版本所有带有莱塔尼亚、乌萨斯、伊比利亚、聚合羁绊的干员以及四本迅捷干员 W（`chess_char_4_107_a` / `chess_char_4_107_b`），共 38 名，包含 76 条普通/精锐记录；同时替换合并规程第三期下半装备商店（共 60 件商店装备及 5 件二合一组合装备，排除五本投机骰子，原版独有 17 件商店装备下架为 `shopExcluded: true`）。纯烬艾雅法拉等冲突项以规程版本为准。华法琳的两套旧棋子编号归并到同一角色。未导入其他期数的整套棋池。

同时合入四种羁绊、88 条相关特质、召唤物、必要装备奖励和本地图片/模型。棋子、特质及奖励装备编号经过重映射，羁绊成员列表根据最终棋池重建。原有其他干员、自定义内容、界面和对局设置保留。

实现保留原版网络 BattleSpec 和自定义内容入口。规程技能使用来源实现及所需战斗模块，非导入干员的 AI、职业和技能运行逻辑由 legacy 兼容模块保留。乌萨斯临时层数、准备阶段转换和出售价格已接入原版对局流程。

验证：

- 导入的 78 条棋子记录、88 条特质记录与来源逐条比对（仅编号、归属列表及来源标记不同）。
- 四类羁绊的成员引用与最终棋池一致，所引用的图片/模型存在。
- 干员所有技能、普通/精锐、召唤物、羁绊、特质结算、棋池、配装、自定义干员和客户端战斗协议共 322 项专项/回归测试通过。
- Chrome 加载 39 名干员，6 组战斗与 Node 端结果一致，无页面异常。

可复查的专项测试：

```sh
node --test test/content/guicheng-merge.test.js test/custom-operators.test.js test/match/pool.test.js test/match/loadout.test.js test/sim/battle.test.js test/sim/feedback1-tank-triggers.test.js test/sim/feedback3-cold-freeze.test.js test/sim/loadout-summons.test.js test/match/clientCombat.test.js test/match/merge.test.js
```

原仓库全量测试含旧赛季固定棋池、旧羁绊归属及被覆盖干员行为的断言，尚未整体迁移到合并数据；上述结果不表示 `npm test` 全量通过。静态技能覆盖工具也不统计运行时注册的自定义技能，不能据此删除自定义内容。

应用后请重新启动服务器并刷新网页。重新运行原版 `build-data` 会重新生成数据，覆盖本次合并；如需重新生成，请保留本次合并记录及备份。
