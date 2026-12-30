// test/custom-bands.test.js — Acceptance tests for opening bands 「拂晓」(band_fuxiao) and 「永夜」(band_yongye).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadData } from '../server/data.js';
import { DEFAULT_CUSTOM_DIR } from '../server/custom.js';
import { startServer } from '../server/index.js';
import { createRegistry } from '../server/match/effectsMeta.js';
import { setGameData } from '../server/sim/content/support/index.js';
import { allowedBands } from '../public/js/screens/bandDraft.js';
import { placementContext, bondMembers, memberHeadCount } from '../public/js/ui/gameLogic.js';
import { popupView } from '../public/js/ui/watchBonds.js';
import { underframeActions } from '../public/js/ui/facing.js';
import { bandIconUrl, effectIconUrl, chessAvatarUrl } from '../public/js/ui/assetUrls.js';
import { makeMatch, give, giveItem, legalTileFor } from './match/harness.js';

const QUIET = { warn() {}, error() {}, info() {}, debug() {} };
const CUSTOM_DATA = loadData(undefined, { log: QUIET, customDir: DEFAULT_CUSTOM_DIR });

function buildCustomMatch({ bandId, mode = 'solo', difficulty = 'NORMAL', seed = 2026 } = {}) {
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

/** Pick an unbanned bond in `m` that has primary-bond candidates in `m.pool` at `tier <= maxTier`. */
function unbannedPrimaryBond(m, maxTier = 2) {
  return Object.keys(CUSTOM_DATA.bonds).find((bid) => Object.values(CUSTOM_DATA.chess)
    .some((c) => c.visible && !c.isGolden && !c.isDiy && !c.isHidden && c.bonds?.[0] === bid && c.tier <= maxTier && m.pool.has(c.chessId)));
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

test('验收 3：永夜永久层数 39→83 发两枚（第一盟约匹配且等阶≤商店等级）、临时层数不发、回落或读档重过不重发、获得时链式叠层、满席/无候选暂存补发且与刷新无关', () => {
  const { h, m, ps } = buildCustomMatch({ bandId: 'band_yongye', seed: 303 });
  ps.shop.level = 2;

  // Pick an unbanned bond in this match that has primary-bond (bonds[0]) chess at Tier <= 2
  const testBond = unbannedPrimaryBond(m, 2);
  assert.ok(testBond, 'found unbanned bond with primary-bond candidates at tier <= 2');

  // 1) Temporary layers crossing 40 / 80 MUST NOT trigger 永夜
  ps.layers[testBond] = 39;
  ps.pendingLayerGains = { [testBond]: 50 }; // bondsView() shows 89 temporary layers, permanent is still 39
  ps.recompute();
  assert.equal(ps.bondsView()[testBond].layers, 89);
  m.dispatch(ps, 'onPrepStart', { round: m.round });
  assert.equal(ownedChess(ps).length, 0, 'temporary layers crossing 40/80 granted 0 pieces');
  ps.pendingLayerGains = null;

  // 2) Permanent layers jumping 39 -> 83 crosses 40 and 80 -> grants 2 pieces, each with bonds[0] === testBond and tier <= shop.level (2)
  // (Note: a granted yanShip piece's own 获得时 garrison may add a few more layers on top of 83, e.g. 83 -> 87!)
  ps.addLayers(testBond, 44); // 39 -> 83 (+ any 获得时 bonus < 120)
  assert.ok(ps.layers[testBond] >= 83 && ps.layers[testBond] < 120, `permanent layers reached ${ps.layers[testBond]}`);
  const granted2 = ownedChess(ps);
  assert.equal(granted2.length, 2, '39 -> 83 granted 2 pieces');
  for (const p of granted2) {
    const rec = m.gd.chess(p.id);
    assert.equal(rec.bonds[0], testBond, `${p.id}: first bond is ${testBond}`);
    assert.ok(rec.tier <= ps.shop.level, `${p.id}: tier ${rec.tier} <= shop level ${ps.shop.level}`);
  }

  // 3) Regression (83+ -> 30 -> 45 -> 85) MUST NOT re-grant 40 or 80
  ps.layers[testBond] = 30;
  ps.recompute();
  ps.addLayers(testBond, 15); // 30 -> 45
  ps.addLayers(testBond, 40); // 45 -> 85
  assert.equal(ownedChess(ps).length, 2, 're-crossing 40 and 80 after layer drop did not duplicate rewards');

  // 4) Save/Reload (state snapshot restore at 85 layers on the same match seed/bans) MUST NOT re-grant 40 or 80, while reaching 120 grants 1 more
  const savedState = JSON.parse(JSON.stringify({ layers: ps.layers, counters: ps.counters }));
  const reloaded = buildCustomMatch({ bandId: 'band_yongye', seed: 303 });
  reloaded.ps.shop.level = 2;
  reloaded.ps.layers = savedState.layers;
  reloaded.ps.counters = savedState.counters;
  reloaded.ps.recompute();
  reloaded.m.dispatch(reloaded.ps, 'onRoundStart', { round: 1 });
  reloaded.m.dispatch(reloaded.ps, 'onLayers', { bondId: testBond, from: 85, to: 85, reason: 'reload' });
  assert.equal(ownedChess(reloaded.ps).length, 0, 'reloading at 85 layers did not re-grant already triggered 40/80 milestones');
  reloaded.ps.addLayers(testBond, 120 - reloaded.ps.layers[testBond]); // -> 120 (new milestone!)
  assert.equal(ownedChess(reloaded.ps).length, 1, 'reaching 120 after reload granted 1 piece');
  reloaded.m.dispose();

  // 5) Independent per-bond counting & Chain trigger: a granted piece's 获得时 (onGain) adding permanent layers across next milestone continues granting
  let chainHookFired = false;
  m.dispatcher.registry.register('global:test_yongye_chain', {
    onGain(ctx, ev) {
      if (!chainHookFired && ev?.kind === 'chess' && ev.source === 'band') {
        chainHookFired = true;
        // Granted reward piece triggers +40 layers on indomShip (crossing 40 -> 80!)
        ctx.addLayers('indomShip', 40);
      }
    },
  });
  const beforeChainUids = new Set(ownedChess(ps).map((p) => p.uid));
  ps.addLayers('indomShip', 40); // reaches 40 -> grants 1st indomShip piece -> onGain adds +40 (reaches 80) -> chain-grants 2nd indomShip piece!
  m.dispatcher.registry.unregister('global:test_yongye_chain');
  assert.equal(chainHookFired, true);
  const indomRewards = ownedChess(ps).filter((p) => !beforeChainUids.has(p.uid));
  assert.equal(indomRewards.length, 2, 'registered 40 before grantChess and chain-granted 80 milestone cleanly');
  for (const p of indomRewards) assert.equal(m.gd.chess(p.id).bonds[0], 'indomShip');

  // 6) Priority First-Bond -> Fallback Same-Bond -> Stash only when NO member with that bond <= shop.level is available!
  // Case 6A: Exhaust all primary-bond (bonds[0] === 'preciShip') candidates at tier <= 3, leaving secondary-bond 'preciShip'
  // candidates (e.g. 奈何 bonds: ['preciShip','visiShip'] or 梅/克洛丝/卡达 etc. whose 2nd bond is preciShip) in the pool.
  {
    const fbMatch = buildCustomMatch({ bandId: 'band_yongye', seed: 306 });
    fbMatch.ps.shop.level = 3;
    const bondId = 'visiShip'; // 远见 is always a 2nd/3rd bond on official Tier<=3 ops (and 2nd bond on 奈何)!
    const primaryVisi = Object.values(CUSTOM_DATA.chess)
      .filter((c) => c.visible && !c.isGolden && !c.isDiy && !c.isHidden && !fbMatch.m.bannedChess.includes(c.chessId) && c.bonds?.[0] === bondId && c.tier <= 3);
    const anyVisi = Object.values(CUSTOM_DATA.chess)
      .filter((c) => c.visible && !c.isGolden && !c.isDiy && !c.isHidden && !fbMatch.m.bannedChess.includes(c.chessId) && c.bonds?.includes(bondId) && c.tier <= 3);
    // Drain any primary-bond visiShip copies at tier <= 3 if any exist
    for (const c of primaryVisi) {
      const left = fbMatch.m.pool.left(c.chessId);
      if (left > 0) fbMatch.m.pool.take(c.chessId, left);
    }
    assert.ok(anyVisi.some((c) => fbMatch.m.pool.left(c.chessId) > 0), 'secondary-bond visiShip candidates exist at tier <= 3');

    fbMatch.ps.addLayers(bondId, 40); // 0 -> 40: no primary-bond visiShip at tier<=3, MUST fallback to any chess possessing visiShip!
    const gotFb = ownedChess(fbMatch.ps);
    assert.equal(gotFb.length, 1, 'fell back to granting a chess possessing the bond when no primary-bond candidate exists');
    const gotRec = fbMatch.m.gd.chess(gotFb[0].id);
    assert.ok(gotRec.bonds.includes(bondId), `${gotFb[0].id} possesses ${bondId}`);
    assert.ok(gotRec.tier <= fbMatch.ps.shop.level);
    assert.equal(fbMatch.ps.counters[`band:yongye:owed:${bondId}`] || 0, 0);
    fbMatch.m.dispose();
  }

  // Case 6B: When NO candidate possessing the bond (neither primary nor secondary/tertiary) exists at tier <= shop.level
  // (e.g. draining all tier-1 copies of an unbanned bond at shop.level = 1), retain pending reward; shop refresh does NOT trigger; levelUp delivers!
  {
    const stashMatch = buildCustomMatch({ bandId: 'band_yongye', seed: 307 });
    const stashBond = unbannedPrimaryBond(stashMatch.m, 2);
    assert.ok(stashBond);
    stashMatch.ps.shop.level = 1;
    // Drain all tier-1 copies of stashBond (both primary and secondary) so 0 candidates <= shop.level 1 remain, while tier-2 primary remains!
    const t1 = Object.values(CUSTOM_DATA.chess)
      .filter((c) => c.visible && !c.isGolden && !c.isDiy && !c.isHidden && c.bonds?.includes(stashBond) && c.tier <= 1);
    for (const c of t1) {
      const left = stashMatch.m.pool.left(c.chessId);
      if (left > 0) stashMatch.m.pool.take(c.chessId, left);
    }
    stashMatch.ps.addLayers(stashBond, 40);
    assert.equal(ownedChess(stashMatch.ps).length, 0, 'no candidate with bond at tier <= 1 -> reward stashed');
    assert.equal(stashMatch.ps.counters[`band:yongye:owed:${stashBond}`], 1, '1 pending reward retained');

    // Shop refresh MUST NOT trigger or alter pending reward
    stashMatch.ps.funds = 50;
    assert.deepEqual(stashMatch.m.handle('p_0', { t: 'g.refresh' }), { ok: true });
    assert.equal(ownedChess(stashMatch.ps).length, 0, 'shop refresh does not trigger 永夜');
    assert.equal(stashMatch.ps.counters[`band:yongye:owed:${stashBond}`], 1);

    // Leveling up shop to 2 unlocks tier-2 primary yanShip candidates and immediately delivers the stashed reward
    stashMatch.ps.funds = 50;
    assert.deepEqual(stashMatch.m.handle('p_0', { t: 'g.levelUp' }), { ok: true });
    assert.equal(stashMatch.ps.counters[`band:yongye:owed:${stashBond}`], 0, 'stashed reward delivered on levelUp');
    const delivered = ownedChess(stashMatch.ps);
    assert.equal(delivered.length, 1);
    assert.equal(stashMatch.m.gd.chess(delivered[0].id).bonds[0], stashBond, 'prioritized primary-bond candidate once unlocked');
    assert.ok(stashMatch.m.gd.chess(delivered[0].id).tier <= stashMatch.ps.shop.level);
    stashMatch.m.dispose();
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
  ps.addLayers(testBond, 80); // 85 -> 165 (crosses 120 and 160 -> 2 owed rewards!)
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

  // Match A: Pick 拂晓 -> sell bonus active, 永夜 40-layer grant does NOT activate
  {
    const { m, ps } = buildCustomMatch({ bandId: 'band_fuxiao', seed: 401 });
    ps.shop.level = 6;
    ps.addLayers('yanShip', 80);
    assert.equal(ownedChess(ps).length, 0, '拂晓开局：叠满 80 层盟约不会触发永夜发棋');

    const p = give(m, ps, tier3.goldenId, 'hand');
    ps.funds = 0;
    assert.deepEqual(m.handle('p_0', { t: 'g.sell', uid: p.uid }), { ok: true });
    assert.equal(ps.funds, 3, '拂晓开局：出售精锐返还同名普通商店标价 3');
    m.dispose();
  }

  // Match B: Pick 永夜 -> 40-layer grant active, 拂晓 sell bonus does NOT activate
  {
    const { m, ps } = buildCustomMatch({ bandId: 'band_yongye', seed: 402 });
    const activeBond = unbannedPrimaryBond(m, 6);
    ps.shop.level = 6;
    assert.equal(ps.privateView().sellBonus, undefined, '永夜开局：无拂晓出售次数预览');

    const p = give(m, ps, tier3.goldenId, 'hand');
    ps.funds = 0;
    assert.deepEqual(m.handle('p_0', { t: 'g.sell', uid: p.uid }), { ok: true });
    assert.equal(ps.funds, 1, '永夜开局：出售按常规售价 1 结算，不触发拂晓');

    ps.addLayers(activeBond, 40);
    const got = ownedChess(ps);
    assert.equal(got.length, 1, '永夜开局：永久层数达 40 层正常发 1 枚棋子');
    assert.equal(m.gd.chess(got[0].id).bonds[0], activeBond);
    m.dispose();
  }
});

test('自定义干员「奈何」与「温氏」在 /data/bonds.json 及战斗中盟约弹窗（自身与观战视角）正常显示成员与头像', async () => {
  if (!CUSTOM_DATA.chess.chess_naihe_a || !CUSTOM_DATA.chess.chess_wenshi_a) return;

  // 1) In-memory merged dataMap.bonds includes 奈何 (preciShip, visiShip) and 温氏 (arcaneShip, preciShip)
  assert.ok(CUSTOM_DATA.bonds.preciShip.visibleMembers.includes('chess_naihe_a'));
  assert.ok(CUSTOM_DATA.bonds.preciShip.visibleMembers.includes('chess_wenshi_a'));
  assert.ok(CUSTOM_DATA.bonds.visiShip.visibleMembers.includes('chess_naihe_a'));
  assert.ok(CUSTOM_DATA.bonds.arcaneShip.visibleMembers.includes('chess_wenshi_a'));

  // Avatar manifest lookup resolves for both normal and elite
  assert.ok(chessAvatarUrl(CUSTOM_DATA.assets, CUSTOM_DATA.chess.chess_naihe_a)?.startsWith('/custom-assets/char_naihe/'));
  assert.ok(chessAvatarUrl(CUSTOM_DATA.assets, CUSTOM_DATA.chess.chess_wenshi_a)?.startsWith('/custom-assets/char_wenshi/'));

  // 2) HTTP /data/bonds.json serves merged bond members to the browser
  const srv = await startServer({ port: 0, host: '127.0.0.1', quiet: true, customDir: DEFAULT_CUSTOM_DIR });
  try {
    const res = await fetch(`http://127.0.0.1:${srv.port}/data/bonds.json`);
    assert.equal(res.status, 200);
    const servedBonds = await res.json();
    assert.ok(servedBonds.preciShip.visibleMembers.includes('chess_naihe_a'));
    assert.ok(servedBonds.preciShip.visibleMembers.includes('chess_wenshi_a'));
    assert.ok(servedBonds.visiShip.visibleMembers.includes('chess_naihe_a'));
    assert.ok(servedBonds.arcaneShip.visibleMembers.includes('chess_wenshi_a'));
  } finally {
    await srv.close();
  }

  // 3) Combat BondPopup simulation (self view + teammate watched battleRunner.ownerOps view)
  const { m, ps } = buildCustomMatch({ bandId: 'band_fuxiao', seed: 501 });
  give(m, ps, 'chess_naihe_a', 'board', legalTileFor(m, ps, 'chess_naihe_a'));
  give(m, ps, 'chess_wenshi_b', 'board', legalTileFor(m, ps, 'chess_wenshi_b'));
  ps.recompute();

  const pub = m.publicView();
  const priv = ps.privateView();
  const getChess = (id) => CUSTOM_DATA.chess[id] || null;
  const getItem = (id) => CUSTOM_DATA.items[id] || null;

  // Self combat popup for 精准 (preciShip): both 奈何 and 温氏(精锐) are active onBoard members -> count = 2, memberHeadCount = 2
  const selfPop = popupView({
    open: { id: 'preciShip', ownerId: 'p_0' },
    pub,
    priv,
    myId: 'p_0',
    live: { p_0: { preciShip: 12 } },
  });
  assert.equal(selfPop.entry.count, 2);
  assert.equal(selfPop.entry.active, true);
  assert.equal(selfPop.entry.layers, 12);
  const selfRows = bondMembers(CUSTOM_DATA.bonds.preciShip, selfPop.priv, pub.bannedChess, getChess, getItem);
  assert.equal(memberHeadCount(selfRows, false), 2);
  const naiheRow = selfRows.find((r) => r.id === 'chess_naihe_a');
  const wenshiRow = selfRows.find((r) => r.id === 'chess_wenshi_a');
  assert.ok(naiheRow?.onBoard && naiheRow?.owned, '奈何在自身战斗盟约页显示为在场');
  assert.ok(wenshiRow?.onBoard && wenshiRow?.owned, '温氏(精锐)在自身战斗盟约页归一显示为在场');

  // Watched teammate combat popup (via battleRunner.ownerOps)
  const watchedPop = popupView({
    open: { id: 'preciShip', ownerId: 'p_0' },
    pub,
    priv: null,
    myId: 'p_observer',
    units: [
      { kind: 'op', ownerId: 'p_0', defId: 'chess_naihe_a' },
      { kind: 'op', ownerId: 'p_0', defId: 'chess_wenshi_b' },
    ],
    live: { p_0: { preciShip: 12 } },
  });
  const watchedRows = bondMembers(CUSTOM_DATA.bonds.preciShip, watchedPop.priv, pub.bannedChess, getChess, getItem);
  assert.equal(memberHeadCount(watchedRows, false), 2);
  assert.ok(watchedRows.find((r) => r.id === 'chess_naihe_a')?.onBoard);
  assert.ok(watchedRows.find((r) => r.id === 'chess_wenshi_a')?.onBoard);

  m.dispose();
});
