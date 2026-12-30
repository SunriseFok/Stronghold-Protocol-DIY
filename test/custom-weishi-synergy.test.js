import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { loadData, resetData, DATA_DIR, getChess, getGarrison } from '../server/data.js';
import {
  DEFAULT_CUSTOM_DIR,
  readCustomContent,
  syncServerCustomKits,
  validateModuleSyntax,
} from '../server/custom.js';
import { startServer } from '../server/index.js';
import { setCustomKits } from '../server/sim/content/index.js';
import { setGameData } from '../server/sim/content/support/index.js';
import { DataSource } from '../server/sim/simdata.js';
import { createBattleFromSpec, resultDigest } from '../server/sim/spec.js';
import { createRegistry } from '../server/match/effectsMeta.js';
import { canPlace, FIELD } from '../server/match/board.js';
import { loadBrowserSim } from '../public/js/battle/runner.js';
import { makeBattle, enemyRec, chessRec } from './helpers/battleHarness.js';
import { makeMatch, give } from './match/harness.js';

const QUIET = { warn() {}, error() {}, info() {}, debug() {} };

afterEach(() => {
  setCustomKits({});
  setGameData(null);
  resetData();
});

async function setupCustomSim() {
  const customState = readCustomContent(DEFAULT_CUSTOM_DIR, { log: QUIET });
  const data = loadData(DATA_DIR, { customDir: DEFAULT_CUSTOM_DIR, log: QUIET });
  setGameData(data);
  await syncServerCustomKits(customState, { log: QUIET });
  return { customState, data, simData: new DataSource(data) };
}

test('惟时：ESM语法校验、六本收割者面板、精锐数值与美术资源齐全', async () => {
  const { data } = await setupCustomSim();

  for (const opId of ['char_weishi', 'char_naihe', 'char_wenshi']) {
    const kitPath = path.join(DEFAULT_CUSTOM_DIR, 'operators', opId, 'kit.js');
    const check = validateModuleSyntax(fs.readFileSync(kitPath, 'utf8'));
    assert.equal(check.ok, true, `${opId}/kit.js syntax check failed`);
  }

  const weishiA = getChess('chess_weishi_a', data);
  const weishiB = getChess('chess_weishi_b', data);
  assert.ok(weishiA && weishiB);
  assert.equal(weishiA.tier, 6);
  assert.equal(weishiA.price, 4);
  assert.equal(weishiA.sellPrice, 1);
  assert.deepEqual(weishiA.bonds, ['swiftShip', 'visiShip']);
  assert.equal(weishiA.profession, 'WARRIOR');
  assert.equal(weishiA.subProfessionId, 'reaper');
  assert.equal(weishiA.position, 'MELEE');
  assert.equal(weishiA.stats.maxHp, 2600);
  assert.equal(weishiA.stats.atk, 650);
  assert.equal(weishiA.stats.def, 420);
  assert.equal(weishiA.stats.res, 0);
  assert.equal(weishiA.stats.blockCnt, 2);
  assert.equal(weishiA.stats.bat, 1.3);
  assert.equal(weishiA.stats.cost, 22);

  assert.equal(weishiB.stats.maxHp, 3380);
  assert.equal(weishiB.stats.atk, 813);
  assert.equal(weishiB.stats.def, 504);
  assert.equal(weishiB.stats.res, 0);
  assert.equal(weishiB.stats.blockCnt, 2);
  assert.equal(weishiB.stats.bat, 1.3);
  assert.equal(weishiB.stats.cost, 22);

  assert.equal(weishiA.skill.name, '终刻');
  assert.deepEqual(
    weishiA.skills.map((s) => s.skillId),
    ['skcom_atk_up[3]', 'skcom_quickattack[3]', 'skchr_weishi_3'],
  );
  assert.ok(getGarrison('garrison_weishi_a', data));
  assert.ok(getGarrison('garrison_weishi_b', data));

  for (const rel of [
    'public/custom-assets/char_weishi/avatar.png',
    'public/custom-assets/char_weishi/portrait.png',
    'public/custom-assets/char_weishi/idle.png',
    'public/custom-assets/char_weishi/skill3.png',
  ]) {
    assert.equal(fs.existsSync(path.join(DATA_DIR, '..', rel)), true, `missing asset ${rel}`);
  }
});

test('惟时卫戍特质「丈量终刻」：最高已激活单个核心盟约+已激活迅捷层数向下取整，动态叠层实时更新，精锐翻倍', async () => {
  const { data } = await setupCustomSim();
  const mergedData = new DataSource({ chess: data.chess, garrisons: data.garrisons }, new DataSource(data));

  // 1) 无已激活核心盟约、迅捷未激活（虽有存量层数 50，但未激活必须计 0）=> 0 档
  const hInactive = makeBattle({
    data: mergedData,
    players: [{
      playerId: 'p1',
      bonds: {
        yanShip: { count: 1, active: false, tier: 0, layers: 80 },
        swiftShip: { count: 1, active: false, tier: 0, layers: 50 },
      },
      units: [{ chessId: 'chess_weishi_a', row: 9, col: 5, dir: 'RIGHT', skillIndex: 2 }],
    }],
    autoFinish: false,
  });
  hInactive.b.start();
  const w0 = hInactive.unit('chess_weishi_a');
  assert.equal(w0.s.atk, 650);
  assert.equal(w0.s.aspd, 100);

  // 2) 两个已激活核心盟约（谢拉格 25 层、乌萨斯 46 层，选取不对惟时自身提供攻速/攻击加成的核心盟约以便纯粹验证特质数值）
  //    + 迅捷未激活（先测仅核心盟约 46 层 => floor(46/10)=4 档），再测激活迅捷 19 层（46+19=65 => 6 档）与战斗中动态叠层！
  //    注意迅捷激活自身可能会给迅捷成员加攻速，因此对比普通版 _a 与精锐版 _b 的 `gar:garrison_weishi_*` Buff 精确值及总面板！
  const hActive = makeBattle({
    data: mergedData,
    players: [{
      playerId: 'p1',
      bonds: {
        kjeragShip: { count: 3, active: true, tier: 1, layers: 25 },
        ursusShip: { count: 3, active: true, tier: 1, layers: 46 },
        yanShip: { count: 1, active: false, tier: 0, layers: 99 }, // 未激活核心盟约不计入
        swiftShip: { count: 2, active: true, tier: 1, layers: 19 },
      },
      units: [
        { chessId: 'chess_weishi_a', row: 9, col: 5, dir: 'RIGHT', skillIndex: 2 },
        { chessId: 'chess_weishi_b', row: 9, col: 6, dir: 'RIGHT', skillIndex: 2 },
      ],
    }],
    autoFinish: false,
  });
  hActive.b.start();
  const wa = hActive.unit('chess_weishi_a');
  const wb = hActive.unit('chess_weishi_b');

  // 最高激活核心 46 + 激活迅捷 19 = 65 => floor(65 / 10) = 6 档
  const buffA6 = wa.findBuff('gar:garrison_weishi_a');
  const buffB6 = wb.findBuff('gar:garrison_weishi_b');
  assert.ok(buffA6 && buffB6);
  assert.ok(Math.abs(buffA6.mods.atkPct - 0.30) < 1e-6, '_a 6 steps = +30% ATK');
  assert.equal(buffA6.mods.aspd, 12, '_a 6 steps = +12 ASPD');
  assert.ok(Math.abs(buffB6.mods.atkPct - 0.60) < 1e-6, '_b 6 steps = +60% ATK');
  assert.equal(buffB6.mods.aspd, 24, '_b 6 steps = +24 ASPD');

  // 战斗中动态增加乌萨斯 8 层 (46 -> 54 => 54 + 19 = 73 => 7 档)，无需等待下一帧即实时生效
  hActive.b.addLayers('p1', 'ursusShip', 8, 'garrison');
  const buffA7 = wa.findBuff('gar:garrison_weishi_a');
  const buffB7 = wb.findBuff('gar:garrison_weishi_b');
  assert.ok(Math.abs(buffA7.mods.atkPct - 0.35) < 1e-6, 'dynamically updated to 7 steps (+35% ATK)');
  assert.equal(buffA7.mods.aspd, 14);
  assert.ok(Math.abs(buffB7.mods.atkPct - 0.70) < 1e-6, 'elite dynamically updated to 7 steps (+70% ATK)');
  assert.equal(buffB7.mods.aspd, 28);
});

test('惟时天赋一&二：动态maxHp屏障回复与不截断外部盾、因死就我二阶段全属性转换、0积伤起步、过盾220%击倒与单次触发', async () => {
  const { data } = await setupCustomSim();
  const dummyEnemy = enemyRec({ key: 'enemy_dummy_weishi', hp: 50000, atk: 0, def: 100, res: 0, speed: 0 });
  const mergedData = new DataSource(
    {
      chess: data.chess,
      enemies: { ...data.enemies, enemy_dummy_weishi: dummyEnemy },
      garrisons: data.garrisons,
    },
    new DataSource(data),
  );

  const h = makeBattle({
    data: mergedData,
    players: [{
      playerId: 'p1',
      units: [{ chessId: 'chess_weishi_a', row: 9, col: 5, dir: 'RIGHT', skillIndex: 0 }],
    }],
    autoFinish: false,
  });
  h.b.start();
  const weishi = h.unit('chess_weishi_a');
  const t1ShieldKey = `weishi:t1:shield:${weishi.id}`;

  // 1) 第一天赋「白孔雀的来仪」：常态每秒回复 2% 实时 maxHp (2600 * 0.02 = 52)，上限 25% (650)
  h.run(2.05);
  const sh2s = weishi.findBuff(t1ShieldKey)?.shield ?? 0;
  assert.ok(Math.abs(sh2s - 104) < 1e-3, `expected 104 shield after 2s, got ${sh2s}`);

  // 动态提升实时 maxHp (+1400 => 4000)：上限动态变为 4000 * 0.25 = 1000，每秒 +80
  h.b.addBuff(weishi, { key: 'test:hp_up', mods: { hpFlat: 1400 } });
  assert.equal(weishi.s.maxHp, 4000);
  h.run(15.0);
  const shCap = weishi.findBuff(t1ShieldKey)?.shield ?? 0;
  assert.ok(Math.abs(shCap - 1000) < 1e-3, `expected dynamic 25% cap = 1000, got ${shCap}`);

  // 若已拥有高于 25% maxHp 的外部屏障（如 2500 外部屏障），绝不覆盖或截断
  h.b.removeBuff(weishi, t1ShieldKey);
  h.b.addBuff(weishi, { key: 'ext:big_shield', shield: 2500, duration: 50 });
  h.run(2.0);
  assert.equal(weishi.findBuff('ext:big_shield')?.shield, 2500, 'external shield > 25% maxHp preserved intact');
  assert.equal(weishi.findBuff(t1ShieldKey), null, 'T1 did not add extra shield above 25% cap');
  h.b.removeBuff(weishi, 'ext:big_shield');
  h.b.removeBuff(weishi, 'test:hp_up');
  assert.equal(weishi.s.maxHp, 2600);

  // 2) 常态收割者特性：攻击 3 名敌人时，单次攻击最多按阻挡数 2 回复 50 * 2 = 100 生命；且无法被友方角色治疗
  weishi.hp = 2000;
  const healer = chessRec({ id: 'test_healer_a', profession: 'MEDIC', position: 'RANGED' });
  assert.equal(h.b.heal({ id: 999, side: 'ally', s: { healingDealtMul: 1 } }, weishi, 500), 0, 'reaper cannot be healed by other allies');
  void healer;
  h.spawn('enemy_dummy_weishi', { pos: [9, 6] });
  h.spawn('enemy_dummy_weishi', { pos: [9, 6] });
  h.spawn('enemy_dummy_weishi', { pos: [9, 6] });
  h.b._buildEnemyIndex();
  h.b.forceAttack(weishi);
  assert.ok(Math.abs(weishi.hp - 2100) < 1e-3, `reaper healed 50 * blockCnt(2) = 100, got ${weishi.hp - 2000}`);

  // 3) 受到远超当前生命值的致命一击（当前 2100 血，吃 9000 真伤）=> 触发「因死就我」进入二阶段「共商我的死亡」！
  //    溢出伤害 (6900) 绝不计入二阶段积伤！
  h.b.dealDamage(null, weishi, { amount: 9000, type: 'true', canDodge: false });
  assert.equal(weishi.alive, true, 'survived first lethal damage and entered Phase 2');
  assert.equal(weishi.mem.weishiPhase2, true);
  assert.equal(weishi.mem.weishiPhase2Damage, 0, 'overflow from triggering fatal hit excluded from Phase 2 damage pool');

  // 二阶段属性检查：
  // - 攻击范围向前扩大 1 格 (rangeExtend === 1，原本 col 5..6 扩大到 col 5..7)
  // - 攻击力 +60% (650 * 1.6 = 1040)，攻击速度 +30 (130)，造成的所有伤害 160% (dmgDealtMul = 1.6)
  // - 防御力与法抗强制归零（哪怕挂载外部 +300 防御 / +50 法抗依然固定为 0）
  h.b.addBuff(weishi, { key: 'test:def_res_up', mods: { defFlat: 300, defPct: 1.0, resFlat: 50 } });
  assert.equal(weishi.s.rangeExtend, 1);
  assert.ok(Math.abs(weishi.s.atk - 650 * 1.6) < 1e-3);
  assert.equal(weishi.s.aspd, 130);
  assert.ok(Math.abs(weishi.s.dmgDealtMul - 1.6) < 1e-6);
  assert.equal(weishi.s.def, 0, 'Phase 2 DEF forcibly locked to 0');
  assert.equal(weishi.s.res, 0, 'Phase 2 RES forcibly locked to 0');

  // 验证向前扩大一格后可命中 (9, 7) 位置的敌人，且普攻为二连击 + 160% 最终增伤，不再触发收割者攻击回血，但第一天赋屏障依然正常恢复！
  for (const e of [...h.enemies()]) h.b.kill(e, null);
  const farFoe = h.spawn('enemy_dummy_weishi', { pos: [9, 7] }); // 距离 2 格（常态 1-3 打不到，二阶段扩大一格可打到）
  h.b._buildEnemyIndex();
  weishi.atkCd = 0;
  h.b.forceAttack(weishi);
  // 单次命中伤害 = (1040 - 100) * 1.6 = 1504，二连击总伤害 = 3008！
  assert.ok(Math.abs((50000 - farFoe.hp) - 3008) < 1e-2, `Phase 2 2-hit + 160% dmg dealt 3008 at extended tile, got ${50000 - farFoe.hp}`);
  assert.equal(weishi.hp, 1, 'no reaper self-heal in Phase 2');
  h.run(3.0);
  const p2Shield3s = weishi.findBuff(t1ShieldKey)?.shield ?? 0;
  assert.ok(Math.abs(p2Shield3s - 156) < 1e-3, `expected T1 shield regen in Phase 2 (3s * 52 = 156), got ${p2Shield3s}`);
  h.b.removeBuff(weishi, t1ShieldKey);
  assert.equal(h.b.heal(weishi, weishi, 999, { self: true, ignoreHealFree: true }), 0, 'cannot heal by any means in Phase 2');
  assert.equal(weishi.hp, 1);

  // 4) 二阶段积伤边界：外部屏障吸收的伤害不计入 220% 积伤；庇护减伤对非真实伤害正常生效；累计达 220% * 2600 = 5720 时被击倒！
  h.b.addBuff(weishi, { key: 'ext:p2_shield', shield: 1000, duration: 30 });
  h.b.addBuff(weishi, { key: 'ext:p2_shelter', mods: { physTakenMul: 0.5, artsTakenMul: 0.5 }, duration: 30 });
  // 受到 2400 物理伤害 -> 0 防御 + 50% 庇护 = 1200 -> 1000 屏障吸收 -> 仅 200 实际伤害计入积伤！
  h.b.dealDamage(farFoe, weishi, { amount: 2400, type: 'phys', canDodge: false });
  assert.equal(weishi.alive, true);
  assert.ok(Math.abs(weishi.mem.weishiPhase2Damage - 200) < 1e-3, `expected 200 accumulated damage, got ${weishi.mem.weishiPhase2Damage}`);

  // 再受到 5519 真实伤害（累计 5719 < 5720）=> 依然存活！
  h.b.dealDamage(farFoe, weishi, { amount: 5519, type: 'true', canDodge: false });
  assert.equal(weishi.alive, true);
  assert.ok(Math.abs(weishi.mem.weishiPhase2Damage - 5719) < 1e-3);

  // 再受到 10 真实伤害（累计 5729 >= 5720）=> 被击倒退场（且不会二次锁血）！
  h.b.dealDamage(farFoe, weishi, { amount: 10, type: 'true', canDodge: false });
  assert.equal(weishi.alive, false, 'knocked out once Phase 2 accumulated damage reached 220% maxHp');
});

test('惟时技能切换与三技能「终刻」：二阶段二连击每次出手仅回1技力、单次600%重斩不乘2、未击杀0技力、击杀直接回6技力', async () => {
  const { data } = await setupCustomSim();
  const toughEnemy = enemyRec({ key: 'enemy_tough', hp: 50000, atk: 0, def: 200, res: 0, speed: 0 });
  const weakEnemy = enemyRec({ key: 'enemy_weak', hp: 1000, atk: 0, def: 0, res: 0, speed: 0 });
  const mergedData = new DataSource(
    {
      chess: data.chess,
      enemies: { ...data.enemies, enemy_tough: toughEnemy, enemy_weak: weakEnemy },
      garrisons: data.garrisons,
    },
    new DataSource(data),
  );

  // 验证 1/2 技能模板切换
  for (const [idx, expectedAtkMul, expectedAspd] of [[0, 2.0, 100], [1, 1.45, 145]]) {
    const hs = makeBattle({
      data: mergedData,
      players: [{ playerId: 'p1', units: [{ chessId: 'chess_weishi_a', row: 9, col: 5, dir: 'RIGHT', skillIndex: idx }] }],
      autoFinish: false,
    });
    hs.b.start();
    const u = hs.unit('chess_weishi_a');
    u.skill.charges = 1;
    assert.equal(u.skill.activate('manual'), true);
    assert.ok(Math.abs(u.s.atk - 650 * expectedAtkMul) < 1e-3);
    assert.equal(u.s.aspd, expectedAspd);
  }

  // 验证三技能「终刻」（二阶段下测试所有边界！）
  const h = makeBattle({
    data: mergedData,
    players: [{
      playerId: 'p1',
      units: [{ chessId: 'chess_weishi_a', row: 9, col: 5, dir: 'RIGHT', skillIndex: 2 }],
    }],
    autoFinish: false,
  });
  h.b.start();
  const weishi = h.unit('chess_weishi_a');
  assert.equal(weishi.skill.sp, 0);

  // 先打进二阶段（ATK = 650 * 1.6 = 1040，普攻二连击，独立增伤 1.6）
  h.b.dealDamage(null, weishi, { amount: 5000, type: 'true', canDodge: false });
  assert.equal(weishi.mem.weishiPhase2, true);

  const bossBag = h.spawn('enemy_tough', { pos: [9, 6] });
  h.b._buildEnemyIndex();

  // 边界 2：处于二阶段时，普通二连击按“每次出手”仅回复 1 点技力（不因二连击回复 2 点）
  h.b.forceAttack(weishi);
  assert.equal(weishi.skill.sp, 1, 'Phase 2 2-hit normal attack only recovers 1 SP per swing');
  assert.equal(weishi.skill.charges, 0);

  // 补齐 6 次普通二连击至满技力 (6/6, charges = 1)
  for (let i = 0; i < 5; i++) h.b.forceAttack(weishi);
  assert.equal(weishi.skill.charges, 1);
  assert.equal(weishi.skill.ready, true);

  // 边界 1 & 3（未击杀场景）：下次攻击触发「终刻」，替代二连击为“单次” 600% 物理重斩，享受 +60% ATK 与 160% 独立增伤；
  // 单次伤害 = (1040 * 6 - 200) * 1.6 = (6240 - 200) * 1.6 = 9664（若错误乘 2 则会是 19328！）
  // 且未击杀敌人时，攻击结束后技力为 0（不触发常规普攻 +1 技力）！
  const hpBeforeSlash = bossBag.hp;
  weishi.atkCd = 0;
  h.step(1); // 通过正常 updateAlly 触发自动开技与出手
  const slashDealt = hpBeforeSlash - bossBag.hp;
  assert.ok(Math.abs(slashDealt - 9664) < 1e-2, `expected single 600% Phase-2 heavy slash = 9664, got ${slashDealt}`);
  assert.equal(weishi.skill.sp, 0, 'S3 swing itself gave 0 normal attack SP when no enemy killed');
  assert.equal(weishi.skill.charges, 0);

  // 边界 3（击杀场景）：再次攒满技力，放入 1 名残血敌人 + 原高血敌人；「终刻」对范围内所有敌人造成群体伤害并击倒残血敌人 => 立即恢复 6 点技力！
  weishi.skill.gainSp(6, 'test');
  assert.equal(weishi.skill.ready, true);
  const weak = h.spawn('enemy_weak', { pos: [9, 7] }); // 在扩大一格的范围内
  h.b._buildEnemyIndex();
  weishi.atkCd = 0;
  h.step(1);
  assert.equal(weak.alive, false, 'weak enemy in range killed by AoE S3 slash');
  assert.equal(weishi.skill.sp, 6, 'killing >= 1 enemy immediately refunded 6 SP');
  assert.equal(weishi.skill.charges, 1, 'S3 ready again immediately after kill');
});

test('【奈何】⇄【惟时】专属联动 + 前后端同构验证：余音25%庇护与90%封顶、贤医常态跨全图优先标记惟时且二阶段自动避开', async () => {
  const { data } = await setupCustomSim();
  const dummyEnemy = enemyRec({ key: 'enemy_dummy_syn', hp: 10000, atk: 0, def: 0, res: 0, speed: 0 });
  const frontTank = chessRec({ id: 'test_syn_tank_a', profession: 'TANK', position: 'MELEE', stats: { maxHp: 12000, atk: 0, def: 200 } });
  const mergedData = new DataSource(
    {
      chess: { ...data.chess, test_syn_tank_a: frontTank },
      enemies: { ...data.enemies, enemy_dummy_syn: dummyEnemy },
      garrisons: data.garrisons,
    },
    new DataSource(data),
  );

  // 布局：
  // - 奈何在 (10, 5) 朝 RIGHT（y-2 攻击范围为 row 9..11, col 4..7）
  // - 高血量坦克在奈何正前方 (10, 6)（maxHp = 12000）
  // - 惟时放在 (9, 2) 朝 LEFT（完全在奈何攻击范围之外且位于奈何身后！）
  const h = makeBattle({
    data: mergedData,
    players: [{
      playerId: 'p1',
      units: [
        { chessId: 'chess_naihe_a', row: 10, col: 5, dir: 'RIGHT', skillIndex: 2 },
        { chessId: 'test_syn_tank_a', row: 10, col: 6, dir: 'RIGHT' },
        { chessId: 'chess_weishi_a', row: 9, col: 2, dir: 'LEFT', skillIndex: 2 },
      ],
    }],
    autoFinish: false,
  });
  h.b.start();
  const naihe = h.unit('chess_naihe_a');
  const tank = h.unit('test_syn_tank_a');
  const weishi = h.unit('chess_weishi_a');

  // 1) 惟时在场联动：奈何自身攻击力 +15% (508 * 1.15 = 584.2)、攻速 +15 (115)；
  //    攻击范围内友军基础庇护由 15% 提升至 25% (takenMul = 0.75)！
  assert.ok(Math.abs(naihe.s.atk - 508 * 1.15) < 1e-3, `Naihe gained +15% ATK with Weishi on field, got ${naihe.s.atk}`);
  assert.equal(naihe.s.aspd, 115);
  assert.ok(Math.abs(tank.s.physTakenMul - 0.75) < 1e-6, 'base shelter upgraded from 15% to 25%');
  assert.ok(Math.abs(tank.s.artsTakenMul - 0.75) < 1e-6);

  // 2) 奈何第一次开启三技能（此时惟时处于常态 Phase 1）：
  //    - 无视攻击范围与朝向，强制优先对 (9, 2) 的惟时施加「贤医」（前方 12000 血坦克不被标记！）
  //    - S3 期间有屏障友军庇护 25% * 5 = 125% => 强制封顶 90% (takenMul = 0.10，绝不为负)！
  //    - S3 期间无屏障友军庇护 25% * 2 = 50% (takenMul = 0.50)！
  h.spawn('enemy_dummy_syn', { pos: [10, 6] });
  h.step(1);
  assert.equal(naihe.skill.active, true);
  const xianyiKey = `naihe:s3:xianyi:${naihe.id}`;
  const shieldKey = `naihe:s3:shield:${naihe.id}`;
  assert.equal(weishi.hasBuff(xianyiKey), true, 'normal-phase Weishi outside range & behind Naihe was force-marked with Xianyi');
  assert.equal(tank.hasBuff(xianyiKey), false, 'front tank skipped in favor of normal-phase Weishi');

  // 有屏障时庇护封顶 90% (takenMul === 0.10)
  assert.ok((tank.findBuff(shieldKey)?.shield ?? 0) > 0);
  assert.ok(Math.abs(tank.s.physTakenMul - 0.10) < 1e-6, '25% * 5 shelter strictly capped at 90% (takenMul = 0.10)');
  assert.ok(Math.abs(tank.s.artsTakenMul - 0.10) < 1e-6);

  // 移除 tank 的屏障验证无屏障 2 倍 = 50% (takenMul === 0.50)
  h.b.removeBuff(tank, shieldKey);
  h.step(1);
  assert.ok(Math.abs(tank.s.physTakenMul - 0.50) < 1e-6, 'unshielded S3 shelter with Weishi on field is 50%');

  // 推进 3 秒：奈何「贤医」直接击倒常态惟时，触发「因死就我」精确送入二阶段「共商我的死亡」（0 积伤起算）！
  h.run(3.1);
  assert.equal(weishi.alive, true);
  assert.equal(weishi.mem.weishiPhase2, true, 'Naihe Xianyi direct knock-out triggered Weishi Phase 2 cleanly');
  assert.equal(weishi.mem.weishiPhase2Damage, 0);

  // 额外验证精锐（金色）惟时（满血 3380 + 满额一天赋盾 845 + 满额奈何 S3 盾 2704 = 6929 等效血量）也能被「贤医」稳定直接送入二阶段！
  const highHpEnemy = enemyRec({ key: 'enemy_high_hp_syn', hp: 50000, atk: 0, def: 0, res: 0, speed: 0 });
  const eliteData = new DataSource(
    {
      chess: data.chess,
      enemies: { ...data.enemies, enemy_high_hp_syn: highHpEnemy },
      garrisons: data.garrisons,
    },
    new DataSource(data),
  );
  const hElite = makeBattle({
    data: eliteData,
    players: [{
      playerId: 'p1',
      units: [
        { chessId: 'chess_naihe_b', row: 10, col: 5, dir: 'RIGHT', skillIndex: 2 },
        { chessId: 'chess_weishi_b', row: 9, col: 2, dir: 'LEFT', skillIndex: 2 },
      ],
    }],
    autoFinish: false,
  });
  hElite.b.start();
  hElite.run(15.0); // 叠满精锐惟时 845 一天赋屏障
  hElite.spawn('enemy_high_hp_syn', { pos: [10, 6] }); // 触发奈何开技叠满 2704 S3 屏障（合计 3380+845+2704 = 6929）
  hElite.step(1);
  const eliteWeishi = hElite.unit('chess_weishi_b');
  assert.equal(hElite.unit('chess_naihe_b').skill.active, true);
  hElite.run(3.1);
  assert.equal(eliteWeishi.alive, true);
  assert.equal(eliteWeishi.mem.weishiPhase2, true, 'Elite Weishi with full stacked barriers cleanly entered Phase 2 via Xianyi direct knock-out');
  assert.equal(eliteWeishi.mem.weishiPhase2Damage, 0);
  // 验证进入二阶段后首次受伤正常计入积伤（skipTriggerDamaged 未残留）
  hElite.b.removeBuff(eliteWeishi, `weishi:t1:shield:${eliteWeishi.id}`);
  hElite.b.removeBuff(eliteWeishi, `naihe:s3:shield:${hElite.unit('chess_naihe_b').id}`);
  hElite.b.dealDamage(null, eliteWeishi, { amount: 500, type: 'true', canDodge: false });
  assert.ok(Math.abs(eliteWeishi.mem.weishiPhase2Damage - 500) < 1e-3, 'first Phase-2 hit properly counted after direct knock-out transition');

  // 3) 当惟时已经处于二阶段「共商我的死亡」时，奈何再次开启三技能：
  //    必须跳过二阶段惟时，回退标记前方最高生命上限的 tank，避免直接击倒二阶段惟时！
  naihe.skill.end('stopped');
  naihe.skill.charges = 1;
  assert.equal(naihe.skill.activate('manual'), true);
  assert.equal(weishi.hasBuff(xianyiKey), false, 'Phase-2 Weishi NOT marked by Xianyi');
  assert.equal(tank.hasBuff(xianyiKey), true, 'fell back to front highest-maxHp tank when Weishi is in Phase 2');

  // 若惟时被击倒退场，奈何立即失去 +15% 攻/速且基础庇护回落至 15%
  naihe.skill.end('stopped');
  h.b.kill(weishi, null);
  assert.ok(Math.abs(naihe.s.atk - 508) < 1e-3);
  assert.equal(naihe.s.aspd, 100);
  assert.ok(Math.abs(tank.s.physTakenMul - 0.85) < 1e-6);

  // 4) 启动真实 HTTP 服务验证惟时资源与服务端 ⇄ 浏览器 loadBrowserSim 模拟摘要 100% 一致
  const srv = await startServer({ port: 0, host: '127.0.0.1', customDir: DEFAULT_CUSTOM_DIR, log: QUIET });
  try {
    const base = srv.url || `http://127.0.0.1:${srv.port}`;
    for (const urlPath of [
      '/custom-kits.js',
      '/custom-kits/char_weishi.js',
      '/custom-kits/char_naihe.js',
      '/custom-assets/char_weishi/avatar.png',
      '/custom-assets/char_weishi/portrait.png',
      '/custom-assets/char_weishi/idle.png',
      '/custom-assets/char_weishi/skill3.png',
    ]) {
      const res = await fetch(`${base}${urlPath}`);
      assert.equal(res.status, 200, `GET ${urlPath} returned ${res.status}`);
    }

    const liveData = loadData(DATA_DIR, { customDir: DEFAULT_CUSTOM_DIR, log: QUIET });
    setGameData(liveData);
    await syncServerCustomKits(readCustomContent(DEFAULT_CUSTOM_DIR, { log: QUIET }), { log: QUIET });

    const registry = createRegistry({ log: QUIET });
    const hm = makeMatch({
      data: liveData,
      registry,
      mode: 'solo',
      difficulty: 'FUNNY',
      humans: 1,
      bots: 0,
      seed: 20261230,
      clientCombat: true,
      clients: false,
    });
    hm.start();
    const m = hm.m;
    const ps = hm.ps('p_0');
    assert.deepEqual(m.handle('p_0', { t: 'g.infoReady' }), { ok: true });
    hm.runToPhase('BAND_DRAFT');
    assert.deepEqual(m.handle('p_0', { t: 'g.band', bandId: 'band_bldsk' }), { ok: true });
    hm.runToPhase('PREP', 1);

    const dmap = m.deployMapFor(ps);
    const meleeTiles = [];
    const rangedTiles = [];
    for (let r = FIELD.r0; r <= FIELD.r1; r++) {
      for (let c = FIELD.c0; c <= FIELD.c1; c++) {
        if (canPlace(dmap, 'MELEE', r, c)) meleeTiles.push([r, c]);
        if (canPlace(dmap, 'RANGED', r, c)) rangedTiles.push([r, c]);
      }
    }
    assert.ok(meleeTiles.length >= 1 && rangedTiles.length >= 2);
    give(m, ps, 'chess_weishi_a', 'board', meleeTiles[0]);
    give(m, ps, 'chess_naihe_a', 'board', rangedTiles[0]);
    give(m, ps, 'chess_wenshi_a', 'board', rangedTiles[1]);
    assert.deepEqual(m.handle('p_0', { t: 'g.ready', ready: true }), { ok: true });
    hm.runToPhase('COMBAT');
    const field = m.fields[0];
    assert.ok(field && field.spec);

    const serverBattle = createBattleFromSpec(field.spec, new DataSource(liveData, null), { quiet: true });
    while (!serverBattle.finished) serverBattle.step();
    const serverRes = serverBattle.result();

    const importFromHttp = async (urlPath) => {
      const fullUrl = urlPath.startsWith('http') ? urlPath : `${base}${urlPath}`;
      if (urlPath.startsWith('/sim/')) {
        const rel = urlPath.split('?')[0].slice('/sim/'.length);
        return import(pathToFileURL(path.join(DEFAULT_CUSTOM_DIR, '..', 'server', 'sim', rel)).href);
      }
      let code = await (await fetch(fullUrl)).text();
      code = code.replace(/import\(item\.url\)/g, `globalThis.__testImportHttp(${JSON.stringify(base)} + item.url)`);
      const dataUrl = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
      return import(dataUrl);
    };
    globalThis.__testImportHttp = async (full) => {
      const code = await (await fetch(full)).text();
      return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
    };

    const browserSim = await loadBrowserSim({
      base: '/sim/',
      dataBase: `${base}/data/`,
      customKitsUrl: '/custom-kits.js',
      fetchFn: (u, o) => fetch(u, o),
      importFn: importFromHttp,
    });
    const clientBattle = browserSim.spec.createBattleFromSpec(field.spec, browserSim.ds, { quiet: true });
    while (!clientBattle.finished) clientBattle.step();
    const clientRes = clientBattle.result();

    assert.equal(serverBattle.errorCount, 0);
    assert.equal(clientBattle.errorCount, 0);
    assert.deepEqual(resultDigest(clientRes), resultDigest(serverRes), 'Server & Browser simulations with Weishi + Naihe + Wenshi match 100%');

    m.dispose();
  } finally {
    delete globalThis.__testImportHttp;
    await srv.close();
  }
});
