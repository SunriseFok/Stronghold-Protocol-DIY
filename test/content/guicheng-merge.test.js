import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getData } from '../../server/data.js';
import { GUICHENG_KITS } from '../../server/sim/content/kits/guicheng.js';
import { makeBattle, enemyRec, chessRec } from '../helpers/battleHarness.js';
import { makeMatch, give } from '../match/harness.js';
const data = getData();
const imported = Object.values(data.chess).filter(c => c.guichengSource);
const byName = (name, golden = false) => imported.find(c => c.name === name && c.isGolden === golden);
const dummy = enemyRec({ key: 'enemy_gc_dummy', hp: 1e8, atk: 50, speed: 0, range: 6 });
const guard = chessRec({ id: 'test_gc_guard_a', stats: { maxHp: 100000 }, skill: null });
const defs = { chess: { test_gc_guard_a: guard }, enemies: { enemy_gc_dummy: dummy } };
const active = (count, layers = 0) => ({ active: true, count, tier: 2, layers });
function battle(name, bonds = {}, extra = {}) {
 return makeBattle({ seed: 112, timeLimit: 90, autoFinish: false, defs, bonds,
 units: [{ chessId: byName(name).chessId, row: 10, col: 5, uid: 1 }, { chessId: guard.chessId, row: 10, col: 6, uid: 2 }],
 enemies: [{ key: dummy.key, pos: [10, 7] }], ...extra });
}
function prep() {
 const h = makeMatch({ mode: 'solo', difficulty: 'FUNNY', seed: 71, fake: true }).start(); h.toPrep(1);
 const ps = h.ps('p_0'); ps.bandId = null; ps.board.clear(); ps.hand.fill(null); ps.temp.fill(null); ps.offers.length = 0;
 ps.funds = 100; ps.layers = {}; for (const id of Object.keys(data.bonds)) ps.bondCountBonus[id] = 20; ps.recompute();
 return { h, m: h.m, ps };
}
test('38 名干员及普通/精锐唯一记录和引用完整', () => {
 assert.equal(imported.length, 76); assert.equal(new Set(imported.map(c => c.charId)).size, 38); assert.equal(Object.keys(GUICHENG_KITS).length, 38);
 for (const c of imported) {
  assert.equal(Object.values(data.chess).filter(x => x.charId === c.charId && x.isGolden === c.isGolden).length, 1, c.name);
  assert.ok(data.chess[c.baseId]); assert.ok(data.chess[c.goldenId]);
  for (const b of c.bonds) assert.ok(data.bonds[b], b);
  for (const gid of c.garrisonIds) assert.ok(data.garrisons[gid], gid);
  assert.ok(data.assets.chars[c.charId], c.charId);
 }
 assert.equal(byName('纯烬艾雅法拉').tier, 5);
 assert.deepEqual(byName('纯烬艾雅法拉').bonds, ['docShip', 'lethaniaShip', 'visiShip']);
 assert.deepEqual(byName('维伊').bonds, ['ursusShip', 'arcaneShip']);
 assert.deepEqual(byName('维伊', true).bonds, ['ursusShip', 'arcaneShip']);
 assert.deepEqual(byName('真理').bonds, ['ursusShip']);
 assert.deepEqual(byName('真理', true).bonds, ['ursusShip']);
 for (const removedName of ['地灵', '褐果', '野鬃']) {
  assert.equal(Object.values(data.chess).some(x => x.name === removedName), false, `${removedName} should be deleted`);
 }
});
for (const c of imported) for (const skill of c.skills ?? [c.skill]) test(`${c.name}${c.isGolden ? '精锐' : '普通'}：${skill.name}`, () => {
 const h = makeBattle({ seed: 112, timeLimit: 90, autoFinish: false, defs,
 units: [{ chessId: c.chessId, row: 10, col: 5, skillIndex: skill.index, uid: 1 }, { chessId: guard.chessId, row: 10, col: 6, uid: 2 }],
 enemies: [{ key: dummy.key, pos: [10, 7] }, { key: dummy.key, pos: [11, 7] }] });
 const u = h.unit(c.chessId); assert.ok(u && GUICHENG_KITS[u.def.charId]); assert.equal(u.def.skill.id, skill.skillId);
 h.unit(guard.chessId).hp = 1000; u.skill.sp = u.skill.spCost; h.run(60); assert.deepEqual(h.b.errors, []); h.invariants();
});
test('乌萨斯击倒临时层数与结果账目', () => {
 const h = battle('烈夏', { ursusShip: active(6) }); h.step();
 const before = h.b.tempLayers('p1', 'ursusShip');
 h.b.dealDamage({ source: h.unit(byName('烈夏').chessId), target: h.enemies()[0], amount: 1e10, type: 'true' });
 assert.ok(h.b.tempLayers('p1', 'ursusShip') > before);
 h.b.forceEnd('test'); assert.ok(h.b.result().perPlayer.p1.tempLayerGains.ursusShip > before);
});
test('伊比利亚持续伤害与三人阶段不减速', () => {
 const h = battle('蓝毒', { iberiaShip: { ...active(3), tier: 1 } }); h.run(8); const e = h.enemies()[0];
 assert.ok(e.mem.iberia?.stacks > 0); assert.equal(e.findBuff('bond:iberia:slow'), null); assert.deepEqual(h.b.errors, []);
});
test('莱塔尼亚击倒后召唤并移动', () => {
 const h = battle('车尔尼', { lethaniaShip: active(6, 200) }); h.step();
 h.b.dealDamage({ source: h.unit(byName('车尔尼').chessId), target: h.enemies()[0], amount: 1e10, type: 'true' }); h.run(2);
 assert.ok(h.allies().some(u => u.kind === 'token' && u.mem.lethaniaPursuit)); h.invariants(); assert.deepEqual(h.b.errors, []);
});
test('聚合生命回复对禁疗干员有效', () => {
 const h = battle('波登可', { docShip: active(3, 20) }, { enemies: [] });
 const target = h.unit(guard.chessId); target.profile.noHeal = true; target.hp = 1000; h.run(3);
 assert.ok(target.hp > 1000); assert.ok(target.findBuff('bond:doc:res')); assert.deepEqual(h.b.errors, []);
});
test('折桠和乌啾在休整期转换临时层数且不重复结算', () => {
 const { m, ps } = prep(); give(m, ps, byName('折桠').chessId, 'board', [10, 4]); give(m, ps, byName('乌啾').chessId, 'board', [10, 5]); ps.recompute();
 m.dispatch(ps, 'onBattleResult', { result: { tempLayerGains: { ursusShip: 10 }, unitsEnd: [] } }); m.enterPrep();
 assert.equal(ps.layers.ursusShip, 4); assert.equal(ps.tempLayers, undefined); m.enterPrep(); assert.equal(ps.layers.ursusShip, 4);
});
test('海沫温蒂棘刺售价特质作用于实际售价和叠层', () => {
 const { m, ps } = prep(); const highmo = give(m, ps, byName('海沫').chessId, 'board', [10, 4]); give(m, ps, byName('棘刺').chessId, 'board', [10, 5]);
 const weedy = ps.acquireChess(byName('温蒂').chessId, { source: 'test' }); ps.recompute(); assert.equal(ps.sellPriceOf(weedy), 3);
 m.dispatch(ps, 'onPrepEnd', { round: m.round }); assert.equal(ps.sellPriceOf(highmo), 2); assert.ok(ps.layers.iberiaShip >= 3);
 const funds = ps.funds; assert.deepEqual(ps.sell(weedy.uid), { ok: true }); assert.equal(ps.funds - funds, 3);
});
test('按装备身份映射获得时奖励，且莱塔尼亚小鼓与乌萨斯呼吸器合成/精锐发放正确进阶（不会串成灼燃维式重锤或骑士储蓄罐）', () => {
 const { ps } = prep(); for (const n of ['卡涅利安', '车尔尼', '奥尔佳']) ps.acquireChess(byName(n).chessId, { source: 'test' });
 const names = [...ps.hand, ...ps.temp].filter(p => p?.kind === 'item').map(p => data.items[p.id].name);
 for (const n of ['迅捷作战粮', '莱塔尼亚小鼓', '乌萨斯呼吸器']) assert.ok(names.includes(n), n);

 // 精锐车尔尼一次发放 2 个莱塔尼亚小鼓 -> 自动合成为进阶莱塔尼亚小鼓 (chess_item_gc3_4_09_e_b)，绝不会变成灼燃维式重锤
 const { m: m2, ps: ps2 } = prep();
 ps2.acquireChess(byName('车尔尼', true).chessId, { source: 'test' });
 const drumPieces = [...ps2.hand, ...ps2.temp].filter(p => p?.kind === 'item');
 assert.equal(drumPieces.length, 1);
 assert.equal(drumPieces[0].id, 'chess_item_gc3_4_09_e_b');
 assert.equal(data.items[drumPieces[0].id].name, '莱塔尼亚小鼓');
 assert.equal(data.items[drumPieces[0].id].isGolden, true);

 // 战斗内进阶莱塔尼亚小鼓：攻击范围内每次有单位被击倒回复 4 技力
 const czerny = byName('车尔尼', false);
 const hb = makeBattle({
  seed: 134, timeLimit: 30, autoFinish: false, defs,
  units: [{ chessId: czerny.chessId, row: 10, col: 5, uid: 1, items: ['chess_item_gc3_4_09_e_b'] }],
  enemies: [{ key: dummy.key, pos: [10, 5] }],
 });
 const cu = hb.unit(czerny.chessId);
 hb.step();
 cu.skill.sp = 0;
 const spBefore = cu.skill.sp;
 hb.b.dealDamage({ source: cu, target: hb.enemies()[0], amount: 1e10, type: 'true' });
 assert.equal(cu.skill.sp - spBefore, 4, '进阶莱塔尼亚小鼓击倒回复 4 技力');
 m2.dispose();

 // 精锐奥尔佳一次发放 2 个乌萨斯呼吸器 -> 自动合成为进阶乌萨斯呼吸器 (chess_item_gc3_3_12_e_b)，绝不会变成骑士储蓄罐
 const { m: m3, ps: ps3 } = prep();
 ps3.acquireChess(byName('奥尔佳', true).chessId, { source: 'test' });
 const maskPieces = [...ps3.hand, ...ps3.temp].filter(p => p?.kind === 'item');
 assert.equal(maskPieces.length, 1);
 assert.equal(maskPieces[0].id, 'chess_item_gc3_3_12_e_b');
 assert.equal(data.items[maskPieces[0].id].name, '乌萨斯呼吸器');
 assert.equal(data.items[maskPieces[0].id].isGolden, true);
 m3.dispose();
});
test('全部导入特质经过准备阶段派发且无错误', () => {
 for (const c of imported) {
  const { h, m, ps } = prep(); const piece = give(m, ps, c.chessId, 'board', [10, 5]); ps.recompute(); m.dispatch(ps, 'onGain', { piece, kind: 'chess' });
  for (const hook of ['onRoundStart', 'onPrepEnd', 'onRefresh', 'onBattleResult', 'onPrepStart']) m.dispatch(ps, hook, { round: m.round, slots: [], result: { tempLayerGains: { ursusShip: 10 }, unitsEnd: [{ defId: c.chessId, alive: true }] } });
  m.dispatch(ps, 'onSold', { piece, gain: 1 }); assert.deepEqual(h.logs.error, [], c.name);
 }
});

for (const name of ['浊心斯卡蒂', '温蒂', '夜莺']) for (const golden of [false, true]) test(`${name}${golden ? '精锐' : '普通'}：召唤物从手牌到战场`, () => {
 const { m, ps } = prep(); const c = byName(name, golden); const ownerPiece = give(m, ps, c.chessId, 'board', [10, 5]);
 const token = ps.hand.find(p => p?.kind === 'token' && p.ownerUid === ownerPiece.uid);
 assert.ok(token, '部署干员后获得召唤物手牌'); ps.hand[ps.hand.indexOf(token)] = null;
 token.count = 1; ps.board.set('10,6', token); ps.recompute();
 const input = ps.battleInput(); input.bonds = {};
 if (name === '浊心斯卡蒂') input.units.find(u => u.chessId === c.chessId).skillIndex = 1;
 assert.ok(input.units.some(u => u.tokenId === token.id && u.ownerUid === ownerPiece.uid));
 const h = makeBattle({ defs, players: [input], autoFinish: false, timeLimit: 120 }); h.run(1);
 const owner = h.unit(c.chessId), summon = h.allies().find(u => u.kind === 'token' && u.defId === token.id);
 assert.ok(summon?.alive && summon.ownerUnit === owner, '召唤物正确关联所属干员');
 if (name === '夜莺') assert.ok(summon.findBuff('cgbird:phantomDrain'));
 else assert.ok(summon.countdown?.until > h.b.time, '倒计时生命生效');
 h.run(75); assert.deepEqual(h.b.errors, []); h.invariants();
 if (name !== '夜莺') assert.ok(h.hooksOf('deploy').filter(e => e.unit.defId === token.id).length >= 2, '退场后再次部署');
 m.dispose();
});
for (const golden of [false, true]) test(`黑键${golden ? '精锐' : '普通'}：二技能召唤旧日残影`, () => {
 const c = byName('黑键', golden);
 const h = makeBattle({ defs, autoFinish: false, timeLimit: 90, units: [{ chessId: c.chessId, uid: 1, row: 10, col: 5, skillIndex: 1 }] });
 const owner = h.unit(c.chessId); owner.skill.sp = owner.skill.spCost; h.run(40);
 assert.ok(h.b.allyUnits.some(u => u.defId === 'token_10024_ebnhlz_rcube' && u.ownerUnit === owner));
 assert.deepEqual(h.b.errors, []); h.invariants();
});

test('乌萨斯临时层数：客户端战斗运行器实时快照、b.result 上报、结算期视图、休整期转化及分裂击杀上限', async () => {
 const { PHASE } = await import('../../shared/constants.js');
 const { isBattleResult, validateC2S } = await import('../../shared/protocol.js');
 const { DataSource } = await import('../../server/sim/simdata.js');
 const specMod = await import('../../server/sim/spec.js');
 const { validateClientResult } = await import('../../server/match/fields.js');
 const { createBattleRunner } = await import('../../public/js/battle/runner.js');
 const { createStore, initialState } = await import('../../public/js/store.js');
 const { screenStrip, popupView } = await import('../../public/js/ui/watchBonds.js');
 const { BondStrip, BondPopup } = await import('../../public/js/ui/bondStrip.js');
 const { data: clientData } = await import('../../public/js/data.js');
 const prevFetch = globalThis.fetch;
 globalThis.fetch = async (url) => {
  const key = String(url).split('/').pop().replace(/\.json.*$/, '');
  return data[key] ? { ok: true, status: 200, json: async () => data[key] } : { ok: false, status: 404, json: async () => ({}) };
 };
 try {
  await Promise.all(['bonds', 'chess', 'items', 'assets', 'config'].map((k) => clientData.load(k)));
 } finally {
  globalThis.fetch = prevFetch;
 }

 // 1) clientCombat=true (via real createBattleRunner) === clientCombat=false on permanent layers converted in R2 PREP
 const runRound = async (clientCombat) => {
  const h = makeMatch({ mode: 'solo', difficulty: 'NORMAL', seed: 42, clientCombat, verifyMode: 'all' });
  h.start();
  h.toPrep(1);
  const ps = h.ps('p_0');
  ps.board.clear();
  give(h.m, ps, byName('烈夏').chessId, 'board', [10, 4]);
  give(h.m, ps, byName('折桠').chessId, 'board', [10, 5]);
  give(h.m, ps, byName('乌啾').chessId, 'board', [10, 6]);
  ps.recompute();

  let bStart = null;
  h.onSend.push((_pid, msg) => { if (msg.t === 'b.start') bStart = msg; });
  ps.setReady(true);
  h.run(() => h.m.phase === PHASE.COMBAT || h.m.phase === PHASE.SETTLE);

  if (clientCombat) {
   assert.ok(bStart, 'received b.start');
   let clockMs = 1000;
   const frames = [];
   let postedResult = null;
   const net = {
    on() { return () => {}; },
    send(t, fields) { assert.equal(validateC2S({ t, ...fields }), null); return true; },
    request(t, fields) {
     const frame = { t, ...fields, rid: 1 };
     assert.equal(validateC2S(frame), null, 'valid b.result frame');
     if (t === 'b.result') postedResult = fields;
     return Promise.resolve({ t: 'ok' });
    },
   };
   const store = createStore(initialState);
   const runner = createBattleRunner({
    net, store, doc: { hidden: false, addEventListener() {} },
    now: () => clockMs,
    raf: (fn) => { frames.push(fn); return frames.length; },
    caf: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    loadSim: async () => ({ spec: specMod, ds: new DataSource(data, null) }),
    logger: { error() {}, warn() {}, info() {}, debug() {} },
   });
   await runner.onStart(bStart);
   // Step frames until battle finishes and verify runner.state().bondTempLayers tracks Ursus temporary layers live
   let maxLiveTemp = 0;
   for (let i = 0; i < 4000 && !postedResult; i++) {
    clockMs += 50;
    for (const fn of frames.splice(0)) fn(clockMs);
    const st = runner.state();
    const curTemp = st?.bondTempLayers?.p_0?.ursusShip || 0;
    if (curTemp > maxLiveTemp) maxLiveTemp = curTemp;
   }
   assert.ok(maxLiveTemp >= 4, `runner publishes live bondTempLayers (${maxLiveTemp})`);
   assert.ok(postedResult?.result?.perPlayer?.p_0?.tempLayerGains?.ursusShip >= 4, 'compactResult carries tempLayerGains');

   // Verify UI strip & popup combine permanent + temporary layers during battle
   const st = runner.state();
   const pub = h.m.publicView();
   const priv = ps.privateView();
   const strip = screenStrip({
    pub, priv, myId: 'p_0', combat: true, home: 'n:p_0', battleFieldId: st.fieldId,
    bondLayers: st.bondLayers, bondTempLayers: st.bondTempLayers,
   });
   const ursusEntry = strip.bonds.find((b) => b.bondId === 'ursusShip');
   assert.equal(ursusEntry?.tempLayers, maxLiveTemp);
   const stripVnode = JSON.stringify(BondStrip({ bonds: strip.bonds, onOpen() {} }));
   assert.match(stripVnode, /has-temp-layers/);
   const pop = popupView({
    open: { id: 'ursusShip', ownerId: 'p_0' }, pub, priv, myId: 'p_0',
    live: st.bondLayers, temporary: st.bondTempLayers,
   });
   const popVnode = JSON.stringify(BondPopup({ bondId: 'ursusShip', entry: pop.entry, priv: pop.priv, onClose() {} }));
   assert.match(popVnode, /bpop__temporary/);

   runner.dispose();
   assert.deepEqual(h.m.handle('p_0', { t: 'b.result', battleId: postedResult.battleId, result: postedResult.result }), { ok: true });
   assert.equal(h.m.verifyStats.rejected, 0, 'result accepted without rejection');
   assert.equal(h.m.verifyStats.mismatches, 0, 'resultDigest matches server re-simulation');
  }

  // Advance to SETTLE first and check server views expose tempLayers
  h.run(() => h.m.phase === PHASE.SETTLE);
  assert.ok((ps.privateView().bonds.find((b) => b.bondId === 'ursusShip')?.tempLayers || 0) >= 4, 'SETTLE privateView exposes tempLayers');
  assert.ok((h.m.publicView().players.find((p) => p.playerId === 'p_0')?.bonds.find((b) => b.bondId === 'ursusShip')?.tempLayers || 0) >= 4, 'SETTLE publicView exposes tempLayers');

  // Advance to Round 2 PREP: 折桠 (+2) + 乌啾 (3 名乌萨斯 = +3) convert 5 temporary layers into permanent layers, tempLayers cleared
  h.run(() => h.m.round === 2 && h.m.phase === PHASE.PREP);
  const layers = ps.layers.ursusShip || 0;
  assert.equal(ps.tempLayers, undefined);
  assert.equal(ps.privateView().bonds.find((b) => b.bondId === 'ursusShip')?.tempLayers, undefined);
  h.m.dispose();
  return layers;
 };

 const serverLayers = await runRound(false);
 const clientLayers = await runRound(true);
 assert.ok(clientLayers >= 5, `converted permanent layers (${clientLayers})`);
 assert.equal(clientLayers, serverLayers, 'client-side combat converts exact same Ursus layers as server-run combat');

 // 2) Split / summoned enemies where killed > scheduled total pass protocol & semantic validation with high tempLayerGains
 const spec = specMod.buildBattleSpec({
  battleId: 'split.1', fieldId: 'n:p_0', kind: 'normal', round: 4, stageId: Object.keys(data.stages)[0], timeLimit: 60,
  players: [{ playerId: 'p_0', units: [{ uid: 1, kind: 'chess', chessId: byName('塔露拉', true).chessId, row: 10, col: 5 }], bonds: { ursusShip: active(6, 0) } }],
  spawns: [{ enemyKey: 'enemy_1007_slime', count: 5, time: 0 }],
  flags: { layerGainsEnabled: true },
 });
 const splitCompact = specMod.compactResult({
  reason: 'cleared', time: 20, killed: 18, total: 5, errors: 0,
  perPlayer: {
   p_0: { killed: 18, total: 5, leaked: [], perfect: true, layerGains: {}, tempLayerGains: { ursusShip: 18 * 8 + 8 }, coins: 0, damageDealt: 5000, bossDamage: 0, healingDone: 0, deaths: 0, unitsEnd: [], unitStats: [] },
  },
 });
 assert.equal(splitCompact.perPlayer.p_0.killed, 18, 'compactResult preserves killed > total for split waves');
 assert.equal(splitCompact.perPlayer.p_0.tempLayerGains.ursusShip, 152);
 assert.equal(isBattleResult(splitCompact), true);
 const validated = validateClientResult(spec, splitCompact, { gd: { bond: (id) => data.bonds[id], enemy: (id) => data.enemies[id], chess: (id) => data.chess[id], garrison: (id) => data.garrisons[id], raw: data } });
 assert.equal(validated.ok, true, validated.reason);
 assert.equal(validated.result.perPlayer.p_0.tempLayerGains.ursusShip, 152);
});
