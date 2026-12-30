// test/custom-operators.test.js — Phase 1 verification suite for custom operators:
//   1. GIF89a transparent disposal (method 2 & 3 anti-ghosting) + 2D-grid SpriteSheet wrapping (unpack-gif.mjs).
//   2. Isolation of original data/*.json, in-memory merge, local-only dev guard, and live hot-reload.
//   3. ESM syntax check & runtime crash isolation (bad syntax / throwing onTick & onHit fall back without crashing).
//   4. Round-1 testBench auto-grant (preserving SharedPool invariants), 3-copy golden merge, full round playthrough,
//      and identical Server ⇄ Browser BattleSpec simulation digests (loadBrowserSim + /custom-kits.js).
//   5. ChibiSpriteActor 2D-grid UV frame slicing, delays, scale/offset nudges, and procedural attack/skill/KO fallbacks.

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { encodeIndexedGif89a, unpackGifBuffer } from '../tools/unpack-gif.mjs';
import { DEFAULT_CUSTOM_DIR, validateModuleSyntax, isLocalDevRequest } from '../server/custom.js';
import { loadData, resetData } from '../server/data.js';
import { startServer } from '../server/index.js';
import { setCustomKits } from '../server/sim/content/index.js';
import { createBattleFromSpec, buildBattleSpec, resultDigest } from '../server/sim/spec.js';
import { DataSource } from '../server/sim/simdata.js';
import { makeBattle } from './helpers/battleHarness.js';
import { makeMatch } from './match/harness.js';
import { loadBrowserSim } from '../public/js/battle/runner.js';
import { chibiEntry, hasBackChibi } from '../public/js/assets.js';
import { ChibiSpriteActor, buildSlotFrames, normalizeChibiSlot } from '../public/js/render/chibiSprite.js';

afterEach(() => {
  setCustomKits({});
  resetData();
});

// ---------------------------------------------------------------------------------------------------
// 1. GIF89a Transparent Disposal & 2D-Grid SpriteSheet Unpacker
// ---------------------------------------------------------------------------------------------------

test('unpack-gif: wraps frames into a 2D grid within maxWidth and clears transparent disposal=2 without ghosting', () => {
  const W = 16, H = 16;
  const palette = [
    [0, 0, 0],       // 0: transparent
    [255, 50, 80],   // 1: red dot
    [50, 220, 160],  // 2: mint dot
  ];
  // 5 frames where a pixel moves horizontally across x = 2, 5, 8, 11, 14 with disposal=2 (clear to transparent)
  const xs = [2, 5, 8, 11, 14];
  const frames = xs.map((px, fi) => {
    const idx = new Uint8Array(W * H); // 0 = transparent everywhere else
    idx[8 * W + px] = (fi % 2) + 1;
    return { indices: idx, delayCs: 8 + fi, disposal: 2, transparentIndex: 0 };
  });

  const gifBuf = encodeIndexedGif89a(W, H, palette, frames);
  // maxWidth = 48 => cols = floor(48 / 16) = 3, rows = ceil(5 / 3) = 2 (sheet: 48x32)
  const { pngBuffer, sheetRgba, meta } = unpackGifBuffer(gifBuf, { maxWidth: 48 });

  assert.equal(meta.frameW, 16);
  assert.equal(meta.frameH, 16);
  assert.equal(meta.cols, 3);
  assert.equal(meta.rows, 2);
  assert.equal(meta.sheetW, 48);
  assert.equal(meta.sheetH, 32);
  assert.equal(meta.frameCount, 5);
  assert.deepEqual(meta.delays, [80, 90, 100, 110, 120]);

  // Valid PNG signature + IHDR width/height
  assert.deepEqual([...pngBuffer.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(pngBuffer.readUInt32BE(16), 48);
  assert.equal(pngBuffer.readUInt32BE(20), 32);

  // Check each cell in the 2D grid has ONLY its own pixel opaque and ZERO ghosting from previous frames!
  for (let fi = 0; fi < 5; fi++) {
    const col = fi % 3;
    const row = Math.floor(fi / 3);
    const cellOx = col * W;
    const cellOy = row * H;
    for (let x of xs) {
      const pOff = ((cellOy + 8) * meta.sheetW + (cellOx + x)) * 4;
      if (x === xs[fi]) {
        assert.equal(sheetRgba[pOff + 3], 255, `frame ${fi} active pixel x=${x} should be opaque`);
      } else {
        assert.equal(sheetRgba[pOff + 3], 0, `frame ${fi} old pixel x=${x} must be cleared (no ghost trail)`);
      }
    }
  }
});

test('unpack-gif: disposal=3 restores previous composite frame accurately', () => {
  const W = 8, H = 8;
  const palette = [[0, 0, 0], [10, 20, 30], [200, 100, 50]];
  const f0 = new Uint8Array(W * H);
  f0[10] = 1; // base persistent pixel
  const f1 = new Uint8Array(W * H);
  f1[20] = 2; // transient overlay with disposal=3 (restore to previous)
  const f2 = new Uint8Array(W * H);
  f2[30] = 1; // next delta frame: pixel 10 should still be there, pixel 20 should be gone!

  const gif = encodeIndexedGif89a(W, H, palette, [
    { indices: f0, delayCs: 10, disposal: 1, transparentIndex: 0 },
    { indices: f1, delayCs: 10, disposal: 3, transparentIndex: 0 },
    { indices: f2, delayCs: 10, disposal: 1, transparentIndex: 0 },
  ]);
  const { sheetRgba, meta } = unpackGifBuffer(gif, { maxWidth: 64 });
  const alphaAt = (fi, pixIdx) => {
    const x = pixIdx % W, y = Math.floor(pixIdx / W);
    return sheetRgba[(y * meta.sheetW + fi * W + x) * 4 + 3];
  };
  assert.equal(alphaAt(1, 10), 255);
  assert.equal(alphaAt(1, 20), 255);
  assert.equal(alphaAt(2, 10), 255, 'base pixel preserved across disposal=3');
  assert.equal(alphaAt(2, 20), 0, 'transient disposal=3 pixel reverted cleanly');
  assert.equal(alphaAt(2, 30), 255);
});

// ---------------------------------------------------------------------------------------------------
// 2. Local-Only Guard, Syntax Validation & Runtime Crash Isolation
// ---------------------------------------------------------------------------------------------------

test('local dev guard & ESM syntax validator enforce safety rules', () => {
  assert.equal(isLocalDevRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: {} }), true);
  assert.equal(isLocalDevRequest({ socket: { remoteAddress: '::1' }, headers: {} }), true);
  assert.equal(isLocalDevRequest({ socket: { remoteAddress: '192.168.1.25' }, headers: {} }), false);
  // Rejects tunnelled requests even if cloudflared connects from 127.0.0.1
  assert.equal(isLocalDevRequest({
    socket: { remoteAddress: '127.0.0.1' },
    headers: { 'cf-connecting-ip': '203.0.113.9' },
  }), false);

  assert.equal(validateModuleSyntax('export default (bb) => ({ skill: { kind: "duration" } });').ok, true);
  const bad = validateModuleSyntax('export default (bb) => { const broken = ; };');
  assert.equal(bad.ok, false);
  assert.ok(bad.error.length > 0);
});

test('runtime crash isolation: throwing custom kit factory or throwing onHit/onTick never crashes or aborts a Battle', () => {
  const data = loadData(undefined, { customDir: DEFAULT_CUSTOM_DIR });
  const ds = new DataSource(data, null);

  let tickThrows = 0;
  let hitThrows = 0;
  setCustomKits({
    chess_custom_demo_a: () => ({
      skill: {
        kind: 'duration',
        duration: 10,
        spCost: 1,
        initSp: 1,
        onStart() { throw new Error('custom onStart kaboom'); },
        onHit() { hitThrows++; throw new Error('custom onHit kaboom'); },
        onTick() { tickThrows++; throw new Error('custom onTick kaboom'); },
      },
      talents: [{ install() { throw new Error('custom talent kaboom'); } }],
    }),
  });

  const h = makeBattle({
    data: ds,
    units: [{ chessId: 'chess_custom_demo_a', row: 10, col: 4 }],
    enemies: [{ key: 'enemy_1422_lrsldr', time: 0.5, route: 0 }],
    flags: { dpInit: 99, startOpCooldown: 0 },
    seed: 42,
  });
  h.runToEnd(30);

  assert.ok(tickThrows > 0, 'buggy custom onTick ran and was caught');
  assert.ok(hitThrows > 0, 'buggy custom onHit ran and was caught');
  assert.equal(h.battle.errors?.length || 0, 0, 'isolated custom errors never trip Battle MAX_INTERNAL_ERRORS');
  const res = h.result();
  assert.equal(res.reason, 'cleared', 'operator fell back safely to basic attacks and defeated the enemy');
});

// ---------------------------------------------------------------------------------------------------
// 3. Full Round Playthrough, TestBench Grant, Server ⇄ Browser Sync & Live Hot-Reload
// ---------------------------------------------------------------------------------------------------

test('Phase 1 end-to-end: placeholder custom operator grants to bench, merges, syncs server/browser combat, and hot-reloads', async () => {
  // Copy custom/char_custom_demo into a temp customDir so we can also test modifying kit.js + POST /api/dev/custom/reload
  const originalChessText = fs.readFileSync(path.join(DEFAULT_CUSTOM_DIR, '..', 'data', 'chess.json'), 'utf8');
  const tmpCustom = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-custom-p1-'));
  try {
    fs.cpSync(DEFAULT_CUSTOM_DIR, tmpCustom, { recursive: true });
    // Grant 1 copy on round 1 start
    fs.writeFileSync(path.join(tmpCustom, 'config.json'), JSON.stringify({
      enabled: true,
      testBench: [{ chessId: 'chess_custom_demo_a', count: 1 }],
    }));

    const srv = await startServer({ port: 0, host: '127.0.0.1', quiet: true, customDir: tmpCustom });
    try {
      // A. Dev status works on loopback, 403s when forwarded header is present
      const stRes = await fetch(`${srv.url}/api/dev/custom/status`);
      assert.equal(stRes.status, 200);
      const stJson = await stRes.json();
      assert.equal(stJson.ok, true);
      assert.equal(stJson.enabled, true);
      assert.ok(stJson.operators.some((o) => o.id === 'char_custom_demo' && o.hasKit));

      const blockedRes = await fetch(`${srv.url}/api/dev/custom/status`, {
        headers: { 'X-Forwarded-For': '198.51.100.7' },
      });
      assert.equal(blockedRes.status, 403);

      // B. HTTP serves custom records without modifying the current installed data.
      const diskChess = JSON.parse(fs.readFileSync(path.join( DEFAULT_CUSTOM_DIR, '..', 'data', 'chess.json'), 'utf8'));
      assert.equal(fs.readFileSync(path.join(DEFAULT_CUSTOM_DIR, '..', 'data', 'chess.json'), 'utf8'), originalChessText, 'installed data/chess.json is untouched');

      const httpChess = await (await fetch(`${srv.url}/data/chess.json`)).json();
      assert.equal(Object.keys(httpChess).length, Object.keys(diskChess).length + 2, 'HTTP /data/chess.json includes _a and _b custom records');
      assert.equal(httpChess.chess_custom_demo_a.name, '星芒');

      const httpAssets = await (await fetch(`${srv.url}/data/assets.json`)).json();
      assert.equal(httpAssets.chars.char_custom_demo.chibi.idle.cols, 3);
      assert.equal(httpAssets.chars.char_custom_demo.chibi.idle.rows, 2);

      // C. Start a real Match and verify Round-1 testBench grant + SharedPool conservation + Combat playthrough
      const liveData = loadData(undefined, { customDir: tmpCustom });
      const hm = makeMatch({
        mode: 'solo',
        difficulty: 'FUNNY',
        humans: 1,
        seed: 20261212,
        data: liveData,
        clientCombat: true,
        clients: false,
      });
      hm.start();
      hm.drive(() => hm.m.phase === 'PREP' && hm.m.round === 1, { ready: false });
      const m = hm.m;
      assert.equal(m.phase, 'PREP');
      hm.invariants();

      const ps = m.players.get('p_0');
      const benchCustom = ps.hand.find((p) => p && p.id === 'chess_custom_demo_a');
      assert.ok(benchCustom, 'custom test operator automatically granted to human bench at Round 1');
      assert.equal(benchCustom.poolCopies, 0, 'bonus testBench grant holds 0 poolCopies so pool invariants stay intact');

      // Deploy custom operator onto a legal ranged high-ground tile on the player's board
      let placedTile = null;
      for (let r = 9; r <= 12 && !placedTile; r++) {
        for (let c = 2; c <= 10 && !placedTile; c++) {
          const res = m.handle('p_0', { t: 'g.move', uid: benchCustom.uid, to: { area: 'board', row: r, col: c }, dir: 'RIGHT' });
          if (!res.error) placedTile = [r, c];
        }
      }
      assert.ok(placedTile, 'custom ranged operator deployed onto board');
      hm.invariants();

      // Start Round 1 combat and compare Server simulation vs Browser runner simulation!
      m.handle('p_0', { t: 'g.ready', ready: true });
      hm.runToPhase('COMBAT');
      assert.equal(m.phase, 'COMBAT');
      const field = m.fields[0];
      assert.ok(field && field.spec, 'Round 1 BattleSpec generated');
      assert.equal(field.spec.flags.customRev, liveData.customMeta.rev);

      // Simulate on Server
      const serverBattle = createBattleFromSpec(field.spec, new DataSource(liveData, null), { quiet: true });
      while (!serverBattle.finished) serverBattle.step();
      const serverRes = serverBattle.result();

      // Simulate via Browser loader (`loadBrowserSim`) fetching from the live HTTP server!
      // Write a tiny temp loader wrapper for browser `/custom-kits.js` sub-imports so Node resolves `/custom-kits/...` via HTTP
      const importFromHttp = async (urlPath) => {
        const fullUrl = urlPath.startsWith('http') ? urlPath : `${srv.url}${urlPath}`;
        if (urlPath.startsWith('/sim/')) {
          const rel = urlPath.split('?')[0].slice('/sim/'.length);
          return import(pathToFileURL(path.join(DEFAULT_CUSTOM_DIR, '..', 'server', 'sim', rel)).href);
        }
        let code = await (await fetch(fullUrl)).text();
        code = code.replace(/import\(item\.url\)/g, `globalThis.__testImportHttp(${JSON.stringify(srv.url)} + item.url)`);
        const dataUrl = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
        return import(dataUrl);
      };
      globalThis.__testImportHttp = async (full) => {
        const code = await (await fetch(full)).text();
        return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
      };

      const browserSim = await loadBrowserSim({
        base: '/sim/',
        dataBase: `${srv.url}/data/`,
        customKitsUrl: '/custom-kits.js',
        fetchFn: (u, o) => fetch(u, o),
        importFn: importFromHttp,
      });
      const browserBattle = browserSim.spec.createBattleFromSpec(field.spec, browserSim.ds, { quiet: true });
      while (!browserBattle.finished) browserBattle.step();
      const browserRes = browserBattle.result();

      assert.deepEqual(resultDigest(browserRes), resultDigest(serverRes), 'Browser & Server custom SkillSpec simulations match 100%');

      // Also verify 3-copy merge produces golden `chess_custom_demo_b`
      ps.acquireChess('chess_custom_demo_a', { fromPool: false, silent: true });
      const merged = ps.acquireChess('chess_custom_demo_a', { fromPool: false, silent: true });
      assert.equal(merged.id, 'chess_custom_demo_b', '3 copies of custom operator merge into golden _b elite');

      // D. Live Hot-Reload test (`POST /api/dev/custom/reload`)
      const opJsonPath = path.join(tmpCustom, 'operators', 'char_custom_demo', 'operator.json');
      const opJson = JSON.parse(fs.readFileSync(opJsonPath, 'utf8'));
      opJson.chess.chess_custom_demo_a.stats.atk = 777;
      fs.writeFileSync(opJsonPath, JSON.stringify(opJson, null, 2));

      const reloadRes = await fetch(`${srv.url}/api/dev/custom/reload`, { method: 'POST' });
      assert.equal(reloadRes.status, 200);
      const reloadJson = await reloadRes.json();
      assert.ok(reloadJson.rev > stJson.rev, 'hot-reload incremented custom revision');

      const reloadedChess = await (await fetch(`${srv.url}/data/chess.json`)).json();
      assert.equal(reloadedChess.chess_custom_demo_a.stats.atk, 777, 'hot-reloaded stats served immediately without restart');

      m.dispose();
      delete globalThis.__testImportHttp;
    } finally {
      await srv.close();
    }
  } finally {
    fs.rmSync(tmpCustom, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------------
// 4. ChibiSpriteActor 2D-Grid Frame Slicing & Procedural Fallbacks
// ---------------------------------------------------------------------------------------------------

test('ChibiSpriteActor: slices 2D-grid textures, steps per-frame GIF delays, applies scale/offsets & procedural KO/attack', () => {
  const prevPixi = globalThis.PIXI;
  try {
    // Minimal deterministic PIXI stub for Node unit testing
    class FakeRect { constructor(x, y, width, height) { this.x = x; this.y = y; this.width = width; this.height = height; } }
    class FakeBaseTexture {
      constructor(w, h) { this.width = w; this.height = h; this.realWidth = w; this.realHeight = h; }
      static from(img) { return new FakeBaseTexture(img.width, img.height); }
    }
    class FakeTexture {
      constructor(base, frame) {
        this.baseTexture = base;
        this.frame = frame || new FakeRect(0, 0, base.width, base.height);
      }
    }
    class FakeDisplay {
      constructor() {
        this.children = [];
        this.position = { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; } };
        this.scale = { x: 1, y: 1, set(x, y) { this.x = x; this.y = y ?? x; } };
        this.anchor = { x: 0, y: 0, set(x, y) { this.x = x; this.y = y ?? x; } };
        this.rotation = 0;
        this.alpha = 1;
        this.visible = true;
        this.tint = 0xffffff;
      }
      addChild(c) { this.children.push(c); return c; }
      destroy() {}
    }
    class FakeSprite extends FakeDisplay { constructor(tex) { super(); this.texture = tex; } }
    globalThis.PIXI = {
      Rectangle: FakeRect,
      BaseTexture: FakeBaseTexture,
      Texture: FakeTexture,
      Container: FakeDisplay,
      Sprite: FakeSprite,
      BLEND_MODES: { ADD: 1 },
    };

    const manifest = {
      chars: {
        char_custom_demo: {
          chibi: {
            scale: 1.25,
            offsetX: 6,
            offsetY: -10,
            idle: {
              sheet: '/custom-assets/char_custom_demo/idle_sheet.png',
              frameW: 96,
              frameH: 112,
              cols: 3,
              rows: 2,
              frameCount: 6,
              delays: [100, 100, 100, 100, 100, 100],
            },
            back: '/custom-assets/char_custom_demo/back.png',
          },
        },
      },
    };

    assert.equal(hasBackChibi(manifest, 'char_custom_demo'), true);
    const entry = chibiEntry(manifest, 'char_custom_demo_2'); // E2 asset id resolves to base charId
    assert.ok(entry && entry.chibi);
    assert.equal(entry.scale, 1.25);
    assert.equal(entry.offsetX, 6);
    assert.equal(entry.offsetY, -10);

    const backEntry = chibiEntry(manifest, 'char_custom_demo', { back: true });
    assert.equal(backEntry.idle, '/custom-assets/char_custom_demo/back.png');

    // Build 3x2 grid frames from a 288x224 sheet
    const normSlot = normalizeChibiSlot(entry.idle);
    const slotFrames = buildSlotFrames({ width: 288, height: 224 }, normSlot);
    assert.equal(slotFrames.textures.length, 6);
    // Frame 4 (0-indexed) should be row 1, col 1 => (96, 112, 96, 112)
    assert.deepEqual(
      [slotFrames.textures[4].frame.x, slotFrames.textures[4].frame.y, slotFrames.textures[4].frame.width, slotFrames.textures[4].frame.height],
      [96, 112, 96, 112],
    );

    const actor = new ChibiSpriteActor({ idle: slotFrames }, entry);
    assert.equal(actor.wantsAttackLunge, true, 'idle-only GIF enables UnitView directional attack lunge');
    assert.equal(actor.sprite.position.x, 6);
    assert.equal(actor.sprite.position.y, 10); // -offsetY

    // Tint forwarding from UnitView -> inner sprite
    actor.spine.tint = 0x9fd4ff;
    assert.equal(actor.sprite.tint, 0x9fd4ff);

    // Advance 0.25s => advances 2 frames (2 * 0.1s) to frame index 2
    actor.update(0.25);
    assert.equal(actor.frameIdx, 2);

    // Stun freezes frame advancement
    actor.setBase('stun');
    actor.update(0.5);
    assert.equal(actor.frameIdx, 2, 'stunned chibi freezes on current GIF frame');
    actor.setBase('idle');

    // Procedural attack punch tilts forward and settles
    actor.attack(1.0);
    actor.update(0.11);
    assert.ok(actor.sprite.rotation > 0.05, 'procedural attack swing tilts sprite forward');
    actor.update(0.2);
    assert.equal(actor.sprite.rotation, 0);

    // Procedural KO fall tips onto side and holds, revive stands back up
    actor.die();
    actor.update(0.4);
    assert.ok(actor.sprite.rotation < -1.0, 'knocked-out chibi lies on its side without a die GIF');
    actor.revive();
    assert.equal(actor.sprite.rotation, 0);
  } finally {
    globalThis.PIXI = prevPixi;
  }
});

// ---------------------------------------------------------------------------------------------------
// 5. Phase 2 Editor API Suite: list/catalog, upload-asset GIF unpack, validate-kit, save (3x merge), delete
// ---------------------------------------------------------------------------------------------------

test('Phase 2 editor workflow: /dev/editor.{html,js} local guard, GIF upload-asset 2D unpack, save/hot-reload & delete', async () => {
  // Check editor.js parses cleanly as an ES module
  const editorJsSrc = fs.readFileSync(path.join(DEFAULT_CUSTOM_DIR, '..', 'public', 'dev', 'editor.js'), 'utf8');
  assert.equal(validateModuleSyntax(editorJsSrc).ok, true, 'public/dev/editor.js is valid ESM');

  const originalChessText = fs.readFileSync(path.join(DEFAULT_CUSTOM_DIR, '..', 'data', 'chess.json'), 'utf8');
  const tmpCustom = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-custom-p2-'));
  const tmpPublic = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-pub-p2-'));
  try {
    fs.cpSync(DEFAULT_CUSTOM_DIR, tmpCustom, { recursive: true });
    // Copy dev/editor.{html,js} into tmpPublic so static serving can be verified without writing test uploads into real public/
    fs.mkdirSync(path.join(tmpPublic, 'dev'), { recursive: true });
    fs.copyFileSync(path.join(DEFAULT_CUSTOM_DIR, '..', 'public', 'dev', 'editor.html'), path.join(tmpPublic, 'dev', 'editor.html'));
    fs.copyFileSync(path.join(DEFAULT_CUSTOM_DIR, '..', 'public', 'dev', 'editor.js'), path.join(tmpPublic, 'dev', 'editor.js'));

    const srv = await startServer({ port: 0, host: '127.0.0.1', quiet: true, customDir: tmpCustom, publicDir: tmpPublic });
    try {
      // 1. /dev/editor.html & /dev/editor.js accessible locally, blocked via proxy header
      assert.equal((await fetch(`${srv.url}/dev/editor.html`)).status, 200);
      assert.equal((await fetch(`${srv.url}/dev/editor.js`)).status, 200);
      assert.equal((await fetch(`${srv.url}/dev/editor.html`, { headers: { 'CF-Connecting-IP': '198.51.100.8' } })).status, 403);
      assert.equal((await fetch(`${srv.url}/dev/editor.js`, { headers: { 'X-Real-IP': '198.51.100.8' } })).status, 403);

      // 2. GET /api/dev/custom/list returns operators + rich reference catalog
      const listJson = await (await fetch(`${srv.url}/api/dev/custom/list`)).json();
      assert.equal(listJson.ok, true);
      assert.ok(listJson.catalog.bonds.length >= 20, 'catalog includes official bonds');
      assert.ok(listJson.catalog.subProfessions.length >= 30, 'catalog includes official sub-professions');
      assert.ok(listJson.catalog.garrisons.length >= 20, 'catalog includes paired garrisons');
      assert.ok(listJson.operators.some((o) => o.id === 'char_custom_demo'));

      // 3. POST /api/dev/custom/validate-kit catches bad syntax and passes valid ESM
      const badCheck = await (await fetch(`${srv.url}/api/dev/custom/validate-kit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'export default () => { const a = ; };' }),
      })).json();
      assert.equal(badCheck.ok, false);

      const goodCheck = await (await fetch(`${srv.url}/api/dev/custom/validate-kit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'export default (bb) => ({ skill: { kind: "instant" } });' }),
      })).json();
      assert.equal(goodCheck.ok, true);

      // 4. POST /api/dev/custom/upload-asset unpacks a multi-frame transparent GIF into a 2D-grid PNG sheet on disk
      const palette = [[0, 0, 0], [80, 240, 190], [255, 200, 70]];
      const gifFrames = [0, 1, 2, 3].map((fi) => {
        const idx = new Uint8Array(100 * 100);
        idx[50 * 100 + 10 + fi * 15] = (fi % 2) + 1;
        return { indices: idx, delayCs: 9, disposal: 2, transparentIndex: 0 };
      });
      const gifBuf = encodeIndexedGif89a(100, 100, palette, gifFrames);
      const upRes = await (await fetch(`${srv.url}/api/dev/custom/upload-asset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          opId: 'char_custom_oc2',
          slot: 'idle',
          fileName: 'oc2_idle.gif',
          dataBase64: `data:image/gif;base64,${gifBuf.toString('base64')}`,
          maxWidth: 200, // 200 / 100 = 2 cols x 2 rows!
        }),
      })).json();
      assert.equal(upRes.ok, true);
      assert.equal(upRes.kind, 'sheet');
      assert.equal(upRes.slotMeta.cols, 2);
      assert.equal(upRes.slotMeta.rows, 2);
      assert.equal(upRes.slotMeta.frameCount, 4);
      assert.ok(fs.existsSync(path.join(tmpPublic, 'custom-assets', 'char_custom_oc2', 'idle_sheet.png')));

      // 5. POST /api/dev/custom/save refuses syntax-broken kit.js, then saves & hot-reloads a new operator with testBenchCount=3
      const demoOp = JSON.parse(fs.readFileSync(path.join(tmpCustom, 'operators', 'char_custom_demo', 'operator.json'), 'utf8'));
      const newOp = JSON.parse(JSON.stringify(demoOp).replaceAll('char_custom_demo', 'char_custom_oc2').replaceAll('chess_custom_demo', 'chess_custom_oc2').replaceAll('skchr_custom_demo_1', 'skchr_custom_oc2_1'));
      newOp.chess.chess_custom_oc2_a.name = '霜羽';
      newOp.chess.chess_custom_oc2_b.name = '霜羽';
      newOp.assets.char.chibi.idle = upRes.slotMeta;

      const rejectSave = await fetch(`${srv.url}/api/dev/custom/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'char_custom_oc2', operator: newOp, kitSource: 'export default () => { ??? }', testBenchCount: 3 }),
      });
      assert.equal(rejectSave.status, 400, 'refuses to save broken JS syntax');

      const okSave = await (await fetch(`${srv.url}/api/dev/custom/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'char_custom_oc2',
          operator: newOp,
          kitSource: 'export default (bb) => ({ skill: { kind: "duration", duration: 10, mods: { atkPct: 1.0 } } });',
          testBenchCount: 3,
        }),
      })).json();
      assert.equal(okSave.ok, true);

      // Immediately live in /data/chess.json and /custom-kits.js without restart!
      const chessAfterSave = await (await fetch(`${srv.url}/data/chess.json`)).json();
      assert.equal(chessAfterSave.chess_custom_oc2_a.name, '霜羽');
      const kitsAfterSave = await (await fetch(`${srv.url}/custom-kits.js`)).text();
      assert.match(kitsAfterSave, /char_custom_oc2/);

      // Starting a match with testBenchCount=3 automatically grants & merges into golden `chess_custom_oc2_b`!
      const freshData = loadData(undefined, { customDir: tmpCustom });
      const hm = makeMatch({ mode: 'solo', difficulty: 'FUNNY', humans: 1, seed: 77, data: freshData });
      hm.start();
      hm.drive(() => hm.m.phase === 'PREP' && hm.m.round === 1, { ready: false });
      const ps = hm.m.players.get('p_0');
      assert.ok(ps.hand.some((p) => p && p.id === 'chess_custom_oc2_b'), 'testBenchCount=3 auto-merges into golden _b on bench');
      hm.m.dispose();

      // 6. POST /api/dev/custom/delete removes operator & assets and hot-reloads cleanly
      const delRes = await (await fetch(`${srv.url}/api/dev/custom/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'char_custom_oc2' }),
      })).json();
      assert.equal(delRes.ok, true);
      const chessAfterDel = await (await fetch(`${srv.url}/data/chess.json`)).json();
      assert.equal(chessAfterDel.chess_custom_oc2_a, undefined);
      assert.equal(fs.existsSync(path.join(tmpPublic, 'custom-assets', 'char_custom_oc2')), false);
    } finally {
      await srv.close();
    }
  } finally {
    fs.rmSync(tmpCustom, { recursive: true, force: true });
    fs.rmSync(tmpPublic, { recursive: true, force: true });
  }
});
