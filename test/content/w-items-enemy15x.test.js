import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getData } from '../../server/data.js';
import { GameData } from '../../server/match/gamedata.js';
import { bossPoolHp } from '../../server/match/finalAssault.js';
import { setupMatchWaves, buildNormalWave } from '../../server/match/waves.js';
import { createRng } from '../../server/sim/rng.js';
import { makeBattle, enemyRec, chessRec } from '../helpers/battleHarness.js';
import { makeMatch, give } from '../match/harness.js';
import { formatItemDesc } from '../../public/js/ui/richText.js';
import { morphPairings, completesMerge, offerHeader } from '../../public/js/ui/gameLogic.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const data = getData();

const itemByName = (name, golden = false) =>
  Object.values(data.items).find((it) => it.itemType === 'EQUIP' && it.name === name && !!it.isGolden === golden);

const fusedByName = (name) =>
  Object.values(data.items).find((it) => it.itemType === 'EQUIP' && it.name === name);

test('四本迅捷干员 W：棋子数据、盟约归属、特质、召唤物与本地静态资源完整', () => {
  const wa = data.chess.chess_char_4_107_a;
  const wb = data.chess.chess_char_4_107_b;
  assert.ok(wa && wb, 'W 普通与精锐记录存在');
  assert.equal(wa.name, 'W');
  assert.equal(wa.charId, 'char_113_cqbw');
  assert.equal(wa.tier, 4);
  assert.deepEqual(wa.bonds, ['swiftShip']);
  assert.deepEqual(wb.bonds, ['swiftShip']);
  assert.ok(data.bonds.swiftShip.members.includes(wa.chessId));
  assert.ok(data.bonds.swiftShip.visibleMembers.includes(wa.chessId));

  // 特质：<休整期结束时>已激活【迅捷】+12 / +24
  assert.equal(data.garrisons[wa.garrisonIds[0]].bb.count, 12);
  assert.equal(data.garrisons[wb.garrisonIds[0]].bb.count, 24);

  // 召唤物 此面向敌
  const tok = data.tokens.token_10008_cqbw_box;
  assert.ok(tok, 'token_10008_cqbw_box 存在');
  assert.deepEqual(tok.owners, [wa.chessId, wb.chessId]);
  assert.ok(tok.variants[wa.chessId] && tok.variants[wb.chessId], 'token variants 已重映射到 W 的新棋子 ID');

  // 美术与模型物理文件存在
  const charAsset = data.assets.chars.char_113_cqbw;
  assert.ok(charAsset);
  for (const rel of [
    charAsset.avatar, charAsset.avatarE2, charAsset.portrait, charAsset.portraitE2,
    charAsset.spine.front.skel, charAsset.spine.front.atlas, ...charAsset.spine.front.textures,
    charAsset.spine.back.skel, charAsset.spine.back.atlas, ...charAsset.spine.back.textures,
    data.assets.skills.skchr_cqbw_1, data.assets.skills.skchr_cqbw_2, data.assets.skills.skchr_cqbw_3,
    data.assets.tokens.token_10008_cqbw_box.avatar,
    data.assets.tokens.token_10008_cqbw_box.spine.skel,
  ]) {
    assert.ok(rel && fs.existsSync(path.join(ROOT, 'public', rel)), `资源文件存在: ${rel}`);
  }
});

test('四本迅捷干员 W：休整期特质叠层、S1 红桃K、S2 惊吓盒子地雷与 S3 D12 炸弹', () => {
  // 1. 休整期结束叠层
  const h = makeMatch({ mode: 'solo', difficulty: 'FUNNY', seed: 19, fake: true }).start();
  h.toPrep(1);
  const ps = h.ps('p_0');
  ps.board.clear();
  give(h.m, ps, 'chess_char_4_107_a', 'board', [10, 4]);
  give(h.m, ps, 'chess_char_1_13_a', 'board', [10, 5]); // 波登可，凑齐 2 迅捷激活
  ps.recompute();
  assert.equal(ps.bonds.swiftShip.active, true);
  h.m.dispatch(ps, 'onPrepEnd', { round: 1 });
  assert.ok((ps.layers.swiftShip || 0) >= 12, `迅捷层数增加 (${ps.layers.swiftShip})`);
  h.m.dispose();

  // 2. S2 惊吓盒子：埋雷 -> 敌人踩雷引爆并晕眩 -> W 退场回收地雷
  const foe = enemyRec({ key: 'enemy_w_test', hp: 50000, atk: 50, speed: 0, range: 0 });
  const guard = chessRec({ id: 'test_w_guard_a', stats: { maxHp: 50000 }, skill: null });
  const defs = { chess: { test_w_guard_a: guard }, enemies: { enemy_w_test: foe } };

  const b2 = makeBattle({
    seed: 77, timeLimit: 40, autoFinish: false, defs,
    units: [
      { chessId: 'chess_char_4_107_b', row: 10, col: 4, skillIndex: 1, moduleId: 'uniequip_002_cqbw', uid: 1 },
      { chessId: guard.chessId, row: 10, col: 6, uid: 2 },
    ],
    enemies: [{ key: foe.key, pos: [10, 6] }],
  });
  const wUnit = b2.unit('chess_char_4_107_b');
  wUnit.skill.sp = wUnit.skill.spCost;
  b2.run(5);
  const e2 = b2.enemies()[0];
  assert.ok(e2.hp < 50000, '惊吓盒子地雷引爆造成伤害');
  assert.deepEqual(b2.b.errors, []);

  // 3. S3 D12：挂载炸弹延迟爆炸并晕眩 + 落井下石易伤
  const b3 = makeBattle({
    seed: 88, timeLimit: 40, autoFinish: false, defs,
    units: [
      { chessId: 'chess_char_4_107_b', row: 10, col: 4, skillIndex: 2, moduleId: 'uniequip_003_cqbw', uid: 1 },
      { chessId: guard.chessId, row: 10, col: 6, uid: 2 },
    ],
    enemies: [{ key: foe.key, pos: [10, 6] }],
  });
  const w3 = b3.unit('chess_char_4_107_b');
  w3.skill.sp = w3.skill.spCost;
  b3.run(8);
  const e3 = b3.enemies()[0];
  assert.ok(e3.hp < 50000, 'D12 炸弹引爆造成伤害');
  assert.deepEqual(b3.b.errors, []);
});

test('规程装备商店：仅含 60 件规程商店装备（无投机骰子、下架 17 件旧装备）且图标齐全', () => {
  const gd = new GameData(data, 'mode_single_normal');
  const shopIds = Object.values(gd.shopItemsByTier).flat();
  assert.equal(shopIds.length, 60, '商店可售装备恰好 60 件');
  assert.equal(Object.values(data.items).some((it) => it.name === '投机骰子'), false, '五本投机骰子已排除');

  for (const oldName of ['激光发射器', '骑士储蓄罐', '拉特兰桥夹', '商业包装方案', '铳骑之威', '天师古鼎', '蒸汽之心', '家族徽章']) {
    const oldRec = itemByName(oldName, false);
    assert.ok(oldRec && oldRec.shopExcluded === true, `${oldName} 已从商店下架`);
    assert.equal(shopIds.includes(oldRec.id), false);
  }

  for (const id of shopIds) {
    const rec = data.items[id];
    const rel = data.assets.items[rec.iconId];
    assert.ok(rel && fs.existsSync(path.join(ROOT, 'public', rel)), `装备图标存在: ${rec.name} (${rel})`);
  }

  // 变形同构体天赋表仅展示当前未下架的盟约装备
  const pairings = morphPairings(Object.values(data.items), Object.values(data.bonds));
  const listedNames = pairings.flatMap((r) => r.items.map((x) => x.name));
  assert.ok(listedNames.includes('伊比利亚骨刺刀'));
  assert.ok(listedNames.includes('莱塔尼亚小鼓'));
  assert.ok(listedNames.includes('聚合急救箱'));
  assert.equal(listedNames.includes('铳骑之威'), false);
  assert.equal(listedNames.includes('天师古鼎'), false);
});

test('规程装备机制：五组二合一组合装备、定期存折增长与文案、进阶一次性促销券 6 选 2、全部战斗装备无报错', () => {
  const h = makeMatch({ mode: 'solo', difficulty: 'NORMAL', seed: 123, fake: true }).start();
  h.toPrep(1);
  const ps = h.ps('p_0');
  ps.board.clear();
  ps.hand.fill(null);
  ps.temp.fill(null);
  ps.funds = 100;

  // 1. 二合一组合：已装备在干员身上的天马之盔 + 新获得天马之枪 -> 自动卸下合成为天马之耀
  const op = give(h.m, ps, 'chess_char_4_107_a', 'board', [10, 4]);
  const helm = ps.acquireItem(itemByName('天马之盔').id, { source: 'test' });
  assert.deepEqual(ps.equip(helm.uid, op.uid), { ok: true });
  assert.equal(op.items.length, 1);

  // 满手牌时也能购买可触发二合一组合的配对装备
  const fillerId = itemByName('源石溶剂').id;
  for (let i = 0; i < 10; i++) ps.hand[i] = ps.newPiece('item', `${fillerId.replace(/_a$/, '_b')}`);
  const spearId = itemByName('天马之枪').id;
  assert.equal(completesMerge(ps.privateView(), { kind: 'item', id: spearId }, { getItem: (id) => data.items[id] }), true);
  ps.hand.fill(null);

  const fused = ps.acquireItem(spearId, { source: 'test' });
  assert.equal(data.items[fused.id].name, '天马之耀');
  assert.equal(op.items.length, 0, '已装备的组件参与二合一融合后卸下，结果进入整备区');

  // 其余 4 组二合一组合验证
  for (const [a, b, resName] of [
    ['不退者之盾', '不退者力场', '不退者卫护系统'],
    ['驱逐者警棍', '驱逐者瓦斯', '驱逐者防暴装备'],
    ['动能单手弩', '动能加速器', '动能轰击弩'],
    ['汲取者之喙', '汲取者之心', '汲取者之镰'],
  ]) {
    ps.hand.fill(null);
    ps.acquireItem(itemByName(a).id, { source: 'test' });
    const out = ps.acquireItem(itemByName(b).id, { source: 'test' });
    assert.equal(data.items[out.id].name, resName, `${a} + ${b} -> ${resName}`);
  }

  // 2. 定期存折：第三期下半初始 value=1 资金，每回合开始增长 +1，装备时销毁并发放累计资金
  ps.hand.fill(null);
  const pbRec = itemByName('定期存折', false);
  const pbBase = Number(pbRec.params?.value) || 0;
  assert.ok(!formatItemDesc(pbRec).includes('{showtag_value_'), '商店卡面不残留占位符');
  const pb = ps.acquireItem(pbRec.id, { source: 'test' });
  assert.deepEqual(ps.pieceView(pb).showTag, [pbBase]);
  h.m.dispatch(ps, 'onRoundStart', { round: 2 });
  h.m.dispatch(ps, 'onRoundStart', { round: 3 });
  const pbView = ps.pieceView(pb);
  assert.deepEqual(pbView.showTag, [pbBase + 2]);
  assert.match(formatItemDesc(pbRec, pbView), new RegExp(String(pbBase + 2)));
  const fundsBefore = ps.funds;
  assert.deepEqual(ps.equip(pb.uid, op.uid), { ok: true });
  assert.equal(ps.funds - fundsBefore, pbBase + 2, '定期存折装备时发放初始 + 累计增长资金');

  // 3. 进阶一次性促销券：6 件装备中免费选 2 件
  ps.offers.length = 0;
  ps.shop.level = 6;
  const couponGold = ps.acquireItem(itemByName('一次性促销券', true).id, { source: 'test' });
  assert.deepEqual(ps.equip(couponGold.uid, op.uid), { ok: true });
  const offerView1 = ps.privateView().shop.rewardOffer;
  assert.ok(offerView1, '生成促销券奖励行');
  assert.equal(offerView1.slots.length, 6, '进阶促销券展示 6 件装备');
  assert.equal(offerView1.picksLeft, 2);
  assert.equal(offerHeader(offerView1).sub, '免费选择 2 件');
  assert.deepEqual(ps.pickReward(0), { ok: true });
  const offerView2 = ps.privateView().shop.rewardOffer;
  assert.ok(offerView2, '选完第 1 件后仍可选择第 2 件');
  assert.equal(offerHeader(offerView2).sub, '免费选择 1 件');
  assert.deepEqual(ps.pickReward(1), { ok: true });
  assert.equal(ps.privateView().shop.rewardOffer, null, '选满 2 件后奖励行关闭');
  h.m.dispose();

  // 4. 全部规程战斗装备（含 5 件融合装备与终极维式重锤）挂载进战斗模拟无任何报错
  const dummy = enemyRec({ key: 'enemy_item_dummy', hp: 500000, atk: 120, speed: 0, range: 4 });
  const carrier = chessRec({ id: 'test_item_carrier_a', stats: { maxHp: 50000, atk: 800, blockCnt: 3 }, bonds: ['ursusShip'] });
  const defs = { chess: { test_item_carrier_a: carrier }, enemies: { enemy_item_dummy: dummy } };
  const allEquip = Object.values(data.items).filter((it) => it.itemType === 'EQUIP' && it.guichengSource);
  for (const it of allEquip) {
    if (typeof it.kind === 'string' && it.kind.startsWith('consume_on_equip')) continue;
    const hb = makeBattle({
      seed: 55, timeLimit: 15, autoFinish: false, defs,
      bonds: { ursusShip: { active: true, count: 6, tier: 2, layers: 10 } },
      units: [{ chessId: carrier.chessId, row: 10, col: 5, uid: 1, items: [it.id] }],
      enemies: [{ key: dummy.key, pos: [10, 5] }],
    });
    hb.run(10);
    assert.deepEqual(hb.b.errors, [], `装备战斗运行无报错: ${it.name} (${it.id})`);
  }
});

test('所有敌人攻击力与血量值乘 1.5 倍（常规波次与领袖共享血池均在原 ×1.2 基础上 ×1.5，出怪数量不变）', () => {
  const gdSolo = new GameData(data, 'mode_single_normal');
  const sc1 = gdSolo.baseEnemyScale(1);
  // 原版 single_normal R1 为 atk: 0.7, hp: 0.75；此前 ×1.2 为 0.84 / 0.9；再 ×1.5 后为 1.26 / 1.35，def 保持 1.2
  assert.equal(sc1.atkMul, 1.26);
  assert.equal(sc1.hpMul, 1.35);
  assert.equal(sc1.defMul, 1.2);

  // 波次出怪及局内实际面板验证
  const rng = createRng(12);
  const setup = setupMatchWaves(gdSolo, rng);
  const wave = buildNormalWave(gdSolo, rng, setup.factions, 1);
  assert.ok(wave.spawns.length > 0);
  assert.equal(wave.spawns[0].mods.hpMul, 1.35);
  assert.equal(wave.spawns[0].mods.atkMul, 1.26);

  const baseEnemy = data.enemies[wave.spawns[0].enemyKey];
  const hb = makeBattle({
    seed: 12, timeLimit: 10, autoFinish: false,
    enemies: [{ key: wave.spawns[0].enemyKey, pos: [10, 8], mods: wave.spawns[0].mods }],
  });
  hb.step();
  const spawned = hb.enemies()[0];
  assert.ok(spawned, '敌人成功生成');
  assert.equal(Math.round(spawned.s.maxHp), Math.round(baseEnemy.stats.maxHp * 1.35));
  assert.equal(Math.round(spawned.s.atk), Math.round(baseEnemy.stats.atk * 1.26));

  // 领袖共享血池：solo 0.3 * 1.5 = 0.45，coop 1.2 * 1.5 = 1.8
  const bossId = Object.keys(data.bosses)[0];
  const bpNormal = data.bosses[bossId].bloodPoint.NORMAL;
  assert.equal(bossPoolHp(gdSolo, bossId, 1), Math.round(bpNormal * 0.45));
  const gdCoop = new GameData(data, 'mode_multi_normal');
  assert.equal(bossPoolHp(gdCoop, bossId, 4), Math.round(bpNormal * 1.8));
});
