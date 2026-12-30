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
import { setCustomKits } from '../server/sim/content/index.js';
import { setGameData } from '../server/sim/content/support/index.js';
import { DataSource } from '../server/sim/simdata.js';
import { createRegistry } from '../server/match/effectsMeta.js';
import { canPlace, FIELD } from '../server/match/board.js';
import { startServer } from '../server/index.js';
import { buildBattleSpec, createBattleFromSpec, resultDigest } from '../server/sim/spec.js';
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

test('奈何与温氏：语法校验、静态面板、精锐数值与美术资源齐全', async () => {
  const { data } = await setupCustomSim();

  for (const opId of ['char_naihe', 'char_wenshi']) {
    const kitPath = path.join(DEFAULT_CUSTOM_DIR, 'operators', opId, 'kit.js');
    const check = validateModuleSyntax(fs.readFileSync(kitPath, 'utf8'));
    assert.equal(check.ok, true, `${opId}/kit.js syntax check failed`);
  }

  const naiheA = getChess('chess_naihe_a', data);
  const naiheB = getChess('chess_naihe_b', data);
  assert.ok(naiheA && naiheB);
  assert.equal(naiheA.tier, 3);
  assert.deepEqual(naiheA.bonds, ['preciShip', 'visiShip']);
  assert.equal(naiheA.subProfessionId, 'chainhealer');
  assert.equal(naiheA.stats.maxHp, 1685);
  assert.equal(naiheA.stats.atk, 508);
  assert.equal(naiheA.stats.def, 205);
  assert.equal(naiheA.stats.res, 0);
  assert.equal(naiheA.stats.blockCnt, 1);
  assert.equal(naiheA.stats.bat, 2.85);
  assert.equal(naiheA.stats.cost, 18);
  assert.equal(naiheB.stats.maxHp, 2190);
  assert.equal(naiheB.stats.atk, 635);
  assert.equal(naiheB.stats.def, 246);
  assert.equal(naiheA.skill.name, '有生无死的恒常');
  assert.deepEqual(
    naiheA.skills.map((s) => s.skillId),
    ['skcom_atk_up[3]', 'skcom_quickattack[3]', 'skchr_naihe_3'],
  );

  const wenshiA = getChess('chess_wenshi_a', data);
  const wenshiB = getChess('chess_wenshi_b', data);
  assert.ok(wenshiA && wenshiB);
  assert.equal(wenshiA.tier, 4);
  assert.equal(wenshiA.dmgType, 'arts');
  assert.equal(wenshiB.dmgType, 'arts');
  assert.ok(wenshiA.talents[0].desc.startsWith('攻击造成法术伤害；攻击范围内存在我方干员时优先攻击我方干员'));
  assert.deepEqual(wenshiA.bonds, ['arcaneShip', 'preciShip']);
  assert.equal(wenshiA.subProfessionId, 'geek');
  assert.equal(wenshiA.stats.maxHp, 2100);
  assert.equal(wenshiA.stats.atk, 630);
  assert.equal(wenshiA.stats.def, 150);
  assert.equal(wenshiA.stats.res, 10);
  assert.equal(wenshiA.stats.blockCnt, 1);
  assert.equal(wenshiA.stats.bat, 1.3);
  assert.equal(wenshiA.stats.cost, 14);
  assert.equal(wenshiB.stats.maxHp, 2730);
  assert.equal(wenshiB.stats.atk, 788);
  assert.equal(wenshiB.stats.def, 180);
  assert.equal(wenshiA.skill.name, '之死靡它');
  assert.deepEqual(
    wenshiA.skills.map((s) => s.skillId),
    ['skcom_atk_up[3]', 'skchr_wenshi_2', 'skchr_wenshi_3'],
  );
  assert.equal(wenshiA.skills[1].bb.block_cnt, -1);
  assert.equal(wenshiB.skills[1].bb.block_cnt, -1);
  assert.ok(wenshiA.skills[1].desc.includes('阻挡数-1'));
  assert.ok(wenshiB.skills[1].desc.includes('阻挡数-1'));

  assert.ok(getGarrison('garrison_naihe_a', data));
  assert.ok(getGarrison('garrison_naihe_b', data));
  assert.ok(getGarrison('garrison_wenshi_a', data));
  assert.ok(getGarrison('garrison_wenshi_b', data));

  for (const rel of [
    'public/custom-assets/char_naihe/avatar.png',
    'public/custom-assets/char_naihe/portrait.png',
    'public/custom-assets/char_naihe/idle.png',
    'public/custom-assets/char_naihe/skill3.png',
    'public/custom-assets/char_wenshi/avatar.png',
    'public/custom-assets/char_wenshi/portrait.png',
    'public/custom-assets/char_wenshi/idle.png',
    'public/custom-assets/char_wenshi/skill2.png',
    'public/custom-assets/char_wenshi/skill3.png',
  ]) {
    assert.equal(fs.existsSync(path.join(DATA_DIR, '..', rel)), true, `missing asset ${rel}`);
  }
});

test('奈何卫戍特质：休整期开始时按朝向反方向结算自身与身后干员已激活盟约（重复盟约结算两次、精锐+6、越界或为空仅结算自身）', async () => {
  const { data } = await setupCustomSim();
  const registry = createRegistry({ log: QUIET });
  const h = makeMatch({
    data,
    registry,
    mode: 'solo',
    difficulty: 'FUNNY',
    humans: 1,
    bots: 0,
    seed: 101,
    fake: true,
  });
  h.start();
  const m = h.m;
  const ps = h.ps('p_0');
  assert.deepEqual(m.handle('p_0', { t: 'g.infoReady' }), { ok: true });
  h.runToPhase('BAND_DRAFT');
  assert.deepEqual(m.handle('p_0', { t: 'g.band', bandId: 'band_bldsk' }), { ok: true });
  h.runToPhase('PREP', 1);

  // 找到棋盘上同一行相邻两个可放置高台干员的格子 (r, c1) 与 (r, c2 = c1 + 1)
  const dmap = m.deployMapFor(ps);
  let tilePair = null;
  for (let r = FIELD.r0; r <= FIELD.r1 && !tilePair; r++) {
    for (let c = FIELD.c0; c < FIELD.c1; c++) {
      if (canPlace(dmap, 'RANGED', r, c) && canPlace(dmap, 'RANGED', r, c + 1)) {
        tilePair = { r, c1: c, c2: c + 1 };
        break;
      }
    }
  }
  assert.ok(tilePair, 'found adjacent ranged-compatible tiles');

  // 奈何在 (r, c1) 朝 LEFT -> 部署朝向反方向（身后一格）为 (r, c1 + 1) = (r, c2)，放温氏
  const pNaihe = give(m, ps, 'chess_naihe_a', 'board', [tilePair.r, tilePair.c1]);
  pNaihe.dir = 'LEFT';
  const pWenshi = give(m, ps, 'chess_wenshi_a', 'board', [tilePair.r, tilePair.c2]);
  pWenshi.dir = 'LEFT';

  // 补放干员使精准（preciShip，阈值 2）与远见（visiShip，阈值 2）真实激活，奥术（arcaneShip）保持未激活
  // 选取无休整期开始特质的远见干员，避免干扰休整期层数差值断言
  const extraVisi = Object.values(data.chess).find(
    (c) => !c.isGolden
      && c.visible
      && c.chessId !== 'chess_naihe_a'
      && (c.bonds || []).includes('visiShip')
      && !(c.bonds || []).includes('arcaneShip')
      && !(c.bonds || []).includes('preciShip')
      && (c.garrisonIds || []).every((gid) => data.garrisons[gid]?.eventType !== 'SERVER_PREP_START'),
  );
  assert.ok(extraVisi);
  let thirdTile = null;
  for (let r = FIELD.r0; r <= FIELD.r1 && !thirdTile; r++) {
    for (let c = FIELD.c0; c <= FIELD.c1; c++) {
      if (r === tilePair.r && (c === tilePair.c1 || c === tilePair.c1 - 1 || c === tilePair.c2)) continue;
      if (canPlace(dmap, extraVisi.position, r, c)) {
        thirdTile = [r, c];
        break;
      }
    }
  }
  assert.ok(thirdTile);
  give(m, ps, extraVisi.chessId, 'board', thirdTile);
  ps.recompute();

  assert.equal(Boolean(ps.bondsView().preciShip?.active), true, 'preciShip active (Naihe + Wenshi)');
  assert.equal(Boolean(ps.bondsView().visiShip?.active), true, 'visiShip active');
  assert.equal(Boolean(ps.bondsView().arcaneShip?.active), false, 'arcaneShip inactive');

  // 1) 触发真实的休整期开始（onRoundStart -> SERVER_PREP_START）：
  // 精准（奈何 + 身后温氏共有）结算两次 +3 + +3 = +6；远见（仅奈何）+3；未激活奥术 +0
  const beforeP = ps.layers.preciShip || 0;
  const beforeV = ps.layers.visiShip || 0;
  m.dispatch(ps, 'onRoundStart', { round: 2 });
  assert.equal((ps.layers.preciShip || 0) - beforeP, 6, 'shared active bond preciShip settled twice (+3 + +3)');
  assert.equal((ps.layers.visiShip || 0) - beforeV, 3, 'Naihe active bond visiShip +3');
  assert.equal(ps.layers.arcaneShip || 0, 0, 'inactive arcaneShip +0');

  // 2) 将奈何朝向改为 RIGHT（身后一格 c1 - 1 为空或不可部署），仅结算奈何自身（精准 +3，远见 +3）
  pNaihe.dir = 'RIGHT';
  const beforeEmptyP = ps.layers.preciShip;
  const beforeEmptyV = ps.layers.visiShip;
  m.dispatch(ps, 'onRoundStart', { round: 3 });
  assert.equal(ps.layers.preciShip - beforeEmptyP, 3, 'empty/non-deployable behind settles only Naihe (+3)');
  assert.equal(ps.layers.visiShip - beforeEmptyV, 3);

  // 3) 精锐奈何 (_b) 改为 +6（与身后温氏共享的精准结算两次 +6 + +6 = +12）
  pNaihe.id = 'chess_naihe_b';
  pNaihe.dir = 'LEFT';
  ps.recompute();
  const beforeEliteP = ps.layers.preciShip;
  const beforeEliteV = ps.layers.visiShip;
  m.dispatch(ps, 'onRoundStart', { round: 4 });
  assert.equal(ps.layers.preciShip - beforeEliteP, 12, 'elite Naihe + behind settles shared bond +6 + +6 = +12');
  assert.equal(ps.layers.visiShip - beforeEliteV, 6, 'elite Naihe settles own active bond +6');

  m.dispose();
});

test('奈何天赋与技能：悬壶天生+12技力、余音15%/30%/75%庇护、1/2技能模板切换、三技能有生无死的恒常全机制', async () => {
  const { data } = await setupCustomSim();
  const dummyEnemy = enemyRec({ key: 'enemy_dummy_naihe', hp: 4000, atk: 0, def: 0, res: 0, speed: 0 });
  const frontTank = chessRec({ id: 'test_front_tank_a', profession: 'TANK', position: 'MELEE', stats: { maxHp: 10000, atk: 0, def: 300 } });
  const backTank = chessRec({ id: 'test_back_tank_a', profession: 'TANK', position: 'MELEE', stats: { maxHp: 15000, atk: 0, def: 300 } });

  const mergedData = new DataSource(
    {
      chess: { ...data.chess, test_front_tank_a: frontTank, test_back_tank_a: backTank },
      enemies: { ...data.enemies, enemy_dummy_naihe: dummyEnemy },
      garrisons: data.garrisons,
    },
    new DataSource(data),
  );

  // 1) 验证一技能「攻击力强化·γ型」(skillIndex: 0) 与二技能「迅捷打击·γ型」(skillIndex: 1)
  const hS1 = makeBattle({
    data: mergedData,
    players: [{
      playerId: 'p1',
      units: [{ chessId: 'chess_naihe_a', row: 10, col: 5, dir: 'RIGHT', skillIndex: 0 }],
    }],
  });
  hS1.step(1);
  const naiheS1 = hS1.unit('chess_naihe_a');
  // S1 initSp 15 + 悬壶天生 12 = 27 (+ 0.1s 自然恢复)
  assert.ok(naiheS1.skill.sp >= 27 && naiheS1.skill.sp < 28);
  naiheS1.skill.gainSp(5, 'test');
  assert.equal(naiheS1.skill.activate('manual'), true);
  assert.ok(Math.abs(naiheS1.s.atk - 508 * 2) < 1e-4);

  const hS2 = makeBattle({
    data: mergedData,
    players: [{
      playerId: 'p1',
      units: [{ chessId: 'chess_naihe_a', row: 10, col: 5, dir: 'RIGHT', skillIndex: 1 }],
    }],
  });
  hS2.step(1);
  const naiheS2 = hS2.unit('chess_naihe_a');
  naiheS2.skill.gainSp(10, 'test');
  assert.equal(naiheS2.skill.activate('manual'), true);
  assert.ok(Math.abs(naiheS2.s.atk - 508 * 1.45) < 1e-3);
  assert.equal(naiheS2.s.aspd, 145);

  // 2) 验证三技能「有生无死的恒常」(skillIndex: 2，默认技能)
  const h = makeBattle({
    data: mergedData,
    players: [{
      playerId: 'p1',
      units: [
        // 奈何在 (10, 5) 朝 RIGHT，y-2 范围为 row 9..11, col 4..7
        { chessId: 'chess_naihe_a', row: 10, col: 5, dir: 'RIGHT', skillIndex: 2 },
        // 前方攻击范围内 (10, 6)，生命上限 10000 => 应获得「贤医」
        { chessId: 'test_front_tank_a', row: 10, col: 6, dir: 'RIGHT' },
        // 身后攻击范围内 (10, 4)，生命上限 15000 虽更高，但不在“前方”范围内 => 不应获得「贤医」
        { chessId: 'test_back_tank_a', row: 10, col: 4, dir: 'RIGHT' },
      ],
    }],
    autoFinish: false,
  });

  // 先不放敌人，启动战斗检查部署技力 48 + 12 = 60 与常态第二天赋 15% 庇护 (takenMul = 0.85)
  h.b.start();
  const naihe = h.unit('chess_naihe_a');
  const frontOp = h.unit('test_front_tank_a');
  const backOp = h.unit('test_back_tank_a');
  assert.equal(naihe.skill.sp, 60);
  assert.equal(naihe.skill.ready, true);
  assert.ok(Math.abs(frontOp.s.physTakenMul - 0.85) < 1e-6);
  assert.ok(Math.abs(frontOp.s.artsTakenMul - 0.85) < 1e-6);

  // 在奈何攻击范围内 (10, 6) 生成 2 名 4000 血 0 法抗敌人 => S3 自动触发！
  // S3 开启先挂载自身攻击力 +100% (508 * 2 = 1016)，随后对每名敌人造成：1016 * 1.5 + 4000 * (2 * 5%) = 1524 + 400 = 1924 法术伤害！
  const e1 = h.spawn('enemy_dummy_naihe', { pos: [10, 6] });
  const e2 = h.spawn('enemy_dummy_naihe', { pos: [10, 7] });
  h.step(1);

  assert.equal(naihe.skill.active, true, 'S3 auto-activated when enemies entered range');
  assert.ok(Math.abs((4000 - e1.hp) - 1924) < 1e-3, `enemy 1 took 1924 arts dmg, got ${4000 - e1.hp}`);
  assert.ok(Math.abs((4000 - e2.hp) - 1924) < 1e-3);

  const xianyiKey = `naihe:s3:xianyi:${naihe.id}`;
  const shieldKey = `naihe:s3:shield:${naihe.id}`;
  assert.equal(frontOp.hasBuff(xianyiKey), true, 'front highest-HP op received Xianyi');
  assert.equal(backOp.hasBuff(xianyiKey), false, 'behind op ignored by Xianyi');

  // 场上所有我方干员均获得屏障（frontOp/backOp 获得 1924；奈何自身生命上限 1685，按 80% 生命上限封顶为 1348！）
  assert.ok(Math.abs((frontOp.findBuff(shieldKey)?.shield ?? 0) - 1924) < 1e-3);
  assert.ok(Math.abs((backOp.findBuff(shieldKey)?.shield ?? 0) - 1924) < 1e-3);
  assert.ok(Math.abs((naihe.findBuff(shieldKey)?.shield ?? 0) - 1685 * 0.8) < 1e-3, 'Naihe barrier capped at 80% of own maxHp');

  // S3 期间：拥有屏障的我方单位庇护提升至 5 倍 = 75% (takenMul = 0.25)；范围内我方干员攻击力 +50%、攻速 +50
  assert.ok(Math.abs(frontOp.s.physTakenMul - 0.25) < 1e-6);
  assert.ok(Math.abs(frontOp.s.artsTakenMul - 0.25) < 1e-6);
  assert.equal(frontOp.s.aspd, 150);
  // 奈何自身攻击力 +100% 且位于自身攻击范围 +50% => +150% (508 * 2.5 = 1270)，攻速 100 + 100 + 50 = 250
  assert.ok(Math.abs(naihe.s.atk - 508 * 2.5) < 1e-3);
  assert.equal(naihe.s.aspd, 250);

  // 验证溢出治疗 50% 转化为“可叠加”屏障：已有 1924 盾，令 frontOp 掉血 100，奈何治疗 700 => 溢出 600 => +300 盾 => 1924 + 300 = 2224！
  frontOp.hp = frontOp.s.maxHp - 100;
  h.b.heal(naihe, frontOp, 700);
  assert.ok(Math.abs((frontOp.findBuff(shieldKey)?.shield ?? 0) - 2224) < 1e-3, 'overheal shield stacks on existing S3 shield');

  // 再大额溢出治疗测试 80% 生命上限封顶（10000 * 0.8 = 8000）
  h.b.heal(naihe, frontOp, 20000);
  assert.ok(Math.abs((frontOp.findBuff(shieldKey)?.shield ?? 0) - 8000) < 1e-3, 'stacked shield capped at 80% maxHp');

  // 先移除 backOp 的屏障验证 S3 期间无屏障友军庇护为 30% (takenMul = 0.70)，随后补回屏障以测试技能结束消盾
  h.b.removeBuff(backOp, shieldKey);
  h.step(1);
  assert.ok(Math.abs(backOp.s.physTakenMul - 0.70) < 1e-6, 'unshielded ally during S3 has 30% shelter (2x)');
  h.b.addBuff(backOp, { key: shieldKey, source: naihe, shield: 1500, duration: 70, refresh: 'replace' });
  h.step(1);

  // 为被标记「贤医」的 frontOp 挂载满额屏障、无敌与 fatal 免死拦截，推进 3 秒：
  // 参考归溟幽灵鲨二技能「视为被击倒」，无视屏障、无敌与免死直接将 frontOp 击倒！
  frontOp.hp = 10000;
  h.b.addBuff(frontOp, { key: 'test:invuln', flags: { invulnerable: true }, duration: 10 });
  h.b.on('fatal', (c) => { if (c.unit === frontOp) c.prevented = true; });
  h.run(3.05);
  assert.equal(frontOp.alive, false, 'Xianyi directly knocked out frontOp bypassing shields, invulnerable, and fatal-undying');
  assert.equal(frontOp.removeReason, 'killed');

  // 技能结束时，场上残余 S3 屏障立即消失，庇护恢复常态 15% (0.85)
  assert.ok((backOp.findBuff(shieldKey)?.shield ?? 0) > 0);
  naihe.skill.end('duration');
  assert.equal(backOp.findBuff(shieldKey), null, 'S3 shield removed when skill ends');
  assert.ok(Math.abs(backOp.s.physTakenMul - 0.85) < 1e-6);

  // 3) 边界验证 A：被标记目标为傀儡师本体（归溟幽灵鲨）时，3 秒「贤医」直接触发替身切换（dollSwitch）
  const hDoll = makeBattle({
    data: mergedData,
    players: [{
      playerId: 'p1',
      units: [
        { chessId: 'chess_naihe_a', row: 10, col: 5, dir: 'RIGHT', skillIndex: 2 },
        { chessId: 'chess_char_5_13_a', row: 10, col: 6, dir: 'RIGHT' },
      ],
    }],
    autoFinish: false,
  });
  hDoll.b.start();
  hDoll.spawn('enemy_dummy_naihe', { pos: [10, 6] });
  hDoll.step(1);
  const ghost2 = hDoll.unit('chess_char_5_13_a');
  assert.equal(ghost2.hasBuff(`naihe:s3:xianyi:${hDoll.unit('chess_naihe_a').id}`), true);
  assert.equal(Boolean(ghost2.trait.doll), false);
  hDoll.run(3.1);
  assert.equal(ghost2.alive, true);
  assert.equal(ghost2.trait.doll, true, 'dollkeeper main body directly switched to substitute via dollSwitch');

  // 4) 边界验证 B：前方范围内无我方干员时，跳过「贤医」，其余效果照常结算
  const hNoFront = makeBattle({
    data: mergedData,
    players: [{
      playerId: 'p1',
      units: [
        { chessId: 'chess_naihe_a', row: 10, col: 5, dir: 'RIGHT', skillIndex: 2 },
        { chessId: 'test_back_tank_a', row: 10, col: 4, dir: 'RIGHT' },
      ],
    }],
    autoFinish: false,
  });
  hNoFront.b.start();
  hNoFront.spawn('enemy_dummy_naihe', { pos: [10, 6] });
  hNoFront.step(1);
  const backOnly = hNoFront.unit('test_back_tank_a');
  assert.equal(hNoFront.unit('chess_naihe_a').skill.active, true);
  assert.ok((backOnly.findBuff(`naihe:s3:shield:${hNoFront.unit('chess_naihe_a').id}`)?.shield ?? 0) > 0);
  hNoFront.run(3.5);
  assert.equal(backOnly.hp, 15000, 'no true damage dealt when front range had no allied operator');
});

test('温氏特性、卫戍特质、天赋与技能：怪杰流失保底1血、请罪曲线、夜诊优先友军、落炭隐匿二连击、之死靡它3目标与回技力及特质边界', async () => {
  const { data } = await setupCustomSim();
  const dummyEnemy = enemyRec({ key: 'enemy_dummy_wenshi', hp: 8000, atk: 0, def: 0, res: 0, speed: 0 });
  // 构造一名带“自动攻击回复强力击”的干员与一名带“被动技能”的干员，验证它们不触发温氏卫戍特质
  const powerStrikeAlly = chessRec({
    id: 'test_powerstrike_a',
    profession: 'WARRIOR',
    position: 'MELEE',
    stats: { maxHp: 3000, atk: 500, def: 100 },
    skill: {
      skillId: 'sk_ps_test',
      name: '强力击测试',
      skillType: 'AUTO',
      duration: 0,
      spType: 'INCREASE_WHEN_ATTACK',
      spCost: 2,
      initSp: 2,
      bb: { atk_scale: 1.5 },
      trigger: { rule: 'DEFAULT' },
    },
  });
  const passiveAlly = chessRec({
    id: 'test_passive_a',
    profession: 'WARRIOR',
    position: 'MELEE',
    stats: { maxHp: 3000, atk: 500, def: 100 },
    skill: {
      skillId: 'sk_passive_test',
      name: '被动测试',
      skillType: 'PASSIVE',
      duration: -1,
      spType: 'ON_DEPLOY',
      spCost: 0,
      initSp: 0,
      bb: { atk: 0.2 },
      trigger: { rule: 'DEFAULT' },
    },
  });

  const mergedData = new DataSource(
    {
      chess: { ...data.chess, test_powerstrike_a: powerStrikeAlly, test_passive_a: passiveAlly },
      enemies: { ...data.enemies, enemy_dummy_wenshi: dummyEnemy },
      garrisons: data.garrisons,
    },
    new DataSource(data),
  );

  // --- 子测试 A：二技能「落炭」（0/0 无限持续、默认开启、隐匿、二连击）+ 卫戍特质边界 ---
  const hS2 = makeBattle({
    data: mergedData,
    players: [{
      playerId: 'p1',
      bonds: {
        arcaneShip: { count: 3, active: true, tier: 1, layers: 0 },
        preciShip: { count: 1, active: false, tier: 0, layers: 0 }, // 仅激活奥术
      },
      units: [
        { chessId: 'chess_wenshi_a', row: 10, col: 4, dir: 'RIGHT', skillIndex: 1 },
        { chessId: 'test_powerstrike_a', row: 10, col: 5, dir: 'RIGHT' },
        { chessId: 'test_passive_a', row: 11, col: 5, dir: 'RIGHT' },
      ],
    }],
    autoFinish: false,
  });

  hS2.b.start();
  const wenshi2 = hS2.unit('chess_wenshi_a');
  const psAlly = hS2.unit('test_powerstrike_a');

  // 1) 部署瞬间：被动技能不计入，温氏自身二技能「落炭」默认开启计 1 次 => 已激活的奥术 +4，未激活的精准 +0；且阻挡数-1 (1 -> 0)
  assert.equal(wenshi2.skill.active, true);
  assert.equal(wenshi2.s.flags.stealth, true, 'S2 grants stealth');
  assert.equal(wenshi2.s.blockCnt, 0, 'S2 reduces blockCnt by 1 (1 -> 0)');
  const eOverlap = hS2.spawn('enemy_dummy_wenshi', { pos: [10, 4] });
  assert.equal(hS2.b._checkBlock(eOverlap), false, 'ground enemy overlapping Wenshi is not blocked while S2 blockCnt is 0');
  assert.equal(eOverlap.blockedBy, null);
  hS2.b.kill(eOverlap, null);
  hS2.b.addBuff(wenshi2, { key: 'test:block_plus_one', mods: { blockCnt: 1 } });
  assert.equal(wenshi2.s.blockCnt, 1, 'S2 is blockCnt -1 rather than forced 0');
  hS2.b.removeBuff(wenshi2, 'test:block_plus_one');
  assert.equal(wenshi2.s.blockCnt, 0);
  assert.equal(hS2.b.getPlayer('p1').bonds.arcaneShip.layers, 4);
  assert.equal(hS2.b.getPlayer('p1').bonds.preciShip.layers, 0);

  // 2) 自动攻击回复强力击开启不计入温氏卫戍特质
  assert.equal(psAlly.skill.activate('DEFAULT'), true);
  assert.equal(hS2.b.getPlayer('p1').bonds.arcaneShip.layers, 4, 'auto attack-recovery power-strike did not trigger garrison');

  // 3) 第二天赋「请罪」：满血攻击力 -50% (630 * 0.5 = 315)
  assert.ok(Math.abs(wenshi2.s.atk - 315) < 1e-4);

  // 4) 场上无敌人时，温氏依然主动攻击范围内我方干员（常态法术伤害无视 100 防御，psAlly 法抗 0），且 S2 为二连击（每次命中 315*0.15 = 47.25，二连击共扣 94.5 HP），并赋予 15% 鼓舞与 +20 攻速（不叠加）
  const hpBefore = psAlly.hp;
  hS2.step(2);
  assert.equal(wenshi2.stats.attacks, 1);
  const hpLostOneSwing = hpBefore - psAlly.hp;
  assert.ok(Math.abs(hpLostOneSwing - (315 * 0.15 * 2)) < 1e-3, `expected 2 hits of 15% arts dmg, got ${hpLostOneSwing}`);
  assert.equal(psAlly.hasBuff('wenshi:yezhen'), true);
  assert.equal(psAlly.s.aspd, 120);

  // 5) 怪杰特性每秒流失 3% 最大生命且不会使自身生命低于 1；生命为 1 时「请罪」达到 +200% (630 * 3 = 1890)
  wenshi2.hp = 1050; // 损失 50% => -50% + 125% = +75% (630 * 1.75 = 1102.5)
  hS2.step(1);
  assert.ok(Math.abs(wenshi2.s.atk - 1102.5) < 1e-3);

  wenshi2.hp = 40;
  hS2.run(3.0);
  assert.equal(wenshi2.alive, true);
  assert.equal(wenshi2.hp, 1, 'geek HP drain floored at 1 HP');
  assert.ok(Math.abs(wenshi2.s.atk - 1890) < 1e-3, '1 HP reaches +200% ATK');

  // --- 子测试 B：精锐温氏 + 三技能「之死靡它」（3 目标优先友军补打敌人 100% 伤害、25% 鼓舞/+35 攻速、回 1 技力与锁技力不生效、特质 4 次上限） ---
  const hS3 = makeBattle({
    data: mergedData,
    players: [{
      playerId: 'p1',
      bonds: {
        arcaneShip: { count: 3, active: true, tier: 1, layers: 0 },
        preciShip: { count: 3, active: true, tier: 1, layers: 0 },
      },
      units: [
        // 温氏精锐在 (10, 4) 朝 RIGHT，3-3 范围为 row 9..11, col 4..7
        { chessId: 'chess_wenshi_b', row: 10, col: 4, dir: 'RIGHT', skillIndex: 2 },
        // 范围内仅 2 名友方干员（不足 3 人 => 剩余 1 个名额补打范围内敌人）
        { chessId: 'chess_naihe_a', row: 9, col: 5, dir: 'RIGHT', skillIndex: 0 },
        { chessId: 'chess_naihe_a', row: 11, col: 5, dir: 'RIGHT', skillIndex: 0 },
      ],
    }],
    autoFinish: false,
  });

  hS3.b.start();
  const wenshi3 = hS3.unit('chess_wenshi_b');
  const allies = hS3.allies().filter((u) => u.defId === 'chess_naihe_a');
  assert.equal(allies.length, 2);
  const [allyUnlocked, allyLocked] = allies;

  // 在范围内放 2 名敌人
  const foe1 = hS3.spawn('enemy_dummy_wenshi', { pos: [10, 6] });
  const foe2 = hS3.spawn('enemy_dummy_wenshi', { pos: [10, 7] });
  hS3.b._buildEnemyIndex();

  // allyUnlocked 处于未开技可回技力状态 (sp = 10/30)；allyLocked 开启一技能处于持续锁技力状态
  allyUnlocked.skill.sp = 10;
  allyUnlocked.skill.charges = 0;
  allyLocked.skill.charges = 1;
  assert.equal(allyLocked.skill.activate('manual'), true); // 特质触发第 1 次 (+8)

  wenshi3.hp = 1; // 精锐 788 * 3 = 2364 攻击力
  wenshi3.skill.charges = 1;
  assert.equal(wenshi3.skill.activate('manual'), true); // 特质触发第 2 次 (+16)
  assert.equal(hS3.b.getPlayer('p1').bonds.arcaneShip.layers, 16);
  assert.equal(hS3.b.getPlayer('p1').bonds.preciShip.layers, 16);

  // 执行一次三技能期间攻击并让弓箭弹道命中敌人
  const spBefore = allyUnlocked.skill.sp;
  const lockedSpBefore = allyLocked.skill.sp;
  const allyBaseAtkBeforeInspire = allyUnlocked.s.atk;
  hS3.b.forceAttack(wenshi3);
  const expectedWenshiAtk = wenshi3.s.atk;
  for (let i = 0; i < 8; i++) hS3.b.projectiles.update(0.1);

  // 验证：1) 未锁技力友军恢复 1 点技力，锁技力友军技力不变
  assert.ok(Math.abs(allyUnlocked.skill.sp - (spBefore + 1)) < 1e-6, 'unlocked ally gained +1 SP');
  assert.equal(allyLocked.skill.sp, lockedSpBefore, 'SP-locked ally gained 0 SP');

  // 验证：2) 第一天赋鼓舞升至温氏当前攻击力的 25%、攻速升至 +35
  const yezhenBuff = allyUnlocked.findBuff('wenshi:yezhen');
  assert.ok(yezhenBuff, 'yezhen buff applied');
  assert.equal(yezhenBuff.mods.aspd, 35);
  assert.ok(Math.abs(yezhenBuff.mods.atkFinal - expectedWenshiAtk * 0.25) < 1e-3);
  assert.ok(Math.abs(allyUnlocked.s.atk - (allyBaseAtkBeforeInspire + expectedWenshiAtk * 0.25)) < 1e-3);

  // 验证：3) 2 名友军 + 1 名敌人被命中（共 3 目标），被命中的敌人按 100% 全额伤害结算！
  const damagedFoes = [foe1, foe2].filter((f) => f.hp < 8000);
  assert.equal(damagedFoes.length, 1, 'remaining 1 target slot hit 1 enemy');
  assert.ok(Math.abs((8000 - damagedFoes[0].hp) - expectedWenshiAtk) < 1e-2, 'enemy took 100% full ATK damage');

  // 验证：4) 单场战斗最多触发 4 次（精锐上限各 32 层）
  for (let k = 0; k < 4; k++) {
    allyUnlocked.skill.end('stopped');
    allyUnlocked.skill.charges = 1;
    allyUnlocked.skill.activate('manual');
  }
  assert.equal(hS3.b.getPlayer('p1').bonds.arcaneShip.layers, 32);
  assert.equal(hS3.b.getPlayer('p1').bonds.preciShip.layers, 32);
});

test('前后端同构与HTTP服务验证：/custom-kits.js 与静态资源可正常访问，且服务端与浏览器端 BattleSpec 模拟摘要完全一致', async () => {
  const srv = await startServer({ port: 0, host: '127.0.0.1', customDir: DEFAULT_CUSTOM_DIR, log: QUIET });
  try {
    const base = srv.url || `http://127.0.0.1:${srv.port}`;
    for (const urlPath of [
      '/custom-kits.js',
      '/custom-kits/char_naihe.js',
      '/custom-kits/char_wenshi.js',
      '/custom-assets/char_naihe/avatar.png',
      '/custom-assets/char_naihe/portrait.png',
      '/custom-assets/char_naihe/idle.png',
      '/custom-assets/char_naihe/skill3.png',
      '/custom-assets/char_wenshi/avatar.png',
      '/custom-assets/char_wenshi/portrait.png',
      '/custom-assets/char_wenshi/idle.png',
      '/custom-assets/char_wenshi/skill2.png',
      '/custom-assets/char_wenshi/skill3.png',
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
      seed: 20261225,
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

    // 将奈何与温氏部署上场，进入实战回合生成真实 BattleSpec
    const dmap = m.deployMapFor(ps);
    const rangedTiles = [];
    for (let r = FIELD.r0; r <= FIELD.r1; r++) {
      for (let c = FIELD.c0; c <= FIELD.c1; c++) {
        if (canPlace(dmap, 'RANGED', r, c)) rangedTiles.push([r, c]);
      }
    }
    assert.ok(rangedTiles.length >= 2);
    give(m, ps, 'chess_naihe_a', 'board', rangedTiles[0]);
    give(m, ps, 'chess_wenshi_a', 'board', rangedTiles[1]);
    assert.deepEqual(m.handle('p_0', { t: 'g.ready', ready: true }), { ok: true });
    hm.runToPhase('COMBAT');
    const field = m.fields[0];
    assert.ok(field && field.spec, 'BattleSpec generated');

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
    assert.deepEqual(resultDigest(clientRes), resultDigest(serverRes), 'Browser & Server BattleSpec digests match 100%');

    // 验证 3 张同名普通棋子自动合成为精锐金色版 (_b)
    for (const cid of ['chess_naihe_a', 'chess_wenshi_a']) {
      ps.hand.fill(null);
      ps.board.clear();
      ps.acquireChess(cid, { fromPool: false, silent: true });
      ps.acquireChess(cid, { fromPool: false, silent: true });
      const merged = ps.acquireChess(cid, { fromPool: false, silent: true });
      assert.equal(merged.id, cid.replace(/_a$/, '_b'));
    }

    m.dispose();
  } finally {
    delete globalThis.__testImportHttp;
    await srv.close();
  }
});
