// server/custom.js — Custom operator loader, ESM syntax validator, in-memory data merger, and hot-reload manager.
//
// Hard guarantees:
//   1. Original files (`data/*.json`, `server/sim/content/kits/tier1..6.js`) are NEVER modified on disk.
//   2. Under `node --test` (NODE_TEST_CONTEXT), default auto-loading of `ROOT/custom` is skipped unless an explicit
//      `customDir` option or `SP_CUSTOM_DIR` env var is supplied, keeping all 112-count official assertions intact.
//   3. Every custom `kit.js` is syntax-checked with `node --input-type=module --check` before loading/saving, and
//      runtime-isolated via `setCustomKits` (try/catch on factory + all SkillSpec / talent / trait callbacks).
//   4. Dev endpoints and `/dev/editor.html` are restricted strictly to direct loopback requests (no proxy headers).

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { unpackGifBuffer, DEFAULT_MAX_SHEET_WIDTH } from '../tools/unpack-gif.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_CUSTOM_DIR = path.join(ROOT, 'custom');
export const DEFAULT_CUSTOM_ASSETS_DIR = path.join(ROOT, 'public', 'custom-assets');

const SAFE_ID = /^[A-Za-z0-9_\-]{1,64}$/;
const REQUIRED_STATS = ['maxHp', 'atk', 'def', 'res', 'cost', 'blockCnt', 'bat', 'aspd', 'respawnTime', 'spRecovery', 'moveSpeed', 'tauntLevel', 'massLevel'];

let customRevCounter = 1;
/** Latest loaded custom state for the active server process. */
let activeCustomState = null;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isFiniteNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Resolve which custom directory to load (`null` = disabled).
 * @param {{ customDir?: string | null | false }} [opts]
 * @returns {string | null}
 */
export function resolveCustomDir(opts = {}) {
  if (opts && opts.customDir !== undefined) {
    if (!opts.customDir) return null;
    return path.resolve(String(opts.customDir));
  }
  const envVal = process.env.SP_CUSTOM_DIR;
  if (envVal !== undefined) {
    const trimmed = String(envVal).trim();
    if (!trimmed || ['0', 'false', 'off', 'none'].includes(trimmed.toLowerCase())) return null;
    return path.resolve(ROOT, trimmed);
  }
  // Under `node --test`, isolate official suites from user files in ROOT/custom unless explicitly requested
  if (process.env.NODE_TEST_CONTEXT) return null;
  return DEFAULT_CUSTOM_DIR;
}

/**
 * Check ES module syntax without executing user code (`node --input-type=module --check`).
 * @param {string} source
 * @returns {{ ok: true } | { ok: false, error: string }}
 */
export function validateModuleSyntax(source) {
  if (typeof source !== 'string') return { ok: false, error: 'source must be a string' };
  const r = spawnSync(process.execPath, ['--input-type=module', '--check'], {
    input: source,
    encoding: 'utf8',
    timeout: 5000,
  });
  if (r.status === 0) return { ok: true };
  const msg = (r.stderr || r.stdout || 'ESM syntax error').trim().split('\n').slice(0, 5).join(' | ');
  return { ok: false, error: msg };
}

/** Validate a single chess record so malformed custom JSON never corrupts Match / Battle / UI. */
export function validateChessRecord(id, rec) {
  if (!SAFE_ID.test(id)) return `invalid chessId "${id}"`;
  if (!isObj(rec)) return `${id}: record must be an object`;
  if (rec.chessId !== id) return `${id}: chessId mismatch (${rec.chessId})`;
  if (typeof rec.baseId !== 'string' || !SAFE_ID.test(rec.baseId)) return `${id}: invalid baseId`;
  if (typeof rec.goldenId !== 'string' || !SAFE_ID.test(rec.goldenId)) return `${id}: invalid goldenId`;
  if (typeof rec.charId !== 'string' || !SAFE_ID.test(rec.charId)) return `${id}: invalid charId`;
  if (!Number.isInteger(rec.tier) || rec.tier < 1 || rec.tier > 6) return `${id}: tier must be 1..6`;
  if (!isObj(rec.stats)) return `${id}: missing stats`;
  for (const k of REQUIRED_STATS) {
    if (!isFiniteNum(rec.stats[k])) return `${id}: stats.${k} must be a finite number`;
  }
  if (!(rec.stats.maxHp > 0 && rec.stats.bat > 0 && rec.stats.aspd > 0)) {
    return `${id}: maxHp, bat, and aspd must be > 0`;
  }
  if (!Array.isArray(rec.rangeGrid) || !rec.rangeGrid.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isInteger))) {
    return `${id}: rangeGrid must be [[dr, dc], ...]`;
  }
  if (!isObj(rec.skill) || typeof rec.skill.skillId !== 'string') return `${id}: missing skill.skillId`;
  return null;
}

/** Validate a single custom band (opening strategy) record. */
export function validateBandRecord(id, rec) {
  if (!SAFE_ID.test(id)) return `invalid bandId "${id}"`;
  if (!isObj(rec)) return `${id}: record must be an object`;
  if (rec.bandId !== id) return `${id}: bandId mismatch (${rec.bandId})`;
  if (typeof rec.name !== 'string' || !rec.name.trim()) return `${id}: missing name`;
  if (!Number.isInteger(rec.totalHp) || rec.totalHp <= 0) return `${id}: totalHp must be a positive integer`;
  if (!Array.isArray(rec.buffs)) return `${id}: buffs must be an array`;
  return null;
}

/** Validate a single custom garrison (卫戍特质) record. */
export function validateGarrisonRecord(id, rec) {
  if (!SAFE_ID.test(id)) return `invalid garrisonId "${id}"`;
  if (!isObj(rec)) return `${id}: record must be an object`;
  if (rec.garrisonId !== id) return `${id}: garrisonId mismatch (${rec.garrisonId})`;
  if (typeof rec.eventType !== 'string' || !rec.eventType.trim()) return `${id}: missing eventType`;
  const key = typeof rec.effectKey === 'string' && rec.effectKey.trim() ? rec.effectKey : rec.effectType;
  if (typeof key !== 'string' || !key.trim()) return `${id}: missing effectKey/effectType`;
  return null;
}

function normalizeGarrisonRecord(id, rec) {
  const effectKey = typeof rec.effectKey === 'string' && rec.effectKey.trim()
    ? rec.effectKey.trim()
    : rec.effectType.trim();
  const effectType = typeof rec.effectType === 'string' && rec.effectType.trim()
    ? rec.effectType.trim()
    : effectKey;
  const golden = id.endsWith('_b');
  return {
    garrisonId: id,
    level: Number.isInteger(rec.level) ? rec.level : (golden ? 2 : 1),
    charLevel: Number.isInteger(rec.charLevel) ? rec.charLevel : (golden ? 2 : 1),
    desc: rec.desc || '',
    descRaw: rec.descRaw || rec.desc || '',
    eventType: rec.eventType.trim(),
    eventTypeDesc: rec.eventTypeDesc || '',
    effectType,
    effectKey,
    triggerTime: Number.isFinite(rec.triggerTime) ? rec.triggerTime : -1,
    bb: isObj(rec.bb) ? rec.bb : {},
    bbStr: isObj(rec.bbStr) ? rec.bbStr : {},
    ...rec,
  };
}

/**
 * Read and validate `custom/config.json` and `custom/operators/<id>/{operator.json, kit.js}` synchronously.
 * Bad operator files or syntax-broken kits are logged and skipped without crashing.
 * @param {string | null} customDir
 * @param {{ log?: { warn?: Function, error?: Function, info?: Function } }} [opts]
 */
export function readCustomContent(customDir, { log = console } = {}) {
  const rev = customRevCounter++;
  const empty = {
    enabled: false,
    rev,
    customDir,
    testBench: [],
    operators: [],
    chess: {},
    garrisons: {},
    bands: {},
    effects: {},
    assets: { chars: {}, skills: {}, skillsById: {}, bands: {} },
    kits: {}, // opId -> { opId, kitPath, mtimeMs, source, baseIds }
  };
  if (!customDir || !fs.existsSync(customDir)) return empty;

  let config = { enabled: true, testBench: [] };
  const cfgPath = path.join(customDir, 'config.json');
  if (fs.existsSync(cfgPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (isObj(parsed)) config = parsed;
    } catch (e) {
      log.warn?.(`[custom] failed to parse ${cfgPath}: ${e.message}`);
    }
  }
  if (config.enabled === false) return empty;

  const testBench = [];
  if (Array.isArray(config.testBench)) {
    for (const item of config.testBench) {
      if (typeof item === 'string' && SAFE_ID.test(item)) {
        testBench.push({ chessId: item, count: 1 });
      } else if (isObj(item) && typeof item.chessId === 'string' && SAFE_ID.test(item.chessId)) {
        const count = Math.max(1, Math.min(10, Math.floor(Number(item.count) || 1)));
        if (item.enabled !== false) testBench.push({ chessId: item.chessId, count });
      }
    }
  }

  const opsRoot = path.join(customDir, 'operators');
  const out = {
    enabled: true,
    rev,
    customDir,
    testBench,
    operators: [],
    chess: {},
    garrisons: {},
    bands: {},
    effects: {},
    assets: { chars: {}, skills: {}, skillsById: {}, bands: {} },
    kits: {},
  };

  // Optional custom opening bands (`custom/bands.json`)
  const bandsPath = path.join(customDir, 'bands.json');
  if (fs.existsSync(bandsPath)) {
    try {
      const parsedBands = JSON.parse(fs.readFileSync(bandsPath, 'utf8'));
      if (isObj(parsedBands)) {
        for (const [bid, brec] of Object.entries(parsedBands)) {
          if (!isObj(brec) || brec.enabled === false) continue;
          const err = validateBandRecord(bid, brec);
          if (err) {
            log.error?.(`[custom] skipping band ${bid}: ${err}`);
            continue;
          }
          const { avatar, ...cleanBand } = brec;
          const effectId = typeof cleanBand.effectId === 'string' && SAFE_ID.test(cleanBand.effectId)
            ? cleanBand.effectId
            : `aceffect_${bid}`;
          const normalized = {
            sortId: 99,
            iconId: `icon_${bid.replace(/^band_/, '')}`,
            modeTypeList: ['LOCAL', 'SINGLE', 'MULTI'],
            effectId,
            effectName: cleanBand.effectName || cleanBand.name,
            desc: cleanBand.desc || '',
            descRaw: cleanBand.descRaw || cleanBand.desc || '',
            params: isObj(cleanBand.params) ? cleanBand.params : {},
            victorCount: 3,
            rewardModulus: 1,
            unlockDesc: null,
            bondIds: Array.isArray(cleanBand.bondIds) ? cleanBand.bondIds : [],
            ...cleanBand,
          };
          out.bands[bid] = normalized;
          out.effects[effectId] = {
            effectId,
            effectType: 'BAND_INITIAL',
            name: normalized.effectName || normalized.name,
            desc: normalized.desc,
            descRaw: normalized.descRaw,
            counterType: 'NONE',
            continuedRound: -1,
            decoIconId: null,
            enemyPrice: 0,
            buffs: normalized.buffs.map((b) => ({
              key: b.key,
              countType: b.countType || 'NONE',
              bb: isObj(b.bb) ? b.bb : {},
              bbStr: isObj(b.bbStr) ? b.bbStr : {},
            })),
            params: normalized.params,
          };
          if (typeof avatar === 'string' && avatar.trim()) {
            const url = avatar.trim();
            out.assets.bands[bid] = url;
            if (typeof normalized.iconId === 'string' && normalized.iconId) {
              out.assets.bands[normalized.iconId] = url;
            }
          }
        }
      }
    } catch (e) {
      log.error?.(`[custom] failed to parse ${bandsPath}: ${e.message}`);
    }
  }

  // Optional custom garrisons (`custom/garrisons.json`)
  const garrisonsPath = path.join(customDir, 'garrisons.json');
  if (fs.existsSync(garrisonsPath)) {
    try {
      const parsedGarrisons = JSON.parse(fs.readFileSync(garrisonsPath, 'utf8'));
      if (isObj(parsedGarrisons)) {
        for (const [gid, grec] of Object.entries(parsedGarrisons)) {
          if (!isObj(grec) || grec.enabled === false) continue;
          const err = validateGarrisonRecord(gid, grec);
          if (err) {
            log.error?.(`[custom] skipping garrison ${gid}: ${err}`);
            continue;
          }
          out.garrisons[gid] = normalizeGarrisonRecord(gid, grec);
        }
      }
    } catch (e) {
      log.error?.(`[custom] failed to parse ${garrisonsPath}: ${e.message}`);
    }
  }

  if (!fs.existsSync(opsRoot)) return out;

  let entries = [];
  try {
    entries = fs.readdirSync(opsRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.') && SAFE_ID.test(d.name))
      .map((d) => d.name)
      .sort();
  } catch (e) {
    log.warn?.(`[custom] cannot read ${opsRoot}: ${e.message}`);
    return out;
  }

  for (const dirName of entries) {
    const opDir = path.join(opsRoot, dirName);
    const jsonPath = path.join(opDir, 'operator.json');
    if (!fs.existsSync(jsonPath)) continue;

    let op;
    try {
      op = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    } catch (e) {
      log.error?.(`[custom] skipping ${dirName}/operator.json (bad JSON): ${e.message}`);
      continue;
    }
    if (!isObj(op) || op.enabled === false) continue;

    const opId = typeof op.id === 'string' && SAFE_ID.test(op.id) ? op.id : dirName;
    if (!isObj(op.chess) || Object.keys(op.chess).length === 0) {
      log.warn?.(`[custom] skipping ${opId}: missing chess records`);
      continue;
    }

    // Validate all chess records of this operator before accepting any of them
    let badReason = null;
    const baseIds = new Set();
    for (const [cid, rec] of Object.entries(op.chess)) {
      badReason = validateChessRecord(cid, rec);
      if (badReason) break;
      if (!op.chess[rec.baseId] || op.chess[rec.baseId].isGolden !== false) {
        badReason = `${cid}: baseId "${rec.baseId}" missing or not normal`;
        break;
      }
      if (!op.chess[rec.goldenId] || op.chess[rec.goldenId].isGolden !== true) {
        badReason = `${cid}: goldenId "${rec.goldenId}" missing or not golden`;
        break;
      }
      baseIds.add(rec.baseId);
    }
    if (badReason) {
      log.error?.(`[custom] skipping ${opId}: ${badReason}`);
      continue;
    }

    // Optional per-operator custom garrisons (`op.garrisons`)
    if (isObj(op.garrisons)) {
      for (const [gid, grec] of Object.entries(op.garrisons)) {
        if (!isObj(grec) || grec.enabled === false) continue;
        const err = validateGarrisonRecord(gid, grec);
        if (err) {
          log.error?.(`[custom] skipping ${opId} garrison ${gid}: ${err}`);
          continue;
        }
        out.garrisons[gid] = normalizeGarrisonRecord(gid, grec);
      }
    }

    // Merge operator chess records
    for (const [cid, rec] of Object.entries(op.chess)) {
      out.chess[cid] = rec;
      // Map skillId -> iconId for skillIconUrl lookups
      for (const sk of [rec.skill, ...(Array.isArray(rec.skills) ? rec.skills : [])]) {
        if (isObj(sk) && typeof sk.skillId === 'string' && typeof sk.iconId === 'string') {
          out.assets.skillsById[sk.skillId] = sk.iconId;
        }
      }
    }

    // Optional per-operator testBench shorthand (`op.testBench: true | number`)
    if (op.testBench) {
      const cnt = typeof op.testBench === 'number' ? Math.max(1, Math.min(10, Math.floor(op.testBench))) : 1;
      for (const bid of baseIds) {
        if (!out.testBench.some((x) => x.chessId === bid)) out.testBench.push({ chessId: bid, count: cnt });
      }
    }

    // Merge operator asset manifest entries
    if (isObj(op.assets)) {
      if (isObj(op.assets.char)) {
        out.assets.chars[opId] = { ...(out.assets.chars[opId] || {}), ...op.assets.char };
        for (const rec of Object.values(op.chess)) {
          if (isObj(rec) && typeof rec.charId === 'string' && SAFE_ID.test(rec.charId) && rec.charId !== opId) {
            out.assets.chars[rec.charId] = { ...(out.assets.chars[rec.charId] || {}), ...op.assets.char };
          }
        }
      }
      if (isObj(op.assets.chars)) {
        for (const [ck, cv] of Object.entries(op.assets.chars)) {
          if (SAFE_ID.test(ck) && isObj(cv)) out.assets.chars[ck] = { ...(out.assets.chars[ck] || {}), ...cv };
        }
      }
      if (isObj(op.assets.skills)) {
        for (const [sk, url] of Object.entries(op.assets.skills)) {
          if (typeof sk === 'string' && typeof url === 'string' && url) out.assets.skills[sk] = url;
        }
      }
    }

    // Validate optional kit.js
    const kitPath = path.join(opDir, 'kit.js');
    let hasValidKit = false;
    if (fs.existsSync(kitPath)) {
      try {
        const stat = fs.statSync(kitPath);
        const source = fs.readFileSync(kitPath, 'utf8');
        const check = validateModuleSyntax(source);
        if (!check.ok) {
          log.error?.(`[custom] syntax error in ${dirName}/kit.js — falling back to generic/basic attack: ${check.error}`);
        } else {
          out.kits[opId] = {
            opId,
            kitPath,
            mtimeMs: Math.floor(stat.mtimeMs),
            source,
            baseIds: [...baseIds],
          };
          hasValidKit = true;
        }
      } catch (e) {
        log.error?.(`[custom] failed to read ${dirName}/kit.js: ${e.message}`);
      }
    }

    out.operators.push({ id: opId, dirName, baseIds: [...baseIds], hasKit: hasValidKit });
  }

  return out;
}

/**
 * Merge loaded custom content into a mutable data map (`server/data.js` before `deepFreeze`), leaving disk untouched.
 * @param {Record<string, any>} dataMap
 * @param {ReturnType<typeof readCustomContent>} customState
 */
export function mergeCustomIntoData(dataMap, customState) {
  if (!customState || !customState.enabled) return dataMap;

  const hasOps = Object.keys(customState.chess).length > 0;
  const hasGarrisons = Object.keys(customState.garrisons || {}).length > 0;
  const hasBands = Object.keys(customState.bands || {}).length > 0;
  const hasBench = customState.testBench.length > 0;
  if (!hasOps && !hasGarrisons && !hasBands && !hasBench) return dataMap;

  if (hasOps) {
    dataMap.chess = { ...(isObj(dataMap.chess) ? dataMap.chess : {}), ...customState.chess };
    if (isObj(dataMap.bonds)) {
      const nextBonds = { ...dataMap.bonds };
      const touched = new Set();
      for (const rec of Object.values(customState.chess)) {
        if (!isObj(rec) || rec.isGolden || rec.isDiy || !Array.isArray(rec.bonds)) continue;
        const cid = rec.chessId;
        const isVis = rec.visible !== false && !rec.isHidden;
        for (const bondId of rec.bonds) {
          const b = nextBonds[bondId];
          if (!isObj(b)) continue;
          const cur = touched.has(bondId) ? b : {
            ...b,
            members: Array.isArray(b.members) ? [...b.members] : [],
            visibleMembers: Array.isArray(b.visibleMembers) ? [...b.visibleMembers] : [],
          };
          if (!cur.members.includes(cid)) cur.members.push(cid);
          if (isVis && !cur.visibleMembers.includes(cid)) cur.visibleMembers.push(cid);
          nextBonds[bondId] = cur;
          touched.add(bondId);
        }
      }
      const sortByTier = (a, b) => {
        const ta = dataMap.chess[a]?.tier ?? 99;
        const tb = dataMap.chess[b]?.tier ?? 99;
        return (ta - tb) || (a < b ? -1 : a > b ? 1 : 0);
      };
      for (const bondId of touched) {
        nextBonds[bondId].members.sort(sortByTier);
        nextBonds[bondId].visibleMembers.sort(sortByTier);
      }
      dataMap.bonds = nextBonds;
    }
  }
  if (hasGarrisons) {
    dataMap.garrisons = { ...(isObj(dataMap.garrisons) ? dataMap.garrisons : {}), ...customState.garrisons };
  }
  if (hasBands) {
    dataMap.bands = { ...(isObj(dataMap.bands) ? dataMap.bands : {}), ...customState.bands };
    dataMap.effects = { ...(isObj(dataMap.effects) ? dataMap.effects : {}), ...customState.effects };
  }
  if (hasOps || hasBands) {
    const baseAssets = isObj(dataMap.assets) ? dataMap.assets : {};
    dataMap.assets = {
      ...baseAssets,
      chars: { ...(isObj(baseAssets.chars) ? baseAssets.chars : {}), ...customState.assets.chars },
      skills: { ...(isObj(baseAssets.skills) ? baseAssets.skills : {}), ...customState.assets.skills },
      skillsById: { ...(isObj(baseAssets.skillsById) ? baseAssets.skillsById : {}), ...customState.assets.skillsById },
      bands: { ...(isObj(baseAssets.bands) ? baseAssets.bands : {}), ...(customState.assets.bands || {}) },
    };
  }

  dataMap.customMeta = {
    enabled: true,
    rev: customState.rev,
    testBench: customState.testBench.map((x) => ({ ...x })),
    operators: customState.operators.map((o) => ({ ...o })),
    bands: Object.keys(customState.bands || {}),
  };
  return dataMap;
}

/**
 * Import validated custom `kit.js` modules on the server (cache-busted by `rev` + `mtimeMs`) and register via `setCustomKits`.
 * Any top-level runtime throw inside a `kit.js` is caught and logged; other custom kits continue loading.
 */
export async function syncServerCustomKits(customState = activeCustomState, { log = console } = {}) {
  const { setCustomKits } = await import('./sim/content/index.js');
  if (!customState || !customState.enabled) {
    setCustomKits({});
    return {};
  }
  const reg = {};
  for (const entry of Object.values(customState.kits)) {
    try {
      const url = `${pathToFileURL(entry.kitPath).href}?v=${customState.rev}-${entry.mtimeMs}`;
      // eslint-disable-next-line no-await-in-loop
      const mod = await import(url);
      const fn = mod && typeof mod.default === 'function' ? mod.default : (typeof mod.kit === 'function' ? mod.kit : null);
      if (!fn) {
        log.warn?.(`[custom] ${entry.opId}/kit.js has no default export function — using generic kit`);
        continue;
      }
      for (const bid of entry.baseIds) {
        reg[bid] = fn;
        reg[bid.replace(/_[ab]$/, '')] = fn;
      }
    } catch (e) {
      log.error?.(`[custom] failed to evaluate ${entry.opId}/kit.js — falling back to generic kit:`, e?.message || e);
    }
  }
  setCustomKits(reg);
  return reg;
}

export function setActiveCustomState(state) {
  activeCustomState = state;
  return state;
}

export function getActiveCustomState() {
  return activeCustomState;
}

/**
 * Generate the browser ESM aggregator served at `GET /custom-kits.js` (`Cache-Control: no-store`).
 * Uses dynamic `import()` inside per-operator `try/catch` so one faulty module never breaks others.
 */
export function buildBrowserCustomKitsJs(customState = activeCustomState) {
  if (!customState || !customState.enabled || Object.keys(customState.kits).length === 0) {
    return `// Generated custom kits registry (empty)\nexport const customRev = ${customState ? customState.rev : 0};\nexport default {};\n`;
  }
  const entries = Object.values(customState.kits).map((e) => ({
    opId: e.opId,
    url: `/custom-kits/${encodeURIComponent(e.opId)}.js?v=${customState.rev}-${e.mtimeMs}`,
    baseIds: e.baseIds,
  }));
  return `// Generated by server/custom.js — browser custom operator kits (rev ${customState.rev})
export const customRev = ${customState.rev};
const LIST = ${JSON.stringify(entries)};
const kits = {};
await Promise.all(LIST.map(async (item) => {
  try {
    const mod = await import(item.url);
    const fn = mod && typeof mod.default === 'function' ? mod.default : (typeof mod.kit === 'function' ? mod.kit : null);
    if (!fn) return;
    for (const bid of item.baseIds) {
      kits[bid] = fn;
      kits[bid.replace(/_[ab]$/, '')] = fn;
    }
  } catch (err) {
    console.warn('[custom-kit] failed to load ' + item.opId + ':', err && err.message ? err.message : err);
  }
}));
export default kits;
`;
}

/** Return validated ESM source for `GET /custom-kits/<opId>.js`, or null if unknown. */
export function getCustomKitSource(opId, customState = activeCustomState) {
  if (!customState || !customState.enabled || typeof opId !== 'string' || !SAFE_ID.test(opId)) return null;
  const e = Object.hasOwn(customState.kits, opId) ? customState.kits[opId] : null;
  return e ? e.source : null;
}

const LOOPBACK_ADDRS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const PROXY_HEADERS = ['cf-connecting-ip', 'x-forwarded-for', 'x-real-ip', 'forwarded', 'true-client-ip'];

/**
 * Strict local-only guard for `/api/dev/*` and `/dev/editor.html`:
 * socket must be a loopback address AND must not carry reverse-proxy forwarding headers (e.g. cloudflared tunnel).
 */
export function isLocalDevRequest(req) {
  const addr = String(req?.socket?.remoteAddress || '').trim();
  if (!LOOPBACK_ADDRS.has(addr)) return false;
  const headers = req?.headers || {};
  for (const h of PROXY_HEADERS) {
    if (headers[h] !== undefined && String(headers[h]).trim() !== '') return false;
  }
  return true;
}

// ---------------------------------------------------------------------------------------------------
// Local Dev Editor CRUD & Asset Unpack Operations
// ---------------------------------------------------------------------------------------------------

const ALLOWED_SLOTS = new Set([
  'avatar', 'avatarE2', 'portrait', 'portraitE2', 'skill',
  'idle', 'attack', 'skillAnim', 'die', 'back',
]);
const CHIBI_SLOTS = new Set(['idle', 'attack', 'skillAnim', 'die', 'back']);

function isGifBuffer(buf) {
  if (!buf || buf.length < 6) return false;
  const sig = buf.subarray(0, 6).toString('ascii');
  return sig === 'GIF87a' || sig === 'GIF89a';
}

function sniffImageExt(buf, fileName = '') {
  if (buf && buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return '.png';
  if (isGifBuffer(buf)) return '.gif';
  if (buf && buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
  if (buf && buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return '.webp';
  const ext = path.extname(String(fileName || '')).toLowerCase();
  return ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext) ? ext : '.png';
}

function readConfigFile(customDir) {
  const cfgPath = path.join(customDir, 'config.json');
  if (fs.existsSync(cfgPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (isObj(parsed)) {
        return {
          enabled: parsed.enabled !== false,
          testBench: Array.isArray(parsed.testBench) ? parsed.testBench : [],
        };
      }
    } catch { /* fallback */ }
  }
  return { enabled: true, testBench: [] };
}

async function writeConfigFile(customDir, config) {
  await fsp.mkdir(customDir, { recursive: true });
  const clean = {
    enabled: config.enabled !== false,
    testBench: Array.isArray(config.testBench) ? config.testBench : [],
  };
  await fsp.writeFile(path.join(customDir, 'config.json'), JSON.stringify(clean, null, 2) + '\n', 'utf8');
  return clean;
}

/**
 * List every custom operator folder in `customDir` (both enabled and disabled) for the visual editor.
 */
export function listCustomOperatorsForEditor(customDir = DEFAULT_CUSTOM_DIR) {
  const dir = customDir || DEFAULT_CUSTOM_DIR;
  const config = readConfigFile(dir);
  const benchMap = new Map();
  for (const item of config.testBench) {
    if (typeof item === 'string') benchMap.set(item, 1);
    else if (isObj(item) && typeof item.chessId === 'string' && item.enabled !== false) {
      benchMap.set(item.chessId, Math.max(1, Math.min(10, Math.floor(Number(item.count) || 1))));
    }
  }

  const opsRoot = path.join(dir, 'operators');
  const list = [];
  if (fs.existsSync(opsRoot)) {
    const names = fs.readdirSync(opsRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.') && SAFE_ID.test(d.name))
      .map((d) => d.name)
      .sort();
    for (const dirName of names) {
      const opDir = path.join(opsRoot, dirName);
      const jsonPath = path.join(opDir, 'operator.json');
      if (!fs.existsSync(jsonPath)) continue;
      let operator = null;
      try { operator = JSON.parse(fs.readFileSync(jsonPath, 'utf8')); } catch { continue; }
      if (!isObj(operator)) continue;
      const kitPath = path.join(opDir, 'kit.js');
      const kitSource = fs.existsSync(kitPath) ? fs.readFileSync(kitPath, 'utf8') : '';
      const id = typeof operator.id === 'string' && SAFE_ID.test(operator.id) ? operator.id : dirName;
      const chessEntries = isObj(operator.chess) ? Object.values(operator.chess) : [];
      const baseRec = chessEntries.find((c) => isObj(c) && !c.isGolden) || chessEntries[0] || null;
      const baseId = baseRec?.chessId || null;
      list.push({
        id,
        dirName,
        enabled: operator.enabled !== false,
        baseId,
        testBenchCount: baseId && benchMap.has(baseId) ? benchMap.get(baseId) : 0,
        operator,
        kitSource,
      });
    }
  }
  return { config, operators: list };
}

/**
 * Upload an image or GIF for a custom operator slot:
 *   - Chibi GIFs are unpacked immediately into a 2D-grid PNG SpriteSheet (`<slot>_sheet.png`) + frame delays metadata.
 *   - Static PNG/WebP/JPG files are saved directly under `public/custom-assets/<opId>/`.
 */
export async function saveCustomOperatorAsset({
  opId,
  slot,
  fileName = '',
  dataBase64,
  maxWidth = DEFAULT_MAX_SHEET_WIDTH,
  publicDir = path.join(ROOT, 'public'),
}) {
  if (typeof opId !== 'string' || !SAFE_ID.test(opId)) throw new Error('无效的干员 ID (仅允许字母、数字、下划线、连字符)');
  if (typeof slot !== 'string' || !ALLOWED_SLOTS.has(slot)) throw new Error(`不支持的素材槽位: ${slot}`);
  if (typeof dataBase64 !== 'string' || !dataBase64.length) throw new Error('素材内容为空');

  const cleanB64 = dataBase64.replace(/^data:[^;]+;base64,/, '');
  const buf = Buffer.from(cleanB64, 'base64');
  if (!buf.length) throw new Error('无法解码 Base64 图片数据');
  if (buf.length > 20 * 1024 * 1024) throw new Error('单个素材文件不能超过 20 MB');

  const outDir = path.join(path.resolve(publicDir), 'custom-assets', opId);
  await fsp.mkdir(outDir, { recursive: true });
  const stamp = Date.now().toString(36);

  if (isGifBuffer(buf) && CHIBI_SLOTS.has(slot)) {
    const cap = Math.max(128, Math.min(4096, Number(maxWidth) || DEFAULT_MAX_SHEET_WIDTH));
    const { pngBuffer, meta } = unpackGifBuffer(buf, { maxWidth: cap });
    const rawGifName = `${slot}.gif`;
    const sheetFileName = `${slot}_sheet.png`;
    await fsp.writeFile(path.join(outDir, rawGifName), buf);
    await fsp.writeFile(path.join(outDir, sheetFileName), pngBuffer);
    const sheetUrl = `/custom-assets/${opId}/${sheetFileName}?v=${stamp}`;
    return {
      kind: 'sheet',
      url: sheetUrl,
      slotMeta: {
        sheet: sheetUrl,
        frameW: meta.frameW,
        frameH: meta.frameH,
        cols: meta.cols,
        rows: meta.rows,
        frameCount: meta.frameCount,
        delays: meta.delays,
      },
    };
  }

  const ext = sniffImageExt(buf, fileName);
  const targetFile = `${slot}${ext}`;
  await fsp.writeFile(path.join(outDir, targetFile), buf);
  const url = `/custom-assets/${opId}/${targetFile}?v=${stamp}`;
  return {
    kind: 'image',
    url,
    slotMeta: url,
  };
}

/**
 * Validate and persist a custom operator (`operator.json`, optional `kit.js`, and `config.json` `testBench` count).
 * Refuses to write if chess records are malformed or `kitSource` has a syntax error.
 */
export async function saveCustomOperator({
  customDir = DEFAULT_CUSTOM_DIR,
  id,
  operator,
  kitSource = '',
  testBenchCount = 0,
}) {
  const dir = customDir || DEFAULT_CUSTOM_DIR;
  if (typeof id !== 'string' || !SAFE_ID.test(id)) throw new Error('干员 ID 格式不合法（仅限英文字母、数字、_ 或 -，1~64 位）');
  if (!isObj(operator) || !isObj(operator.chess)) throw new Error('缺少棋子数据 (operator.chess)');

  const entries = Object.entries(operator.chess);
  if (entries.length < 2) throw new Error('必须同时包含普通版 (_a) 和精锐金色版 (_b) 两条棋子记录');

  let baseId = null;
  for (const [cid, rec] of entries) {
    const err = validateChessRecord(cid, rec);
    if (err) throw new Error(`数值校验未通过: ${err}`);
    if (!operator.chess[rec.baseId] || operator.chess[rec.baseId].isGolden !== false) {
      throw new Error(`${cid}: baseId "${rec.baseId}" 必须指向普通版记录`);
    }
    if (!operator.chess[rec.goldenId] || operator.chess[rec.goldenId].isGolden !== true) {
      throw new Error(`${cid}: goldenId "${rec.goldenId}" 必须指向精锐金色版记录`);
    }
    if (!rec.isGolden) baseId = cid;
  }
  if (!baseId) throw new Error('未找到普通版 (isGolden: false) 棋子记录');

  const trimmedKit = typeof kitSource === 'string' ? kitSource.trim() : '';
  if (trimmedKit.length > 0) {
    const check = validateModuleSyntax(kitSource);
    if (!check.ok) throw new Error(`技能代码语法错误: ${check.error}`);
  }

  const opDir = path.join(dir, 'operators', id);
  await fsp.mkdir(opDir, { recursive: true });
  const toSave = { ...operator, id };
  await fsp.writeFile(path.join(opDir, 'operator.json'), JSON.stringify(toSave, null, 2) + '\n', 'utf8');

  const kitPath = path.join(opDir, 'kit.js');
  if (trimmedKit.length > 0) {
    await fsp.writeFile(kitPath, kitSource.endsWith('\n') ? kitSource : kitSource + '\n', 'utf8');
  } else if (fs.existsSync(kitPath)) {
    await fsp.rm(kitPath, { force: true });
  }

  // Update testBench entry in custom/config.json
  const cfg = readConfigFile(dir);
  const filtered = cfg.testBench.filter((item) => {
    const cid = typeof item === 'string' ? item : item?.chessId;
    return cid !== baseId;
  });
  const wantCount = Math.max(0, Math.min(10, Math.floor(Number(testBenchCount) || 0)));
  if (wantCount > 0) filtered.push({ chessId: baseId, count: wantCount });
  await writeConfigFile(dir, { ...cfg, enabled: true, testBench: filtered });

  return { id, baseId, hasKit: trimmedKit.length > 0, testBenchCount: wantCount };
}

/**
 * Delete a custom operator and remove it from `custom/config.json` `testBench`.
 */
export async function deleteCustomOperator({
  customDir = DEFAULT_CUSTOM_DIR,
  publicDir = path.join(ROOT, 'public'),
  id,
  deleteAssets = true,
}) {
  const dir = customDir || DEFAULT_CUSTOM_DIR;
  if (typeof id !== 'string' || !SAFE_ID.test(id)) throw new Error('干员 ID 不合法');
  const opDir = path.join(dir, 'operators', id);
  let removedIds = new Set();
  const jsonPath = path.join(opDir, 'operator.json');
  if (fs.existsSync(jsonPath)) {
    try {
      const op = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      if (isObj(op?.chess)) for (const k of Object.keys(op.chess)) removedIds.add(k);
    } catch { /* ignore */ }
  }
  await fsp.rm(opDir, { recursive: true, force: true });
  if (deleteAssets) {
    const assetDir = path.join(path.resolve(publicDir), 'custom-assets', id);
    await fsp.rm(assetDir, { recursive: true, force: true });
  }
  const cfg = readConfigFile(dir);
  const filtered = cfg.testBench.filter((item) => {
    const cid = typeof item === 'string' ? item : item?.chessId;
    return !removedIds.has(cid);
  });
  await writeConfigFile(dir, { ...cfg, testBench: filtered });
  return { id, deleted: true };
}

/** Update global `custom/config.json` (`enabled`, `testBench`). */
export async function updateCustomConfig({ customDir = DEFAULT_CUSTOM_DIR, enabled, testBench }) {
  const dir = customDir || DEFAULT_CUSTOM_DIR;
  const cur = readConfigFile(dir);
  return writeConfigFile(dir, {
    enabled: enabled !== undefined ? !!enabled : cur.enabled,
    testBench: Array.isArray(testBench) ? testBench : cur.testBench,
  });
}

/**
 * Extract official reference dictionaries (bonds, paired garrisons, sub-professions, official Spine models) from loaded
 * game data so the visual editor can populate authentic dropdowns and presets.
 */
export function buildEditorCatalog(data) {
  const raw = isObj(data) ? data : {};
  const customIds = new Set(Array.isArray(raw.customMeta?.operators) ? raw.customMeta.operators.map((o) => o.id) : []);

  const bonds = Object.values(isObj(raw.bonds) ? raw.bonds : {})
    .filter((b) => isObj(b) && typeof b.bondId === 'string')
    .sort((a, b) => ((Number(a.identifier) || 99) - (Number(b.identifier) || 99)))
    .map((b) => ({
      bondId: b.bondId,
      name: b.name || b.bondId,
      isCore: !!b.isCore,
      thresholds: Array.isArray(b.thresholds) ? b.thresholds : [],
    }));

  const garMap = isObj(raw.garrisons) ? raw.garrisons : {};
  const garrisons = [];
  for (const [gid, g] of Object.entries(garMap)) {
    if (!isObj(g) || !gid.endsWith('_a')) continue;
    const bid = gid.slice(0, -2) + '_b';
    garrisons.push({
      baseId: gid,
      goldenId: garMap[bid] ? bid : gid,
      desc: g.desc || gid,
      goldenDesc: garMap[bid]?.desc || g.desc || bid,
    });
  }
  garrisons.sort((a, b) => a.baseId.localeCompare(b.baseId));

  const subProfMap = new Map();
  const spineMap = new Map();
  const charsManifest = isObj(raw.assets?.chars) ? raw.assets.chars : {};
  for (const c of Object.values(isObj(raw.chess) ? raw.chess : {})) {
    if (!isObj(c) || c.isGolden || c.isDiy || customIds.has(c.charId)) continue;
    if (c.subProfessionId && !subProfMap.has(c.subProfessionId)) {
      subProfMap.set(c.subProfessionId, {
        profession: c.profession,
        subProfessionId: c.subProfessionId,
        subProfessionName: c.subProfessionName || c.subProfessionId,
        position: c.position || 'MELEE',
        dmgType: c.dmgType || 'phys',
        attackKind: c.attackKind || 'melee',
        projectile: c.projectile || 'none',
        canHitFly: !!c.canHitFly,
        blockCnt: c.stats?.blockCnt ?? 1,
        bat: c.stats?.bat ?? 1.2,
        cost: c.stats?.cost ?? 16,
        rangeId: c.rangeId || '1-1',
        rangeGrid: Array.isArray(c.rangeGrid) ? c.rangeGrid : [[0, 0]],
        traitDesc: c.trait?.desc || '',
        subProfIcon: c.assets?.subProfIcon || `sub_${c.subProfessionId}_icon`,
      });
    }
    if (c.charId && !spineMap.has(c.charId) && isObj(charsManifest[c.charId]?.spine?.front)) {
      spineMap.set(c.charId, {
        charId: c.charId,
        name: c.name || c.charId,
        profession: c.profession,
        subProfessionName: c.subProfessionName || '',
      });
    }
  }

  if (!subProfMap.has('corecaster')) {
    subProfMap.set('corecaster', {
      profession: 'CASTER',
      subProfessionId: 'corecaster',
      subProfessionName: '中坚术师',
      position: 'RANGED',
      dmgType: 'arts',
      attackKind: 'ranged',
      projectile: 'bolt',
      canHitFly: true,
      blockCnt: 1,
      bat: 1.6,
      cost: 18,
      rangeId: '3-1',
      rangeGrid: [[1, 0], [1, 1], [1, 2], [0, 0], [0, 1], [0, 2], [0, 3], [-1, 0], [-1, 1], [-1, 2]],
      traitDesc: '攻击造成法术伤害',
      subProfIcon: raw.assets?.prof?.sub?.corecaster ? 'sub_corecaster_icon' : 'sub_primcaster_icon',
    });
  }

  return {
    bonds,
    garrisons,
    subProfessions: [...subProfMap.values()].sort((a, b) => a.profession.localeCompare(b.profession) || a.subProfessionId.localeCompare(b.subProfessionId)),
    existingSpines: [...spineMap.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')),
  };
}
