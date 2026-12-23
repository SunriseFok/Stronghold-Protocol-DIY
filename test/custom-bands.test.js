// test/custom-bands.test.js — Acceptance tests for opening bands 「拂晓」(band_fuxiao) and 「永夜」(band_yongye).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadData } from '../server/data.js';
import { DEFAULT_CUSTOM_DIR } from '../server/custom.js';
import { startServer } from '../server/index.js';
import { createRegistry } from '../server/match/effectsMeta.js';
import { setGameData } from '../server/sim/content/support/index.js';
import { allowedBands } from '../public/js/screens/bandDraft.js';
import { placementContext } from '../public/js/ui/gameLogic.js';
import { underframeActions } from '../public/js/ui/facing.js';
import { bandIconUrl, effectIconUrl } from '../public/js/ui/assetUrls.js';
import { makeMatch, give, giveItem, legalTileFor } from './match/harness.js';

const QUIET = { warn() {}, error() {}, info() {}, debug() {} };
const CUSTOM_DATA = loadData(undefined, { log: QUIET, customDir: DEFAULT_CUSTOM_DIR });

function buildCustomMatch({ bandId, mode = 'solo', difficulty = 'FUNNY', seed = 2026 } = {}) {
  setGameData(CUSTOM_DATA);
  const registry = createRegistry({ log: QUIET });
  const h = makeMatch({
    data: CUSTOM_DATA,
    registry,
    mode,
    difficulty,
    humans: 1,
    bots: 0,
    seed,
    fake: true,
  });
  h.start();
  const m = h.m;
  const ps = h.ps('p_0');
  // Step through INFO_CHECK -> BAND_DRAFT and pick the requested opening band via official g.band intent
  assert.deepEqual(m.handle('p_0', { t: 'g.infoReady' }), { ok: true });
  h.drive(() => m.phase === 'BAND_DRAFT');
  assert.equal(m.phase, 'BAND_DRAFT');
  assert.deepEqual(m.handle('p_0', { t: 'g.band', bandId }), { ok: true });
  h.drive(() => m.phase === 'PREP' && m.round === 1);
  assert.equal(m.phase, 'PREP');
  assert.equal(ps.bandId, bandId);

  // Clear any custom/config.json testBench grants so bench starts clean for deterministic assertions
  for (const p of [...ps.board.values(), ...ps.hand.filter(Boolean), ...ps.temp.filter(Boolean)]) {
    if (p.kind === 'chess') ps.returnCopies(p);
  }
  ps.board.clear();
  ps.hand.fill(null);
  ps.temp.fill(null);
  ps.offers.length = 0;
  ps.layers = {};
  ps.pendingLayerGains = null;
  ps.recompute();

  return { h, m, ps };
}

/** Find a visible normal chess without SERVER_* side effects matching predicate. */
function plainChess(pred = () => true) {
  return Object.values(CUSTOM_DATA.chess)
    .filter((c) => c && c.visible && !c.isGolden && !c.isDiy && !c.isHidden && c.goldenId
      && (c.garrisonIds || []).every((gid) => CUSTOM_DATA.garrisons[gid]?.eventType === 'IN_BATTLE')
      && pred(c))
    .sort((a, b) => a.chessId.localeCompare(b.chessId));
}

const ownedChess = (ps) => [...ps.board.values(), ...ps.hand, ...ps.temp].filter((p) => p && p.kind === 'chess');

test('分队配置、头像资源与初始目标生命值：拂晓 22 点、永夜 28 点，选择界面与开局结算共用同一配置', async () => {
  const fuxiao = CUSTOM_DATA.bands.band_fuxiao;
  const yongye = CUSTOM_DATA.bands.band_yongye;
  assert.ok(fuxiao && yongye, 'both custom bands are loaded');
  assert.equal(fuxiao.name, '拂晓');
  assert.equal(yongye.name, '永夜');
  assert.equal(fuxiao.totalHp, 22, '拂晓 totalHp = 22');
  assert.equal(yongye.totalHp, 28, '永夜 totalHp = 28');

  // BandDraftScreen allowedBands uses the exact same record in SINGLE and MULTI
  for (const modeType of ['SINGLE', 'MULTI']) {
    const list = allowedBands(Object.values(CUSTOM_DATA.bands), modeType);
    const fx = list.find((b) => b.bandId === 'band_fuxiao');
    const yy = list.find((b) => b.bandId === 'band_yongye');
    assert.ok(fx && yy, `selectable in ${modeType}`);
    assert.equal(fx.totalHp, 22);
    assert.equal(yy.totalHp, 28);
  }

  // Asset URLs resolve for both BandIcon and EffectsList
  assert.equal(bandIconUrl(CUSTOM_DATA.assets, 'band_fuxiao'), '/custom-assets/bands/band_fuxiao.png');
  assert.equal(bandIconUrl(CUSTOM_DATA.assets, 'band_yongye'), '/custom-assets/bands/band_yongye.png');
  assert.equal(effectIconUrl(CUSTOM_DATA.assets, { iconKind: 'band', iconId: fuxiao.iconId }), '/custom-assets/bands/band_fuxiao.png');
  assert.equal(effectIconUrl(CUSTOM_DATA.assets, { iconKind: 'band', iconId: yongye.iconId }), '/custom-assets/bands/band_yongye.png');

  // Match starting LP uses the exact same totalHp configuration
  const m1 = buildCustomMatch({ bandId: 'band_fuxiao', seed: 101 });
  assert.equal(m1.ps.lp, fuxiao.totalHp);
  assert.equal(m1.ps.lp, 22);
  m1.m.dispose();

  const m2 = buildCustomMatch({ bandId: 'band_yongye', seed: 102 });
  assert.equal(m2.ps.lp, yongye.totalHp);
  assert.equal(m2.ps.lp, 28);
  m2.m.dispose();

  // HTTP /data/bands.json & /data/assets.json serve merged records + 180x180 RGBA CRT stylized avatar PNGs
  const srv = await startServer({ port: 0, host: '127.0.0.1', quiet: true, customDir: DEFAULT_CUSTOM_DIR });
  try {
    const bandsRes = await fetch(`http://127.0.0.1:${srv.port}/data/bands.json`);
    assert.equal(bandsRes.status, 200);
    const servedBands = await bandsRes.json();
    assert.equal(servedBands.band_fuxiao?.totalHp, 22);
    assert.equal(servedBands.band_yongye?.totalHp, 28);

    for (const url of ['/custom-assets/bands/band_fuxiao.png', '/custom-assets/bands/band_yongye.png']) {
      // eslint-disable-next-line no-await-in-loop
      const imgRes = await fetch(`http://127.0.0.1:${srv.port}${url}`);
      assert.equal(imgRes.status, 200, `${url} is served`);
      assert.equal(imgRes.headers.get('content-type'), 'image/png');
      // eslint-disable-next-line no-await-in-loop
      const buf = Buffer.from(await imgRes.arrayBuffer());
      assert.equal(buf.readUInt32BE(16), 180, `${url}: width = 180 (matches official band_*.png)`);
      assert.equal(buf.readUInt32BE(20), 180, `${url}: height = 180 (matches official band_*.png)`);
      assert.equal(buf[25], 6, `${url}: colorType = 6 (RGBA with vignette alpha)`);
    }
  } finally {
    await srv.close();
  }
});

test('验收 1：拂晓每回合前两次出售（普通 + 精锐）均按同名普通棋子商店标价 3 返款，第三次按常规售价结算，失败不扣次数，下回合恢复两次，且出售预览准确', () => {
  const { h, m, ps } = buildCustomMatch({ bandId: 'band_fuxiao', seed: 201 });
  // Pick a Tier 3 chess whose normal shop price is 3 and regular sellPrice is 1, and ensure it is NOT in shop.slots
  const target = plainChess((c) => c.tier === 3 && c.price === 3 && c.sellPrice === 1)[0];
  assert.ok(target, 'found Tier 3 normal chess with price=3, sellPrice=1');
  ps.shop.slots = ps.shop.slots.map((s) => (s && s.id === target.chessId ? null : s));
  assert.ok(!ps.shop.slots.some((s) => s && s.id === target.chessId), 'chess is not currently displayed in shop');

  const normalPiece = give(m, ps, target.chessId, 'hand');
  const elitePiece = give(m, ps, target.goldenId, 'hand');
  const thirdPiece = give(m, ps, target.chessId, 'hand');
  ps.funds = 10;
  ps.recompute();

  const makePlaceCtx = () => placementContext({
    priv: ps.privateView(),
    stage: m.stage,
    editable: true,
    getChess: (id) => m.gd.chess(id),
    getToken: (id) => m.gd.token(id),
    getItem: (id) => m.gd.item(id),
    getEffect: (id) => m.gd.effect(id),
  });

  // Preview before 1st sale: both normal and elite preview +3 and 2/2 charges remaining
  let ctx = makePlaceCtx();
  assert.deepEqual(underframeActions(ctx, normalPiece.uid), {
    retreat: false, sell: 3, destroy: false, sellLeft: 2, sellMax: 2,
  });
  assert.deepEqual(underframeActions(ctx, elitePiece.uid), {
    retreat: false, sell: 3, destroy: false, sellLeft: 2, sellMax: 2,
  });
  assert.equal(ps.privateView().effects[0].counter, 2);

  // Failed sale attempt (equipped operator when hand+temp have no room for returned items) MUST NOT deduct a charge
  const blockedCarrier = give(m, ps, target.chessId, 'board', legalTileFor(m, ps, target.chessId));
  const plainItems = Object.values(CUSTOM_DATA.items)
    .filter((i) => i.itemType === 'EQUIP' && !i.isGolden && i.kind === 'passive')
    .map((i) => i.itemId ?? i.id);
  blockedCarrier.items.push(ps.newPiece('item', plainItems[0]), ps.newPiece('item', plainItems[1]));
  const fillers = [];
  for (let i = 0; i < ps.hand.length; i++) {
    if (!ps.hand[i]) { const f = ps.newPiece('item', plainItems[(i + 2) % plainItems.length]); ps.hand[i] = f; fillers.push(['hand', i]); }
  }
  for (let i = 0; i < ps.temp.length; i++) {
    if (!ps.temp[i]) { const f = ps.newPiece('item', plainItems[(i + 5) % plainItems.length]); ps.temp[i] = f; fillers.push(['temp', i]); }
  }
  const failedSell = m.handle('p_0', { t: 'g.sell', uid: blockedCarrier.uid });
  assert.equal(failedSell.error, 'HAND_FULL');
  for (const [area, idx] of fillers) ps[area][idx] = null;
  ps.board.delete(ps.find(blockedCarrier.uid).key);
  ps.returnCopies(blockedCarrier);
  ps.recompute();
  assert.deepEqual(ps.fuxiaoQuota(), { left: 2, max: 2 }, 'failed sell did not consume a charge');

  // 1st sale: sell normal chess -> +3 funds, 1 charge left
  assert.deepEqual(m.handle('p_0', { t: 'g.sell', uid: normalPiece.uid }), { ok: true });
  assert.equal(ps.funds, 13, '1st sale (normal) refunded 3');
  ctx = makePlaceCtx();
  assert.deepEqual(underframeActions(ctx, elitePiece.uid), {
    retreat: false, sell: 3, destroy: false, sellLeft: 1, sellMax: 2,
  });

  // 2nd sale: sell elite chess -> +3 funds (same as normal!), 0 charges left
  assert.deepEqual(m.handle('p_0', { t: 'g.sell', uid: elitePiece.uid }), { ok: true });
  assert.equal(ps.funds, 16, '2nd sale (elite) also refunded 3');
  ctx = makePlaceCtx();
  assert.deepEqual(underframeActions(ctx, thirdPiece.uid), {
    retreat: false, sell: 1, destroy: false, sellLeft: 0, sellMax: 2,
  }, 'preview after 2 sales falls back to regular sellPrice (1) and shows 0 charges left');

  // 3rd sale: settles at regular sellPrice (+1)
  assert.deepEqual(m.handle('p_0', { t: 'g.sell', uid: thirdPiece.uid }), { ok: true });
  assert.equal(ps.funds, 17, '3rd sale settled at standard sellPrice (+1)');

  // Next round entering prep: charges restore to 2/2
  const nextRoundPiece = give(m, ps, target.chessId, 'hand');
  h.toPrep(2);
  assert.deepEqual(ps.fuxiaoQuota(), { left: 2, max: 2 }, 'restored to 2 charges on Round 2 prep');
  ctx = makePlaceCtx();
  assert.deepEqual(underframeActions(ctx, nextRoundPiece.uid), {
    retreat: false, sell: 3, destroy: false, sellLeft: 2, sellMax: 2,
  });

  h.invariants();
  m.dispose();
});

test('验收 2：拂晓返款与历史实付金额、免费获取、合成张数无关，且实时遵循当前商店对同名普通棋子的定价规则', () => {
  const { h, m, ps } = buildCustomMatch({ bandId: 'band_fuxiao', seed: 202 });
  const target = plainChess((c) => c.tier === 4 && c.price === 3)[0];
  assert.ok(target);

  // Case A: Bought at a temporary discount (paid 1) or obtained for free -> later sold when normal shop price is 3 -> refunds 3
  ps.shop.slots[0] = { kind: 'chess', id: target.chessId, basePrice: 1, frozen: false, sold: false };
  ps.funds = 5;
  assert.deepEqual(m.handle('p_0', { t: 'g.buy', slot: 0 }), { ok: true });
  assert.equal(ps.funds, 4, 'paid discounted price 1');

  // Case B: 2 more free copies merge with the discounted copy into an Elite (3 copies merged, total paid = 1)
  ps.acquireChess(target.chessId, { source: 'reward' });
  const mergedElite = ps.acquireChess(target.chessId, { source: 'reward' });
  assert.ok(mergedElite && m.gd.isGolden(mergedElite.id), 'merged 3 copies into elite');
  ps.offers.length = 0; // ignore merge promotion offer

  // Sell the merged elite -> refunds 3 (current normal shop price of target.chessId), independent of paid=1 or 3 copies
  assert.deepEqual(m.handle('p_0', { t: 'g.sell', uid: mergedElite.uid }), { ok: true });
  assert.equal(ps.funds, 7, 'merged elite refunded 3 (current normal shop price)');

  // Case C: Current shop pricing rules (e.g. SERVER_PRICE 购买价格为1 like 至简 Tier 3 base price 3 -> shop price 1,
  // or 远见 latched permanent −1 shop discount: 3 -> 2) directly govern 拂晓's refund even when not in shop!
  const zhijian = Object.values(CUSTOM_DATA.chess).find((c) => !c.isGolden && c.tier === 3 && (c.garrisonIds || []).some((g) => CUSTOM_DATA.garrisons[g]?.effectKey === 'SERVER_CHESS_PRICE'));
  if (zhijian) {
    assert.equal(ps.normalShopPriceOf(zhijian.chessId), 1, '至简 normal shop price rule is 1');
    const zjElite = give(m, ps, zhijian.goldenId, 'hand');
    const fBefore = ps.funds;
    assert.deepEqual(m.handle('p_0', { t: 'g.sell', uid: zjElite.uid }), { ok: true });
    assert.equal(ps.funds - fBefore, 1, 'selling elite 至简 refunds its current normal shop price (1)');
  }

  // Advance to Round 2 (2 fresh charges) and verify 远见 permanent shop discount (-1 to all chess at tier 2 latch)
  h.toPrep(2);
  ps.counters['bondaddon:visi:disc'] = 2; // 远见 tier-2 permanent discount (-1 to all shop chess)
  assert.equal(ps.normalShopPriceOf(target.chessId), 2, '远见 discount lowers normal shop price 3 -> 2');
  const freeNormal = ps.acquireChess(target.chessId, { source: 'grant' });
  ps.funds = 0;
  assert.deepEqual(m.handle('p_0', { t: 'g.sell', uid: freeNormal.uid }), { ok: true });
  assert.equal(ps.funds, 2, 'free-obtained piece refunds current discounted normal shop price (2)');

  h.invariants();
  m.dispose();
});

test('验收 3：永夜永久层数 49→103 发两枚（第一盟约匹配且等阶≤商店等级）、临时层数不发、回落或读档重过不重发、获得时链式叠层、满席/无候选暂存补发且与刷新无关', () => {
  const { h, m, ps } = buildCustomMatch({ bandId: 'band_yongye', seed: 303 });
  ps.shop.level = 2;

  // Pick a bond that has primary-bond (bonds[0]) chess at Tier <= 2 AND higher-tier chess (Tier >= 3)
  const testBond = 'yanShip';
  const primaryAtLv2 = Object.values(CUSTOM_DATA.chess).filter((c) => c.visible && !c.isGolden && !c.isDiy && !c.isHidden && c.bonds?.[0] === testBond && c.tier <= 2);
  assert.ok(primaryAtLv2.length > 0, 'yanShip has primary-bond candidates at tier <= 2');

  // 1) Temporary layers crossing 50 / 100 MUST NOT trigger 永夜
  ps.layers[testBond] = 49;
  ps.pendingLayerGains = { [testBond]: 60 }; // bondsView() shows 109 temporary layers, permanent is still 49
  ps.recompute();
  assert.equal(ps.bondsView()[testBond].layers, 109);
  m.dispatch(ps, 'onPrepStart', { round: m.round });
  assert.equal(ownedChess(ps).length, 0, 'temporary layers crossing 50/100 granted 0 pieces');
  ps.pendingLayerGains = null;

  // 2) Permanent layers jumping 49 -> 103 crosses 50 and 100 -> grants 2 pieces, each with bonds[0] === testBond and tier <= shop.level (2)
  // (Note: a granted yanShip piece's own 获得时 garrison may add a few more layers on top of 103, e.g. 103 -> 107!)
  ps.addLayers(testBond, 54); // 49 -> 103 (+ any 获得时 bonus < 150)
  assert.ok(ps.layers[testBond] >= 103 && ps.layers[testBond] < 150, `permanent layers reached ${ps.layers[testBond]}`);
  const granted2 = ownedChess(ps);
  assert.equal(granted2.length, 2, '49 -> 103 granted 2 pieces');
  for (const p of granted2) {
    const rec = m.gd.chess(p.id);
    assert.equal(rec.bonds[0], testBond, `${p.id}: first bond is ${testBond}`);
    assert.ok(rec.tier <= ps.shop.level, `${p.id}: tier ${rec.tier} <= shop level ${ps.shop.level}`);
  }

  // 3) Regression (103+ -> 40 -> 55 -> 105) MUST NOT re-grant 50 or 100
  ps.layers[testBond] = 40;
  ps.recompute();
  ps.addLayers(testBond, 15); // 40 -> 55
  ps.addLayers(testBond, 50); // 55 -> 105
  assert.equal(ownedChess(ps).length, 2, 're-crossing 50 and 100 after layer drop did not duplicate rewards');

  // 4) Save/Reload (state snapshot restore at 105 layers) MUST NOT re-grant 50 or 100, while reaching 150 grants 1 more
  const savedState = JSON.parse(JSON.stringify({ layers: ps.layers, counters: ps.counters }));
  const reloaded = buildCustomMatch({ bandId: 'band_yongye', seed: 304 });
  reloaded.ps.shop.level = 2;
  reloaded.ps.layers = savedState.layers;
  reloaded.ps.counters = savedState.counters;
  reloaded.ps.recompute();
  reloaded.m.dispatch(reloaded.ps, 'onRoundStart', { round: 1 });
  reloaded.m.dispatch(reloaded.ps, 'onLayers', { bondId: testBond, from: 105, to: 105, reason: 'reload' });
  assert.equal(ownedChess(reloaded.ps).length, 0, 'reloading at 105 layers did not re-grant already triggered 50/100 milestones');
  reloaded.ps.addLayers(testBond, 150 - reloaded.ps.layers[testBond]); // -> 150 (new milestone!)
  assert.equal(ownedChess(reloaded.ps).length, 1, 'reaching 150 after reload granted 1 piece');
  reloaded.m.dispose();

  // 5) Independent per-bond counting & Chain trigger: a granted piece's 获得时 (onGain) adding permanent layers across next milestone continues granting
  let chainHookFired = false;
  m.dispatcher.registry.register('global:test_yongye_chain', {
    onGain(ctx, ev) {
      if (!chainHookFired && ev?.kind === 'chess' && ev.source === 'band') {
        chainHookFired = true;
        // Granted reward piece triggers +50 layers on indomShip (crossing 50 -> 100!)
        ctx.addLayers('indomShip', 50);
      }
    },
  });
  const beforeChainUids = new Set(ownedChess(ps).map((p) => p.uid));
  ps.addLayers('indomShip', 50); // reaches 50 -> grants 1st indomShip piece -> onGain adds +50 (reaches 100) -> chain-grants 2nd indomShip piece!
  m.dispatcher.registry.unregister('global:test_yongye_chain');
  assert.equal(chainHookFired, true);
  const indomRewards = ownedChess(ps).filter((p) => !beforeChainUids.has(p.uid));
  assert.equal(indomRewards.length, 2, 'registered 50 before grantChess and chain-granted 100 milestone cleanly');
  for (const p of indomRewards) assert.equal(m.gd.chess(p.id).bonds[0], 'indomShip');

  // 6) No legal candidate (tier > shop.level) -> retains pending reward; shop refresh does NOT trigger; shop levelUp delivers!
  const highBond = Object.keys(CUSTOM_DATA.bonds).find((bid) => {
    const prim = Object.values(CUSTOM_DATA.chess).filter((c) => c.visible && !c.isGolden && !c.isDiy && !c.isHidden && !m.bannedChess.includes(c.chessId) && c.bonds?.[0] === bid);
    return prim.length > 0 && prim.every((c) => c.tier >= 2);
  });
  if (highBond) {
    const minNeededTier = Math.min(...Object.values(CUSTOM_DATA.chess)
      .filter((c) => c.visible && !c.isGolden && !c.isDiy && !c.isHidden && !m.bannedChess.includes(c.chessId) && c.bonds?.[0] === highBond)
      .map((c) => c.tier));
    ps.shop.level = 1;
    const beforeHighUids = new Set(ownedChess(ps).map((p) => p.uid));
    ps.addLayers(highBond, 50); // 0 -> 50 at shop level 1 (no primary-bond candidate <= tier 1!)
    assert.equal(ownedChess(ps).length, beforeHighUids.size, 'no candidate <= shop level 1 -> reward stashed');
    assert.equal(ps.counters[`band:yongye:owed:${highBond}`], 1, '1 pending reward retained');

    // Shop refresh MUST NOT trigger or alter pending reward
    ps.funds = 50;
    assert.deepEqual(m.handle('p_0', { t: 'g.refresh' }), { ok: true });
    assert.equal(ownedChess(ps).length, beforeHighUids.size, 'shop refresh does not trigger 永夜');
    assert.equal(ps.counters[`band:yongye:owed:${highBond}`], 1);

    // Leveling up shop to minNeededTier unlocks candidates and immediately delivers the stashed reward
    while (ps.shop.level < minNeededTier) {
      ps.funds = 50;
      assert.deepEqual(m.handle('p_0', { t: 'g.levelUp' }), { ok: true });
    }
    assert.equal(ps.counters[`band:yongye:owed:${highBond}`], 0, 'stashed reward delivered on levelUp');
    const deliveredList = ownedChess(ps).filter((p) => !beforeHighUids.has(p.uid));
    assert.equal(deliveredList.length, 1);
    const delivered = deliveredList[0];
    assert.equal(m.gd.chess(delivered.id).bonds[0], highBond);
    assert.ok(m.gd.chess(delivered.id).tier <= ps.shop.level);
  }

  // 7) Bench (hand + temp) full -> retains pending reward; shop refresh does NOT trigger; freeing a slot immediately delivers!
  for (const p of [...ps.hand.filter(Boolean), ...ps.temp.filter(Boolean)]) {
    const loc = ps.find(p.uid);
    if (loc) ps._detach(loc);
    if (p.kind === 'chess') ps.returnCopies(p);
  }
  const nonMergeItems = Object.values(CUSTOM_DATA.items)
    .filter((i) => i.itemType === 'EQUIP' && i.isGolden)
    .map((i) => i.itemId ?? i.id);
  const sacrifice = give(m, ps, plainChess((c) => c.tier === 1)[0].chessId, 'hand');
  for (let i = 0; i < ps.hand.length; i++) if (!ps.hand[i]) ps.hand[i] = ps.newPiece('item', nonMergeItems[i % nonMergeItems.length]);
  for (let i = 0; i < ps.temp.length; i++) if (!ps.temp[i]) ps.temp[i] = ps.newPiece('item', nonMergeItems[(i + 7) % nonMergeItems.length]);
  assert.ok(ps.hand.every(Boolean) && ps.temp.every(Boolean), 'hand and temp completely full');

  ps.shop.level = 6;
  ps.addLayers(testBond, 100); // 105 -> 205 (crosses 150 and 200 -> 2 owed rewards!)
  assert.equal(ps.counters[`band:yongye:owed:${testBond}`], 2, 'bench full retained 2 owed rewards');
  ps.funds = 20;
  assert.deepEqual(m.handle('p_0', { t: 'g.refresh' }), { ok: true });
  assert.equal(ps.counters[`band:yongye:owed:${testBond}`], 2, 'refresh while full does nothing');

  // Sell 1 chess to free 1 hand slot -> 1 of the 2 stashed rewards immediately fills that slot, 1 remains owed
  assert.deepEqual(m.handle('p_0', { t: 'g.sell', uid: sacrifice.uid }), { ok: true });
  assert.equal(ps.counters[`band:yongye:owed:${testBond}`], 1, '1st stashed reward delivered into freed slot');
  // Destroy 1 dummy item to free 1 more hand slot -> 2nd stashed reward immediately fills that slot!
  const itemInHand = ps.hand.find((p) => p && p.kind === 'item');
  assert.deepEqual(m.handle('p_0', { t: 'g.destroy', uid: itemInHand.uid }), { ok: true });
  assert.equal(ps.counters[`band:yongye:owed:${testBond}`], 0, '2nd stashed reward delivered when item slot freed');

  m.dispose();
});

test('验收 4：分别选择「拂晓」与「永夜」开局，只有选中的分队效果生效（互斥验证）', () => {
  const tier3 = plainChess((c) => c.tier === 3 && c.price === 3 && c.sellPrice === 1)[0];

  // Match A: Pick 拂晓 -> sell bonus active, 永夜 50-layer grant does NOT activate
  {
    const { m, ps } = buildCustomMatch({ bandId: 'band_fuxiao', seed: 401 });
    ps.shop.level = 6;
    ps.addLayers('yanShip', 100);
    assert.equal(ownedChess(ps).length, 0, '拂晓开局：叠满 100 层盟约不会触发永夜发棋');

    const p = give(m, ps, tier3.goldenId, 'hand');
    ps.funds = 0;
    assert.deepEqual(m.handle('p_0', { t: 'g.sell', uid: p.uid }), { ok: true });
    assert.equal(ps.funds, 3, '拂晓开局：出售精锐返还同名普通商店标价 3');
    m.dispose();
  }

  // Match B: Pick 永夜 -> 50-layer grant active, 拂晓 sell bonus does NOT activate
  {
    const { m, ps } = buildCustomMatch({ bandId: 'band_yongye', seed: 402 });
    ps.shop.level = 6;
    assert.equal(ps.privateView().sellBonus, undefined, '永夜开局：无拂晓出售次数预览');

    const p = give(m, ps, tier3.goldenId, 'hand');
    ps.funds = 0;
    assert.deepEqual(m.handle('p_0', { t: 'g.sell', uid: p.uid }), { ok: true });
    assert.equal(ps.funds, 1, '永夜开局：出售按常规售价 1 结算，不触发拂晓');

    ps.addLayers('yanShip', 50);
    const got = ownedChess(ps);
    assert.equal(got.length, 1, '永夜开局：永久层数达 50 层正常发 1 枚棋子');
    assert.equal(m.gd.chess(got[0].id).bonds[0], 'yanShip');
    m.dispose();
  }
});
