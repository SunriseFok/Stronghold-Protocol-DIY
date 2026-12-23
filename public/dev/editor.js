// public/dev/editor.js — Local-only Visual Custom Operator Workbench for Stronghold Protocol.
// Renders with vendored Preact + htm (/vendor/*.module.js), talks to /api/dev/custom/*.

import { h, render } from 'preact';
import { useState, useEffect, useRef, useMemo } from 'preact/hooks';
import htm from 'htm';

const html = htm.bind(h);

const TARGET_SPINE_HEIGHT = 384; // Matches public/js/render/chibiSprite.js (384 / 320 = 1.20 tiles)
const UNIT_MODEL_SCALE = 1 / 320;
const UNIT_HEADROOM = 1.18;

const PROFESSIONS = [
  { id: 'PIONEER', label: '先锋 PIONEER' },
  { id: 'WARRIOR', label: '近卫 WARRIOR' },
  { id: 'TANK', label: '重装 TANK' },
  { id: 'SNIPER', label: '狙击 SNIPER' },
  { id: 'CASTER', label: '术师 CASTER' },
  { id: 'MEDIC', label: '医疗 MEDIC' },
  { id: 'SUPPORT', label: '辅助 SUPPORT' },
  { id: 'SPECIAL', label: '特种 SPECIAL' },
];

const TIER_PRICE = { 1: 2, 2: 3, 3: 3, 4: 3, 5: 4, 6: 4 };

const RANGE_PRESETS = [
  { name: '自身1格 (重装)', id: '0-1', grid: [[0, 0]] },
  { name: '身前1格 (先锋/近卫)', id: '1-1', grid: [[0, 0], [0, 1]] },
  { name: '领主远卫格', id: '2-3', grid: [[1, 0], [1, 1], [0, 0], [0, 1], [0, 2], [-1, 0], [-1, 1]] },
  { name: '周围九宫格', id: 'x-4', grid: [[1, -1], [1, 0], [1, 1], [0, -1], [0, 0], [0, 1], [-1, -1], [-1, 0], [-1, 1]] },
  { name: '中坚术师 (3×4锥形)', id: '3-1', grid: [[1, 0], [1, 1], [1, 2], [0, 0], [0, 1], [0, 2], [0, 3], [-1, 0], [-1, 1], [-1, 2]] },
  { name: '速射狙击/单奶 (3×4)', id: '3-3', grid: [[1, 0], [1, 1], [1, 2], [1, 3], [0, 0], [0, 1], [0, 2], [0, 3], [-1, 0], [-1, 1], [-1, 2], [-1, 3]] },
  { name: '神射手/炮手 (3×5)', id: '3-8', grid: [[1, 0], [1, 1], [1, 2], [1, 3], [0, 0], [0, 1], [0, 2], [0, 3], [0, 4], [-1, 0], [-1, 1], [-1, 2], [-1, 3]] },
];

const SKILL_TEMPLATES = [
  {
    key: 'burst_single',
    name: '🗡️ 模板1：单体高伤破甲强力击',
    bbA: { atk_scale: 2.4, stun: 1.5, def_down: -0.25, debuff_dur: 5 },
    bbB: { atk_scale: 3.2, stun: 2.2, def_down: -0.35, debuff_dur: 6 },
    descA: '下次攻击造成相当于攻击力240%的伤害，使目标晕眩1.5秒并在5秒内防御力-25%',
    descB: '下次攻击造成相当于攻击力320%的伤害，使目标晕眩2.2秒并在6秒内防御力-35%',
    skillType: 'AUTO',
    spType: 'INCREASE_WHEN_ATTACK',
    durationA: 0,
    durationB: 0,
    spCostA: 4,
    spCostB: 3,
    initSpA: 0,
    initSpB: 1,
    code: `// 模板 1：单体高伤强力击 + 眩晕与破甲减益
export default function customBurstKit(bb, chess, def) {
  const atkScale = Number(bb.atk_scale) || 2.4;
  const stunSec = Number(bb.stun) || 1.5;
  const defPct = Number(bb.def_down) || -0.25;
  const debuffDur = Number(bb.debuff_dur) || 5;
  const talentAspd = Number(chess?.talents?.[0]?.bb?.attack_speed) || 0;

  return {
    skill: {
      kind: 'instant',
      attack: {
        atkScale,
        onHit({ battle, unit, target }) {
          if (!target || target.side !== 'enemy') return;
          battle.fx('crit', { id: unit.id, x: target.x, y: target.y });
          if (stunSec > 0) battle.applyStatus(target, 'stun', stunSec, unit);
          battle.addBuff(target, {
            key: \`custom:shred:\${unit.id}\`,
            duration: debuffDur,
            mods: { defPct },
            source: unit,
          });
        },
      },
    },
    talents: [{
      install(battle, unit) {
        if (talentAspd) battle.addBuff(unit, { key: 'custom:talent:aspd', mods: { aspd: talentAspd }, persist: true, allowDead: true });
      },
    }],
  };
}
`,
  },
  {
    key: 'aoe_arts',
    name: '✨ 模板2：持续范围法伤星爆',
    bbA: { atk: 0.5, attack_speed: 30, splash_scale: 0.65, splash_radius: 1.15 },
    bbB: { atk: 0.85, attack_speed: 45, splash_scale: 0.9, splash_radius: 1.25 },
    descA: '攻击力+50%，攻击速度+30，每次攻击命中时对目标周围1.15格内所有敌人额外造成65%攻击力的法术伤害',
    descB: '攻击力+85%，攻击速度+45，每次攻击命中时对目标周围1.25格内所有敌人额外造成90%攻击力的法术伤害',
    skillType: 'MANUAL',
    spType: 'INCREASE_WITH_TIME',
    durationA: 15,
    durationB: 16,
    spCostA: 20,
    spCostB: 18,
    initSpA: 10,
    initSpB: 12,
    code: `// 模板 2：持续增益 + 每次命中触发范围法术溅射
export default function customAoeCasterKit(bb, chess, def) {
  const atkBonus = Number(bb.atk) || 0.5;
  const aspdBonus = Number(bb.attack_speed) || 30;
  const splashScale = Number(bb.splash_scale) || 0.65;
  const splashRadius = Number(bb.splash_radius) || 1.15;
  const talentAspd = Number(chess?.talents?.[0]?.bb?.attack_speed) || 0;

  return {
    skill: {
      kind: 'duration',
      duration: def.skill?.duration || 15,
      mods: { atkPct: atkBonus, aspd: aspdBonus },
      onHit({ battle, unit, target }) {
        if (!target || target.side !== 'enemy') return;
        const dmg = unit.s.atk * splashScale;
        battle.fx('aoe', { x: target.x, y: target.y, radius: splashRadius, id: unit.id, skill: def.skill?.id });
        for (const foe of battle.foesInRadius(target.x, target.y, splashRadius)) {
          if (foe.s.flags.untargetable) continue;
          battle.dealDamage(unit, foe, { amount: dmg, type: 'arts', isSkill: true, tags: ['aoe'] });
        }
      },
    },
    talents: [{
      install(battle, unit) {
        if (talentAspd) battle.addBuff(unit, { key: 'custom:talent:aspd', mods: { aspd: talentAspd }, persist: true, allowDead: true });
      },
    }],
  };
}
`,
  },
  {
    key: 'heal_aura',
    name: '💚 模板3：范围治疗与友军激励光环',
    bbA: { heal_ratio: 0.45, ally_atk: 0.2, ally_aspd: 20, radius: 2.2 },
    bbB: { heal_ratio: 0.65, ally_atk: 0.35, ally_aspd: 35, radius: 2.5 },
    descA: '技能期间每秒为周围2.2格内友方单位恢复相当于45%攻击力的生命，并使其攻击力+20%、攻速+20',
    descB: '技能期间每秒为周围2.5格内友方单位恢复相当于65%攻击力的生命，并使其攻击力+35%、攻速+35',
    skillType: 'MANUAL',
    spType: 'INCREASE_WITH_TIME',
    durationA: 14,
    durationB: 16,
    spCostA: 22,
    spCostB: 20,
    initSpA: 10,
    initSpB: 12,
    code: `// 模板 3：持续范围治疗 + 周围友军攻速与攻击力光环
export default function customSupportHealKit(bb, chess, def) {
  const healRatio = Number(bb.heal_ratio) || 0.45;
  const allyAtk = Number(bb.ally_atk) || 0.2;
  const allyAspd = Number(bb.ally_aspd) || 20;
  const radius = Number(bb.radius) || 2.2;

  return {
    skill: {
      kind: 'duration',
      duration: def.skill?.duration || 14,
      trigger: 'SP_FULL',
      onStart({ battle, unit }) {
        unit.mem._pulseAcc = 1; // 开启瞬间立即触发第 1 次脉动
        battle.fx('heal', { id: unit.id, x: unit.x, y: unit.y });
      },
      onTick({ battle, unit, dt }) {
        unit.mem._pulseAcc = (unit.mem._pulseAcc || 0) + dt;
        if (unit.mem._pulseAcc < 1.0) return;
        unit.mem._pulseAcc -= 1.0;
        const healAmt = unit.s.atk * healRatio;
        for (const ally of battle.alliesInRadius(unit.x, unit.y, radius, unit)) {
          if (ally.hp < ally.s.maxHp) battle.heal(unit, ally, healAmt, { isSkill: true });
          battle.addBuff(ally, {
            key: \`custom:aura:\${unit.id}\`,
            duration: 1.2,
            mods: { atkPct: allyAtk, aspd: allyAspd },
            source: unit,
          });
        }
      },
    },
  };
}
`,
  },
  {
    key: 'shield_counter',
    name: '🛡️ 模板4：生命护盾与受击法术反震',
    bbA: { def: 0.6, shield_ratio: 0.5, counter_scale: 0.9 },
    bbB: { def: 0.9, shield_ratio: 0.8, counter_scale: 1.35 },
    descA: '防御力+60%，开启时获得50%最大生命值的屏障；技能期间受到攻击时对周围敌人造成90%攻击力的法术反伤',
    descB: '防御力+90%，开启时获得80%最大生命值的屏障；技能期间受到攻击时对周围敌人造成135%攻击力的法术反伤',
    skillType: 'MANUAL',
    spType: 'INCREASE_WITH_TIME',
    durationA: 18,
    durationB: 20,
    spCostA: 26,
    spCostB: 22,
    initSpA: 10,
    initSpB: 12,
    code: `// 模板 4：重装护盾 + 技能期间受击反震周围敌人
export default function customShieldCounterKit(bb, chess, def) {
  const defBonus = Number(bb.def) || 0.6;
  const shieldRatio = Number(bb.shield_ratio) || 0.5;
  const counterScale = Number(bb.counter_scale) || 0.9;

  return {
    skill: {
      kind: 'duration',
      duration: def.skill?.duration || 18,
      trigger: 'TAKE_DAMAGE',
      mods: { defPct: defBonus, taunt: 1 },
      onStart({ battle, unit }) {
        const shieldHp = Math.round(unit.s.maxHp * shieldRatio);
        if (typeof battle.addShield === 'function') {
          battle.addShield(unit, { key: \`custom:shield:\${unit.id}\`, amount: shieldHp, duration: def.skill?.duration || 18, source: unit });
        }
        battle.fx('shield', { id: unit.id, x: unit.x, y: unit.y });
      },
    },
    install(battle, unit) {
      battle.on('damaged', (ctx) => {
        if (ctx.target !== unit || !unit.alive || !unit.skill?.active) return;
        if (!ctx.source || ctx.source.side !== 'enemy') return;
        if (battle.time - (unit.mem._lastCounterAt ?? -9) < 0.45) return;
        unit.mem._lastCounterAt = battle.time;
        const dmg = unit.s.atk * counterScale;
        battle.fx('counter', { id: unit.id, x: unit.x, y: unit.y });
        for (const foe of battle.foesInRadius(unit.x, unit.y, 1.35)) {
          battle.dealDamage(unit, foe, { amount: dmg, type: 'arts', isSkill: true, tags: ['counter'] });
        }
      }, { owner: unit });
    },
  };
}
`,
  },
];

// ---------------------------------------------------------------------------------------------------
// Helpers: Draft <-> operator.json conversion
// ---------------------------------------------------------------------------------------------------

function safeParseJson(str, fallback = {}) {
  try {
    const v = JSON.parse(str);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

function scaleGoldenStats(statsA) {
  return {
    ...statsA,
    maxHp: Math.max(1, Math.round((Number(statsA.maxHp) || 1000) * 1.3)),
    atk: Math.max(1, Math.round((Number(statsA.atk) || 300) * 1.3)),
    def: Math.max(0, Math.round((Number(statsA.def) || 100) * 1.25)),
    res: Math.min(95, Math.round((Number(statsA.res) || 0) + 5)),
  };
}

function createBlankDraft(seedNum = 1) {
  const slug = `oc_${seedNum}`;
  const statsA = {
    maxHp: 1350, atk: 510, def: 130, res: 15, cost: 18, blockCnt: 1,
    bat: 1.6, aspd: 100, respawnTime: 70, spRecovery: 1, hpRecoveryPerSec: 0,
    moveSpeed: 1, tauntLevel: 0, massLevel: 0, deployLimit: 1, deckStack: 0,
  };
  const tpl = SKILL_TEMPLATES[1];
  return {
    isNew: true,
    id: `char_custom_${slug}`,
    baseId: `chess_custom_${slug}_a`,
    goldenId: `chess_custom_${slug}_b`,
    enabled: true,
    testBenchCount: 1,
    name: `新干员${seedNum}`,
    appellation: `CustomOp${seedNum}`,
    rarity: 5,
    tier: 1,
    price: 2,
    sellPrice: 1,
    upgradeNum: 3,
    profession: 'CASTER',
    subProfessionId: 'corecaster',
    subProfessionName: '中坚术师',
    subProfIcon: 'sub_corecaster_icon',
    position: 'RANGED',
    dmgType: 'arts',
    attackKind: 'ranged',
    projectile: 'bolt',
    canHitFly: true,
    bonds: ['lateranoShip', 'swiftShip'],
    garrisonBaseId: 'garrison_25_a',
    autoScaleGolden: true,
    statsA,
    statsB: scaleGoldenStats(statsA),
    immunities: { stun: false, silence: false, sleep: false, frozen: false, levitate: false },
    rangeId: '3-1',
    rangeGrid: [[1, 0], [1, 1], [1, 2], [0, 0], [0, 1], [0, 2], [0, 3], [-1, 0], [-1, 1], [-1, 2]],
    traitDesc: '攻击造成法术伤害',
    talentName: '战术专注',
    talentDescA: '部署后攻击速度+12',
    talentDescB: '部署后攻击速度+20',
    talentBbAText: JSON.stringify({ attack_speed: 12 }),
    talentBbBText: JSON.stringify({ attack_speed: 20 }),
    skillId: `skchr_custom_${slug}_1`,
    skillName: '星辉脉冲',
    skillType: tpl.skillType,
    durationType: 'NONE',
    spType: tpl.spType,
    triggerRule: 'DEFAULT',
    durationA: tpl.durationA,
    durationB: tpl.durationB,
    spCostA: tpl.spCostA,
    spCostB: tpl.spCostB,
    initSpA: tpl.initSpA,
    initSpB: tpl.initSpB,
    skillDescA: tpl.descA,
    skillDescB: tpl.descB,
    skillBbAText: JSON.stringify(tpl.bbA, null, 2),
    skillBbBText: JSON.stringify(tpl.bbB, null, 2),
    useCustomKit: true,
    kitSource: tpl.code,
    // Art & Chibi
    avatarUrl: '/custom-assets/char_custom_demo/avatar.png',
    avatarE2Url: '',
    portraitUrl: '/custom-assets/char_custom_demo/portrait.png',
    portraitE2Url: '',
    skillIconUrl: '/custom-assets/char_custom_demo/skill.png',
    chibiMode: 'sprite', // 'sprite' | 'spine'
    borrowedSpineId: 'char_306_leizi',
    chibiScale: 1.0,
    chibiOffsetX: 0,
    chibiOffsetY: 0,
    chibiSlots: {
      idle: {
        sheet: '/custom-assets/char_custom_demo/idle_sheet.png',
        frameW: 96,
        frameH: 112,
        cols: 3,
        rows: 2,
        frameCount: 6,
        delays: [120, 120, 120, 120, 120, 120],
      },
      attack: null,
      skill: null,
      die: null,
      back: null,
    },
  };
}

function recordToDraft(entry) {
  const op = entry.operator || {};
  const chessValues = Object.values(op.chess || {});
  const recA = chessValues.find((c) => c && !c.isGolden) || chessValues[0] || {};
  const recB = chessValues.find((c) => c && c.isGolden) || recA;
  const charArt = op.assets?.char || {};
  const chibi = charArt.chibi || null;
  const skillId = recA.skill?.skillId || `skchr_${entry.id}_1`;
  const skillIconKey = recA.assets?.skillIcon || recA.skill?.iconId || skillId;
  const skillIconUrl = op.assets?.skills?.[skillIconKey] || op.assets?.skills?.[skillId] || '';

  const borrowedSpine = !chibi && recA.assets?.spine && recA.assets.spine !== entry.id ? recA.assets.spine : 'char_306_leizi';

  return {
    isNew: false,
    id: entry.id,
    baseId: recA.chessId || `chess_${entry.id}_a`,
    goldenId: recB.chessId || `chess_${entry.id}_b`,
    enabled: entry.enabled !== false,
    testBenchCount: entry.testBenchCount || 0,
    name: recA.name || entry.id,
    appellation: recA.appellation || '',
    rarity: recA.rarity ?? 5,
    tier: recA.tier ?? 1,
    price: recA.price ?? (TIER_PRICE[recA.tier] || 2),
    sellPrice: recA.sellPrice ?? 1,
    upgradeNum: recA.upgradeNum ?? 3,
    profession: recA.profession || 'CASTER',
    subProfessionId: recA.subProfessionId || 'corecaster',
    subProfessionName: recA.subProfessionName || '中坚术师',
    subProfIcon: recA.assets?.subProfIcon || `sub_${recA.subProfessionId || 'corecaster'}_icon`,
    position: recA.position || 'RANGED',
    dmgType: recA.dmgType || 'arts',
    attackKind: recA.attackKind || 'ranged',
    projectile: recA.projectile || 'bolt',
    canHitFly: !!recA.canHitFly,
    bonds: Array.isArray(recA.bonds) ? [...recA.bonds] : [],
    garrisonBaseId: recA.garrisonIds?.[0] || '',
    autoScaleGolden: false,
    statsA: { ...recA.stats },
    statsB: { ...(recB.stats || scaleGoldenStats(recA.stats || {})) },
    immunities: { stun: false, silence: false, sleep: false, frozen: false, levitate: false, ...(recA.immunities || {}) },
    rangeId: recA.rangeId || 'custom',
    rangeGrid: Array.isArray(recA.rangeGrid) ? recA.rangeGrid.map((p) => [p[0], p[1]]) : [[0, 0]],
    traitDesc: recA.trait?.desc || '',
    talentName: recA.talents?.[0]?.name || '',
    talentDescA: recA.talents?.[0]?.desc || '',
    talentDescB: recB.talents?.[0]?.desc || recA.talents?.[0]?.desc || '',
    talentBbAText: JSON.stringify(recA.talents?.[0]?.bb || {}),
    talentBbBText: JSON.stringify(recB.talents?.[0]?.bb || recA.talents?.[0]?.bb || {}),
    skillId,
    skillName: recA.skill?.name || '自定义技能',
    skillType: recA.skill?.skillType || 'MANUAL',
    durationType: recA.skill?.durationType || 'NONE',
    spType: recA.skill?.spType || 'INCREASE_WITH_TIME',
    triggerRule: recA.skill?.trigger?.rule || 'DEFAULT',
    durationA: recA.skill?.duration ?? 15,
    durationB: recB.skill?.duration ?? recA.skill?.duration ?? 15,
    spCostA: recA.skill?.spCost ?? 20,
    spCostB: recB.skill?.spCost ?? 18,
    initSpA: recA.skill?.initSp ?? 8,
    initSpB: recB.skill?.initSp ?? 10,
    skillDescA: recA.skill?.desc || '',
    skillDescB: recB.skill?.desc || recA.skill?.desc || '',
    skillBbAText: JSON.stringify(recA.skill?.bb || {}, null, 2),
    skillBbBText: JSON.stringify(recB.skill?.bb || recA.skill?.bb || {}, null, 2),
    useCustomKit: !!(entry.kitSource && entry.kitSource.trim()),
    kitSource: entry.kitSource || '',
    avatarUrl: charArt.avatar || '',
    avatarE2Url: charArt.avatarE2 && charArt.avatarE2 !== charArt.avatar ? charArt.avatarE2 : '',
    portraitUrl: charArt.portrait || '',
    portraitE2Url: charArt.portraitE2 && charArt.portraitE2 !== charArt.portrait ? charArt.portraitE2 : '',
    skillIconUrl,
    chibiMode: chibi ? 'sprite' : 'spine',
    borrowedSpineId: borrowedSpine,
    chibiScale: typeof chibi?.scale === 'number' ? chibi.scale : 1.0,
    chibiOffsetX: typeof chibi?.offsetX === 'number' ? chibi.offsetX : 0,
    chibiOffsetY: typeof chibi?.offsetY === 'number' ? chibi.offsetY : 0,
    chibiSlots: {
      idle: chibi?.idle ?? null,
      attack: chibi?.attack ?? null,
      skill: chibi?.skill ?? null,
      die: chibi?.die ?? null,
      back: chibi?.back ?? null,
    },
  };
}

function draftToOperatorPayload(d, catalog) {
  const id = d.id.trim();
  const baseId = d.isNew ? `chess_${id.replace(/^char_/, '')}_a` : d.baseId;
  const goldenId = d.isNew ? `chess_${id.replace(/^char_/, '')}_b` : d.goldenId;
  const skillId = d.isNew ? `skchr_${id.replace(/^char_/, '')}_1` : d.skillId;

  const statsA = {};
  const statsB = {};
  const rawB = d.autoScaleGolden ? scaleGoldenStats(d.statsA) : d.statsB;
  const statKeys = [
    'maxHp', 'atk', 'def', 'res', 'cost', 'blockCnt', 'bat', 'aspd',
    'respawnTime', 'spRecovery', 'hpRecoveryPerSec', 'moveSpeed',
    'tauntLevel', 'massLevel', 'deployLimit', 'deckStack',
  ];
  for (const k of statKeys) {
    statsA[k] = Number(d.statsA[k]) || 0;
    statsB[k] = Number(rawB[k]) || 0;
  }
  statsA.moveSpeed = statsA.moveSpeed || 1;
  statsB.moveSpeed = statsB.moveSpeed || 1;
  statsA.deployLimit = statsA.deployLimit || 1;
  statsB.deployLimit = statsB.deployLimit || 1;

  const garPair = catalog?.garrisons?.find((g) => g.baseId === d.garrisonBaseId);
  const garA = d.garrisonBaseId ? [d.garrisonBaseId] : [];
  const garB = d.garrisonBaseId ? [garPair ? garPair.goldenId : d.garrisonBaseId.replace(/_a$/, '_b')] : [];

  const bbA = safeParseJson(d.skillBbAText, {});
  const bbB = safeParseJson(d.skillBbBText, bbA);
  const talBbA = safeParseJson(d.talentBbAText, {});
  const talBbB = safeParseJson(d.talentBbBText, talBbA);

  const makeSkill = (level, desc, dur, spCost, initSp, bb) => ({
    skillId,
    iconId: skillId,
    name: d.skillName || '自定义技能',
    level,
    desc: desc || '自定义技能效果',
    descRaw: desc || '自定义技能效果',
    skillType: d.skillType,
    durationType: d.durationType,
    duration: Number(dur) || 0,
    spType: d.spType,
    spCost: Math.max(0, Number(spCost) || 0),
    initSp: Math.max(0, Number(initSp) || 0),
    maxChargeTime: 1,
    increment: 1,
    bb,
    bbStr: {},
    rangeId: null,
    rangeGrid: null,
    prefabId: skillId,
    trigger: { rule: d.triggerRule || 'DEFAULT', rawRule: d.triggerRule || 'DEFAULT', customRangeGrid: null },
    index: 0,
    overrideTokenKey: null,
    isDefault: true,
  });

  const skillA = makeSkill(4, d.skillDescA, d.durationA, d.spCostA, d.initSpA, bbA);
  const skillB = makeSkill(7, d.skillDescB || d.skillDescA, d.durationB, d.spCostB, d.initSpB, bbB);

  const talentsA = d.talentName.trim() ? [{
    index: 0,
    name: d.talentName.trim(),
    desc: d.talentDescA || '',
    descRaw: d.talentDescA || '',
    bb: talBbA,
    bbStr: {},
    rangeGrid: null,
    tokenKey: null,
    hidden: false,
    fromModule: false,
  }] : [];

  const talentsB = d.talentName.trim() ? [{
    index: 0,
    name: d.talentName.trim(),
    desc: d.talentDescB || d.talentDescA || '',
    descRaw: d.talentDescB || d.talentDescA || '',
    bb: talBbB,
    bbStr: {},
    rangeGrid: null,
    tokenKey: null,
    hidden: false,
    fromModule: false,
  }] : [];

  const spineId = d.chibiMode === 'spine' ? (d.borrowedSpineId || id) : id;
  const tier = Math.max(1, Math.min(6, Number(d.tier) || 1));
  const price = Math.max(1, Number(d.price) || TIER_PRICE[tier] || 2);
  const sellPrice = Math.max(0, Number(d.sellPrice) ?? 1);
  const rangeGrid = d.rangeGrid.length ? d.rangeGrid : [[0, 0]];

  const common = {
    baseId,
    goldenId,
    tier,
    isHidden: false,
    isDiy: false,
    visible: true,
    chessType: 'PRESET',
    shopSortId: 900,
    charId: id,
    name: d.name.trim() || id,
    appellation: d.appellation.trim() || id,
    rarity: Math.max(1, Math.min(6, Number(d.rarity) || 5)),
    profession: d.profession,
    subProfessionId: d.subProfessionId,
    subProfessionName: d.subProfessionName,
    position: d.position,
    nationId: 'rhodes',
    bonds: d.bonds.length ? d.bonds : ['lateranoShip'],
    price,
    sellPrice,
    immunities: { ...d.immunities },
    rangeId: d.rangeId || 'custom',
    rangeGrid,
    dmgType: d.dmgType,
    attackKind: d.attackKind,
    projectile: d.projectile,
    canHitFly: !!d.canHitFly,
    targetPriority: null,
    trait: { desc: d.traitDesc || '', descRaw: d.traitDesc || '', bb: {}, bbStr: {}, rangeGrid: null },
    tokens: [],
    module: { id: null, name: null, type: null, level: 0, active: false },
  };

  const chessA = {
    ...common,
    chessId: baseId,
    isGolden: false,
    identifier: 9000,
    garrisonIds: garA,
    upgradeNum: Math.max(2, Math.min(5, Number(d.upgradeNum) || 3)),
    upgradeChessId: goldenId,
    status: { phase: 1, level: 55, skillLevel: 4, equipLevel: 0 },
    stats: statsA,
    skill: skillA,
    talents: talentsA,
    assets: {
      avatar: id,
      portrait: `${id}_1`,
      spine: spineId,
      skillIcon: skillId,
      subProfIcon: d.subProfIcon || `sub_${d.subProfessionId}_icon`,
    },
    skills: [skillA],
  };

  const chessB = {
    ...common,
    chessId: goldenId,
    isGolden: true,
    identifier: 9500,
    garrisonIds: garB,
    upgradeNum: 0,
    upgradeChessId: null,
    status: { phase: 2, level: 50, skillLevel: 7, equipLevel: 0 },
    stats: statsB,
    skill: skillB,
    talents: talentsB,
    assets: {
      avatar: `${id}_2`,
      portrait: `${id}_2`,
      spine: spineId,
      skillIcon: skillId,
      subProfIcon: d.subProfIcon || `sub_${d.subProfessionId}_icon`,
    },
    skills: [skillB],
    statsBase: { ...statsB },
    traitBase: { ...common.trait },
    talentsBase: talentsB,
    modules: [],
  };

  const charAssets = {
    avatar: d.avatarUrl || '/custom-assets/char_custom_demo/avatar.png',
    avatarE2: d.avatarE2Url || d.avatarUrl || '/custom-assets/char_custom_demo/avatar.png',
    portrait: d.portraitUrl || d.avatarUrl || '/custom-assets/char_custom_demo/portrait.png',
    portraitE2: d.portraitE2Url || d.portraitUrl || d.avatarUrl || '/custom-assets/char_custom_demo/portrait.png',
  };

  if (d.chibiMode === 'sprite' && d.chibiSlots.idle) {
    const chibi = {
      scale: Number(d.chibiScale) || 1,
      offsetX: Number(d.chibiOffsetX) || 0,
      offsetY: Number(d.chibiOffsetY) || 0,
      idle: d.chibiSlots.idle,
    };
    for (const k of ['attack', 'skill', 'die', 'back']) {
      if (d.chibiSlots[k]) chibi[k] = d.chibiSlots[k];
    }
    charAssets.chibi = chibi;
  }

  const skillsAssets = {};
  if (d.skillIconUrl) skillsAssets[skillId] = d.skillIconUrl;

  return {
    id,
    operator: {
      id,
      enabled: !!d.enabled,
      chess: {
        [baseId]: chessA,
        [goldenId]: chessB,
      },
      assets: {
        char: charAssets,
        skills: skillsAssets,
      },
    },
    kitSource: d.useCustomKit ? d.kitSource : '',
    testBenchCount: Number(d.testBenchCount) || 0,
  };
}

function buildAiSkillPrompt(d) {
  return `我正在为《明日方舟·卫戍协议》(Stronghold-Protocol) 编写自定义干员的 ESM 技能脚本 kit.js。
干员信息：
- 名称：${d.name} (${d.id}) | 职业：${d.profession} / ${d.subProfessionName} (${d.position}, 伤害类型: ${d.dmgType})
- 技能名：${d.skillName} (${d.skillType}, 回复: ${d.spType}, 持续: ${d.durationA}s / 精二 ${d.durationB}s, 消耗: ${d.spCostA}/${d.spCostB})
- 技能描述（精一）：${d.skillDescA}
- 技能描述（精二）：${d.skillDescB}
- 普通版技能黑板 bb：${d.skillBbAText}
- 精二版技能黑板 bb：${d.skillBbBText}
- 天赋：${d.talentName} — ${d.talentDescA} (bb: ${d.talentBbAText})

请输出一个纯 ES Module (无任何外部依赖，不要 import Node 模块)，默认导出函数：
\`export default function kit(bb, chess, def) { return { skill: { ... }, talents: [...], install(battle, unit) {} }; }\`

引擎核心 API 规范（前后端同构运行）：
1. SkillSpec 字段：
   - kind: 'duration' | 'ammo' | 'instant' | 'charges' | 'passive' | 'toggle'
   - duration: 秒数, ammo: 弹药数, trigger: 'DEFAULT' | 'SKILL_RANGE' | 'TAKE_DAMAGE' | 'SP_FULL' | 'SEARCH'
   - mods: { atkPct, defPct, hpPct, aspd, batPct, resFlat, blockCnt, taunt, dmgDealtMul, dmgTakenMul, hpRegen, spRecoveryFlat }
   - targeting: { maxTargets, allInRange, rangeExtend, rangeGrid }
   - attack: { dmgType: 'phys'|'arts'|'true', atkScale, hits, splashRadius, splashScale, onHit({ battle, unit, target, dealt }) }
   - 生命周期回调：onStart(ctx), onEnd(ctx), onAttack(ctx), onHit(ctx), onTick(ctx) —— ctx = { battle, unit, skill, bb, target, dt }
2. Battle 常用方法：
   - battle.dealDamage(unit, target, { amount, type: 'phys'|'arts'|'true', isSkill: true, tags: [] })
   - battle.heal(unit, ally, amount, { isSkill: true })
   - battle.applyStatus(target, 'stun'|'cold'|'freeze'|'sluggish'|'sleep'|'silence'|'fragile', seconds, unit)
   - battle.addBuff(targetUnit, { key, duration, mods: { atkPct, defPct, aspd, ... }, persist, source: unit })
   - battle.foesInRadius(x, y, radius) / battle.alliesInRadius(x, y, radius, unit)
   - battle.fx('aoe'|'heal'|'crit'|'shield'|'counter'|'zone', { x, y, radius, id: unit.id })
   - battle.on('hit'|'damaged'|'attack'|'kill'|'deploy'|'tick', (ctx) => ..., { owner: unit })

请直接给出完整的 kit.js 代码：`;
}

// ---------------------------------------------------------------------------------------------------
// 60fps Isometric Tile Alignment Preview Canvas Component
// ---------------------------------------------------------------------------------------------------

function normalizePreviewSlot(slot) {
  if (!slot) return null;
  if (typeof slot === 'string') return { url: slot, isSheet: false, frameW: 0, frameH: 0, cols: 1, frameCount: 1, delays: [100] };
  const url = slot.sheet || slot.url;
  if (!url) return null;
  const frameCount = Math.max(1, Number(slot.frameCount) || 1);
  const frameW = Number(slot.frameW) || 0;
  const frameH = Number(slot.frameH) || 0;
  const isSheet = !!(slot.sheet && frameCount > 1 && frameW > 0 && frameH > 0);
  return {
    url,
    isSheet,
    frameW,
    frameH,
    cols: Math.max(1, Number(slot.cols) || frameCount),
    frameCount: isSheet ? frameCount : 1,
    delays: Array.isArray(slot.delays) && slot.delays.length ? slot.delays : [100],
  };
}

function ChibiPreviewCanvas({ draft, setDraft }) {
  const canvasRef = useRef(null);
  const [poseMode, setPoseMode] = useState('idle'); // 'idle' | 'attack' | 'skill' | 'die' | 'back'
  const [flipLeft, setFlipLeft] = useState(false);
  const [showGolden, setShowGolden] = useState(false);
  const stateRef = useRef({
    imgCache: new Map(),
    frameIdx: 0,
    frameAcc: 0,
    clock: 0,
    attackCycle: 0,
    dieT: 0,
    dragging: false,
    dragStart: { x: 0, y: 0, ox: 0, oy: 0 },
  });

  const liveRef = useRef({ draft, poseMode, flipLeft, showGolden });
  liveRef.current = { draft, poseMode, flipLeft, showGolden };

  useEffect(() => {
    stateRef.current.frameIdx = 0;
    stateRef.current.frameAcc = 0;
    stateRef.current.dieT = 0;
    stateRef.current.attackCycle = 0;
  }, [poseMode, draft.chibiSlots]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    let rafId = 0;
    let lastTs = performance.now();

    const getImage = (url) => {
      if (!url) return null;
      const cache = stateRef.current.imgCache;
      if (cache.has(url)) return cache.get(url);
      const entry = { img: new Image(), ready: false };
      entry.img.onload = () => { entry.ready = true; };
      entry.img.src = url;
      cache.set(url, entry);
      return entry;
    };

    const draw = (now) => {
      rafId = requestAnimationFrame(draw);
      const dt = Math.min(0.1, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;
      const st = stateRef.current;
      st.clock += dt;

      const { draft: d, poseMode: mode, flipLeft: flip, showGolden: golden } = liveRef.current;
      const dpr = window.devicePixelRatio || 1;
      const cw = canvas.clientWidth || 376;
      const ch = canvas.clientHeight || 270;
      if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
        canvas.width = Math.round(cw * dpr);
        canvas.height = Math.round(ch * dpr);
      }
      const ctx = canvas.getContext('2d');
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, cw, ch);

      // Tile center & authentic px-per-tile scale (s = 88 px/tile, matching in-game camera!)
      const s = 88;
      const cx = cw * 0.5;
      const cy = ch * 0.73;
      const tw = s * 1.12;
      const th = s * 0.66;

      // 1. Draw Isometric Platform Tile (High ground for RANGED, road/floor for MELEE)
      const isHigh = d.position === 'RANGED';
      const depth = isHigh ? 16 : 7;
      ctx.beginPath();
      ctx.moveTo(cx, cy - th * 0.5);
      ctx.lineTo(cx + tw * 0.5, cy);
      ctx.lineTo(cx, cy + th * 0.5);
      ctx.lineTo(cx - tw * 0.5, cy);
      ctx.closePath();
      ctx.fillStyle = isHigh ? '#23322e' : '#1b2422';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = 'rgba(78, 216, 175, 0.55)';
      ctx.stroke();

      // Front 3D bevels of tile
      ctx.beginPath();
      ctx.moveTo(cx - tw * 0.5, cy);
      ctx.lineTo(cx, cy + th * 0.5);
      ctx.lineTo(cx, cy + th * 0.5 + depth);
      ctx.lineTo(cx - tw * 0.5, cy + depth);
      ctx.closePath();
      ctx.fillStyle = '#121a18';
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(cx + tw * 0.5, cy);
      ctx.lineTo(cx, cy + th * 0.5);
      ctx.lineTo(cx, cy + th * 0.5 + depth);
      ctx.lineTo(cx + tw * 0.5, cy + depth);
      ctx.closePath();
      ctx.fillStyle = '#0d1312';
      ctx.fill();

      // Subtle feet alignment crosshair at exact (cx, cy)
      ctx.strokeStyle = 'rgba(78, 216, 175, 0.28)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx - 22, cy); ctx.lineTo(cx + 22, cy);
      ctx.moveTo(cx, cy - 12); ctx.lineTo(cx, cy + 12);
      ctx.stroke();

      // Facing orange chevron on the ground
      const dirSign = flip ? -1 : 1;
      const chevX = cx + dirSign * s * 0.34;
      const chevY = cy;
      ctx.save();
      ctx.translate(chevX, chevY);
      ctx.scale(dirSign, 0.72);
      ctx.strokeStyle = '#ff9c33';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(-5, -7);
      ctx.lineTo(4, 0);
      ctx.lineTo(-5, 7);
      ctx.stroke();
      ctx.restore();

      // Unit shadow ellipse
      ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
      ctx.beginPath();
      ctx.ellipse(cx, cy, s * 0.32, s * 0.16, 0, 0, Math.PI * 2);
      ctx.fill();

      // Golden E2 aura
      if (golden) {
        const g = ctx.createRadialGradient(cx, cy - s * 0.45, 4, cx, cy - s * 0.45, s * 0.72);
        g.addColorStop(0, 'rgba(255, 201, 74, 0.32)');
        g.addColorStop(1, 'rgba(255, 201, 74, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(cx, cy - s * 0.45, s * 0.72, 0, Math.PI * 2);
        ctx.fill();
      }

      if (d.chibiMode === 'spine') {
        ctx.fillStyle = '#ffc94a';
        ctx.font = '600 13px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`借用原版 Spine 模型: ${d.borrowedSpineId}`, cx, cy - 45);
        ctx.fillStyle = '#7a9189';
        ctx.font = '12px sans-serif';
        ctx.fillText('（对局中将直接加载该官方干员的骨骼动画）', cx, cy - 24);
        ctx.restore();
        return;
      }

      // Resolve active slot + procedural fallback
      const slots = d.chibiSlots || {};
      let rawSlot = slots.idle;
      let usingFallbackAttack = false;
      let usingFallbackSkill = false;
      let usingFallbackDie = false;

      if (mode === 'attack') {
        if (slots.attack) rawSlot = slots.attack;
        else usingFallbackAttack = true;
      } else if (mode === 'skill') {
        if (slots.skill) rawSlot = slots.skill;
        else usingFallbackSkill = true;
      } else if (mode === 'die') {
        if (slots.die) rawSlot = slots.die;
        else usingFallbackDie = true;
      } else if (mode === 'back' && slots.back) {
        rawSlot = slots.back;
      }

      const norm = normalizePreviewSlot(rawSlot);
      const imgRec = norm ? getImage(norm.url) : null;

      // Procedural attack lunge
      let lungeX = 0;
      let attackRot = 0;
      let attackSx = 1;
      let attackSy = 1;
      if (usingFallbackAttack) {
        st.attackCycle = (st.attackCycle + dt) % 1.1;
        if (st.attackCycle < 0.22) {
          const p = Math.sin((st.attackCycle / 0.22) * Math.PI);
          lungeX = dirSign * p * 0.12 * s;
          attackRot = 0.14 * p;
          attackSx = 1 + 0.09 * p;
          attackSy = 1 - 0.06 * p;
        }
      }

      // Skill halo
      if (mode === 'skill') {
        const pulse = 0.26 + 0.1 * Math.sin(st.clock * 6.5);
        const sg = ctx.createRadialGradient(cx, cy - s * 0.4, 4, cx, cy - s * 0.4, s * 0.68);
        sg.addColorStop(0, `rgba(89, 244, 202, ${pulse})`);
        sg.addColorStop(1, 'rgba(89, 244, 202, 0)');
        ctx.fillStyle = sg;
        ctx.beginPath();
        ctx.arc(cx, cy - s * 0.4, s * 0.68, 0, Math.PI * 2);
        ctx.fill();
      }

      if (imgRec && imgRec.ready && norm) {
        const img = imgRec.img;
        const fw = norm.isSheet ? Math.min(img.width, norm.frameW) : img.width;
        const fh = norm.isSheet ? Math.min(img.height, norm.frameH) : img.height;

        // Advance GIF frame timer
        if (norm.isSheet && norm.frameCount > 1 && !usingFallbackDie) {
          const rate = usingFallbackSkill ? 1.22 : 1;
          st.frameAcc += dt * 1000 * rate;
          const curDelay = norm.delays[st.frameIdx % norm.delays.length] || 100;
          if (st.frameAcc >= curDelay) {
            st.frameAcc -= curDelay;
            st.frameIdx = (st.frameIdx + 1) % norm.frameCount;
          }
        } else if (!norm.isSheet) {
          st.frameIdx = 0;
        }

        const fi = Math.min(norm.frameCount - 1, st.frameIdx);
        const col = norm.isSheet ? (fi % norm.cols) : 0;
        const row = norm.isSheet ? Math.floor(fi / norm.cols) : 0;
        const sxPix = col * fw;
        const syPix = row * fh;

        // Exact UnitView + ChibiSpriteActor scaling math!
        const sc = s * UNIT_MODEL_SCALE;
        const userScale = Number(d.chibiScale) || 1;
        const slotScale = (TARGET_SPINE_HEIGHT / Math.max(16, fh)) * userScale;

        let localSx = slotScale * attackSx;
        let localSy = slotScale * attackSy;
        let localRot = attackRot;
        let localDy = 0;

        if (usingFallbackDie) {
          st.dieT = Math.min(0.32, st.dieT + dt);
          const k = st.dieT / 0.32;
          const ease = 1 - (1 - k) * (1 - k);
          localRot = -Math.PI * 0.44 * ease;
          localSy *= 1 - 0.08 * ease;
          localDy = 18 * ease;
        } else if (!norm.isSheet) {
          const breath = Math.sin(st.clock * 3.1) * 0.022;
          localSy *= 1 + breath;
          localSx *= 1 - breath * 0.5;
        }

        ctx.save();
        ctx.translate(cx + lungeX, cy);
        ctx.scale(sc * dirSign, sc);
        ctx.translate(Number(d.chibiOffsetX) || 0, -(Number(d.chibiOffsetY) || 0) + localDy);
        ctx.rotate(localRot);
        ctx.scale(localSx, localSy);
        if (usingFallbackDie) ctx.globalAlpha = 0.72;
        // Anchor (0.5, 1.0)
        ctx.drawImage(img, sxPix, syPix, fw, fh, -fw * 0.5, -fh, fw, fh);
        ctx.restore();
      } else {
        ctx.fillStyle = '#7a9189';
        ctx.font = '12px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('请上传待机 GIF 或透明 PNG 小人', cx, cy - 36);
      }

      // Draw authentic overhead HP & SP bars at UNIT_HEADROOM (1.18 tiles above feet)
      const barY = cy - UNIT_HEADROOM * s;
      const barW = s * 0.64;
      ctx.fillStyle = '#0c0f0e';
      ctx.fillRect(cx - barW * 0.5 - 1, barY - 1, barW + 2, 11);
      ctx.fillStyle = '#5fe07a';
      ctx.fillRect(cx - barW * 0.5, barY, barW, 5);
      ctx.fillStyle = mode === 'skill' ? '#ffb347' : '#6fd3ff';
      ctx.fillRect(cx - barW * 0.5, barY + 6, barW * (mode === 'skill' ? 0.75 : 0.6), 3);

      ctx.restore();
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const onMouseDown = (e) => {
    if (draft.chibiMode !== 'sprite') return;
    stateRef.current.dragging = true;
    stateRef.current.dragStart = {
      x: e.clientX,
      y: e.clientY,
      ox: Number(draft.chibiOffsetX) || 0,
      oy: Number(draft.chibiOffsetY) || 0,
    };
  };

  const onMouseMove = (e) => {
    if (!stateRef.current.dragging) return;
    const ds = stateRef.current.dragStart;
    const pxToSpine = 320 / 88;
    const dirSign = flipLeft ? -1 : 1;
    const nx = Math.round(ds.ox + ((e.clientX - ds.x) * pxToSpine) * dirSign);
    const ny = Math.round(ds.oy - (e.clientY - ds.y) * pxToSpine);
    setDraft((prev) => ({ ...prev, chibiOffsetX: nx, chibiOffsetY: ny }));
  };

  const stopDrag = () => { stateRef.current.dragging = false; };

  const onWheel = (e) => {
    if (draft.chibiMode !== 'sprite') return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.05 : -0.05;
    setDraft((prev) => {
      const next = Math.round(Math.max(0.25, Math.min(3.0, (Number(prev.chibiScale) || 1) + delta)) * 100) / 100;
      return { ...prev, chibiScale: next };
    });
  };

  return html`
    <div class="preview-box">
      <div
        class="preview-canvas-wrap"
        onMouseDown=${onMouseDown}
        onMouseMove=${onMouseMove}
        onMouseUp=${stopDrag}
        onMouseLeave=${stopDrag}
        onWheel=${onWheel}
      >
        <canvas ref=${canvasRef}></canvas>
        <div class="preview-overlay-tip">🖱️ 按住拖动小人对齐脚底准星 · 滚轮缩放</div>
      </div>
      <div class="preview-controls">
        <div class="chips" style="justify-content:space-between">
          <div style="display:flex;gap:4px;flex-wrap:wrap">
            ${[
              ['idle', '待机'],
              ['attack', '普攻'],
              ['skill', '技能'],
              ['die', '倒地'],
              ...(draft.chibiSlots.back ? [['back', '背面']] : []),
            ].map(([k, label]) => html`
              <button type="button" class=${`btn sm ${poseMode === k ? 'primary' : ''}`} onClick=${() => setPoseMode(k)}>${label}</button>
            `)}
          </div>
          <div style="display:flex;gap:4px">
            <button type="button" class=${`btn sm ${flipLeft ? 'gold' : ''}`} onClick=${() => setFlipLeft(!flipLeft)}>⇄ 翻转</button>
            <button type="button" class=${`btn sm ${showGolden ? 'gold' : ''}`} onClick=${() => setShowGolden(!showGolden)}>★ 精二光</button>
          </div>
        </div>

        ${draft.chibiMode === 'sprite' && html`
          <div class="slider-row">
            <span>缩放 Scale</span>
            <input type="range" min="0.3" max="2.5" step="0.02" value=${draft.chibiScale}
              onInput=${(e) => setDraft({ ...draft, chibiScale: Number(e.target.value) })} />
            <input type="number" step="0.05" value=${draft.chibiScale}
              onInput=${(e) => setDraft({ ...draft, chibiScale: Number(e.target.value) || 1 })} />
          </div>
          <div class="slider-row">
            <span>左右偏移 X</span>
            <input type="range" min="-180" max="180" step="1" value=${draft.chibiOffsetX}
              onInput=${(e) => setDraft({ ...draft, chibiOffsetX: Number(e.target.value) })} />
            <input type="number" step="1" value=${draft.chibiOffsetX}
              onInput=${(e) => setDraft({ ...draft, chibiOffsetX: Number(e.target.value) || 0 })} />
          </div>
          <div class="slider-row">
            <span>脚底高低 Y</span>
            <input type="range" min="-180" max="180" step="1" value=${draft.chibiOffsetY}
              onInput=${(e) => setDraft({ ...draft, chibiOffsetY: Number(e.target.value) })} />
            <input type="number" step="1" value=${draft.chibiOffsetY}
              onInput=${(e) => setDraft({ ...draft, chibiOffsetY: Number(e.target.value) || 0 })} />
          </div>
          <div style="display:flex;justify-content:flex-end">
            <button type="button" class="btn sm" onClick=${() => setDraft({ ...draft, chibiScale: 1, chibiOffsetX: 0, chibiOffsetY: 0 })}>
              重置缩放与偏移
            </button>
          </div>
        `}
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------------------------------------
// File Upload Helper
// ---------------------------------------------------------------------------------------------------

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('读取本地文件失败'));
    reader.readAsDataURL(file);
  });
}

function describeChibiSlot(slot) {
  if (!slot) return '未上传（自动用待机 + 程序补间兜底）';
  if (typeof slot === 'string') return '静态 PNG 已就绪';
  if (slot.sheet && slot.frameCount > 1) {
    return `GIF 已拆帧: ${slot.frameCount}帧 · ${slot.cols}×${slot.rows}网格 · ${slot.frameW}×${slot.frameH}px`;
  }
  return '单帧图片已就绪';
}

// ---------------------------------------------------------------------------------------------------
// Main Workbench Application
// ---------------------------------------------------------------------------------------------------

function EditorApp() {
  const [loading, setLoading] = useState(true);
  const [catalog, setCatalog] = useState({ bonds: [], garrisons: [], subProfessions: [], existingSpines: [] });
  const [operators, setOperators] = useState([]);
  const [globalEnabled, setGlobalEnabled] = useState(true);
  const [selectedId, setSelectedId] = useState(null);
  const [draft, setDraft] = useState(() => createBlankDraft(1));
  const [statTab, setStatTab] = useState('A'); // 'A' | 'B'
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState(null); // { ok: bool, text: string }
  const [kitCheckMsg, setKitCheckMsg] = useState(null);

  const loadList = async (pickId = null) => {
    setLoading(true);
    try {
      const res = await fetch('/api/dev/custom/list');
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setCatalog(data.catalog || { bonds: [], garrisons: [], subProfessions: [], existingSpines: [] });
      setOperators(data.operators || []);
      setGlobalEnabled(data.config?.enabled !== false);

      const list = data.operators || [];
      const target = (pickId && list.find((o) => o.id === pickId)) || list[0] || null;
      if (target) {
        setSelectedId(target.id);
        setDraft(recordToDraft(target));
      } else {
        setSelectedId('__new__');
        setDraft(createBlankDraft(1));
      }
    } catch (e) {
      setStatusMsg({ ok: false, text: `加载失败: ${e.message}` });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadList(); }, []);

  const subProfsOfClass = useMemo(() => {
    const list = catalog.subProfessions.filter((s) => s.profession === draft.profession);
    if (draft.subProfessionId && !list.some((s) => s.subProfessionId === draft.subProfessionId)) {
      return [{ subProfessionId: draft.subProfessionId, subProfessionName: draft.subProfessionName || draft.subProfessionId }, ...list];
    }
    return list;
  }, [catalog.subProfessions, draft.profession, draft.subProfessionId, draft.subProfessionName]);

  const selectExisting = (entry) => {
    setSelectedId(entry.id);
    setDraft(recordToDraft(entry));
    setStatusMsg(null);
    setKitCheckMsg(null);
  };

  const startNewOperator = () => {
    const nextNum = operators.length + 1;
    setSelectedId('__new__');
    setDraft(createBlankDraft(nextNum));
    setStatusMsg({ ok: true, text: '已创建新干员草稿，填写数值或上传 GIF 后点击底部保存即可生效！' });
    setKitCheckMsg(null);
  };

  const cloneCurrent = () => {
    const baseSlug = draft.id.replace(/^char_custom_/, '').replace(/^char_/, '');
    const newSlug = `${baseSlug}_copy`;
    const newId = `char_custom_${newSlug}`;
    setSelectedId('__new__');
    setDraft({
      ...draft,
      isNew: true,
      id: newId,
      baseId: `chess_custom_${newSlug}_a`,
      goldenId: `chess_custom_${newSlug}_b`,
      skillId: `skchr_custom_${newSlug}_1`,
      name: `${draft.name}·改`,
    });
    setStatusMsg({ ok: true, text: `已克隆为新草稿 (${newId})，修改 ID 和数值后保存即可。` });
  };

  const applySubProfessionDefaults = (subId) => {
    const sp = catalog.subProfessions.find((x) => x.subProfessionId === subId);
    if (!sp) return;
    setDraft((prev) => {
      const nextStatsA = {
        ...prev.statsA,
        blockCnt: sp.blockCnt,
        bat: sp.bat,
        cost: sp.cost,
      };
      return {
        ...prev,
        profession: sp.profession,
        subProfessionId: sp.subProfessionId,
        subProfessionName: sp.subProfessionName,
        subProfIcon: sp.subProfIcon,
        position: sp.position,
        dmgType: sp.dmgType,
        attackKind: sp.attackKind,
        projectile: sp.projectile,
        canHitFly: sp.canHitFly,
        rangeId: sp.rangeId,
        rangeGrid: sp.rangeGrid.map((p) => [p[0], p[1]]),
        traitDesc: sp.traitDesc || prev.traitDesc,
        statsA: nextStatsA,
        statsB: prev.autoScaleGolden ? scaleGoldenStats(nextStatsA) : prev.statsB,
      };
    });
  };

  const toggleRangeCell = (dr, dc) => {
    setDraft((prev) => {
      const exists = prev.rangeGrid.some((p) => p[0] === dr && p[1] === dc);
      const nextGrid = exists
        ? prev.rangeGrid.filter((p) => !(p[0] === dr && p[1] === dc))
        : [...prev.rangeGrid, [dr, dc]];
      return { ...prev, rangeId: 'custom', rangeGrid: nextGrid.length ? nextGrid : [[0, 0]] };
    });
  };

  const toggleBond = (bondId) => {
    setDraft((prev) => {
      const has = prev.bonds.includes(bondId);
      const next = has ? prev.bonds.filter((b) => b !== bondId) : [...prev.bonds, bondId];
      return { ...prev, bonds: next };
    });
  };

  const updateStat = (which, key, val) => {
    const num = Number(val);
    setDraft((prev) => {
      if (which === 'A') {
        const nextA = { ...prev.statsA, [key]: Number.isFinite(num) ? num : 0 };
        return {
          ...prev,
          statsA: nextA,
          statsB: prev.autoScaleGolden ? scaleGoldenStats(nextA) : prev.statsB,
        };
      }
      return { ...prev, statsB: { ...prev.statsB, [key]: Number.isFinite(num) ? num : 0 } };
    });
  };

  const handleAssetUpload = async (slot, file) => {
    if (!file) return;
    const opId = draft.id.trim();
    if (!/^[A-Za-z0-9_\-]{1,64}$/.test(opId)) {
      setStatusMsg({ ok: false, text: '请先在左侧/上方填写合法的英文干员 ID（仅限字母、数字、下划线）再上传素材' });
      return;
    }
    setBusy(true);
    setStatusMsg({ ok: true, text: `正在上传并处理 ${file.name} ...` });
    try {
      const dataBase64 = await readFileAsDataUrl(file);
      const res = await fetch('/api/dev/custom/upload-asset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ opId, slot, fileName: file.name, dataBase64, maxWidth: 2048 }),
      });
      const out = await res.json();
      if (!res.ok || !out.ok) throw new Error(out.error || `HTTP ${res.status}`);

      setDraft((prev) => {
        if (slot === 'avatar') return { ...prev, avatarUrl: out.url };
        if (slot === 'avatarE2') return { ...prev, avatarE2Url: out.url };
        if (slot === 'portrait') return { ...prev, portraitUrl: out.url };
        if (slot === 'portraitE2') return { ...prev, portraitE2Url: out.url };
        if (slot === 'skill') return { ...prev, skillIconUrl: out.url };
        const chibiKey = slot === 'skillAnim' ? 'skill' : slot;
        return {
          ...prev,
          chibiMode: 'sprite',
          chibiSlots: { ...prev.chibiSlots, [chibiKey]: out.slotMeta },
        };
      });

      const msg = out.kind === 'sheet'
        ? `✨ GIF 拆帧落盘成功！共 ${out.slotMeta.frameCount} 帧 (${out.slotMeta.cols}×${out.slotMeta.rows} 网格, ${out.slotMeta.frameW}×${out.slotMeta.frameH}px)`
        : `✅ 图片 ${file.name} 上传成功！`;
      setStatusMsg({ ok: true, text: msg });
    } catch (e) {
      setStatusMsg({ ok: false, text: `素材上传失败: ${e.message}` });
    } finally {
      setBusy(false);
    }
  };

  const applySkillTemplate = (tpl) => {
    setDraft((prev) => ({
      ...prev,
      useCustomKit: true,
      skillType: tpl.skillType,
      spType: tpl.spType,
      durationA: tpl.durationA,
      durationB: tpl.durationB,
      spCostA: tpl.spCostA,
      spCostB: tpl.spCostB,
      initSpA: tpl.initSpA,
      initSpB: tpl.initSpB,
      skillDescA: tpl.descA,
      skillDescB: tpl.descB,
      skillBbAText: JSON.stringify(tpl.bbA, null, 2),
      skillBbBText: JSON.stringify(tpl.bbB, null, 2),
      kitSource: tpl.code,
    }));
    setKitCheckMsg({ ok: true, text: `已载入「${tpl.name}」，可直接修改黑板数值或代码！` });
  };

  const checkKitSyntax = async () => {
    if (!draft.kitSource.trim()) {
      setKitCheckMsg({ ok: true, text: '代码为空（将自动使用免代码通用黑板引擎 generic.js）' });
      return;
    }
    try {
      const res = await fetch('/api/dev/custom/validate-kit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: draft.kitSource }),
      });
      const out = await res.json();
      if (out.ok) setKitCheckMsg({ ok: true, text: '✓ ES Module 语法校验通过！' });
      else setKitCheckMsg({ ok: false, text: `✗ 语法错误: ${out.error}` });
    } catch (e) {
      setKitCheckMsg({ ok: false, text: `校验请求失败: ${e.message}` });
    }
  };

  const copyAiPrompt = async () => {
    try {
      await navigator.clipboard.writeText(buildAiSkillPrompt(draft));
      setKitCheckMsg({ ok: true, text: '📋 已复制完整 AI 技能生成提示词！直接粘贴给 AI 即可生成兼容代码。' });
    } catch {
      setKitCheckMsg({ ok: false, text: '浏览器剪贴板受限，请手动复制' });
    }
  };

  const saveAll = async () => {
    setBusy(true);
    setStatusMsg(null);
    try {
      // Validate JSON blackboards before saving
      try { JSON.parse(draft.skillBbAText || '{}'); } catch (e) { throw new Error(`普通版技能黑板 JSON 格式有误: ${e.message}`); }
      try { JSON.parse(draft.skillBbBText || '{}'); } catch (e) { throw new Error(`精二版技能黑板 JSON 格式有误: ${e.message}`); }
      try { JSON.parse(draft.talentBbAText || '{}'); } catch (e) { throw new Error(`普通版天赋黑板 JSON 格式有误: ${e.message}`); }
      try { JSON.parse(draft.talentBbBText || '{}'); } catch (e) { throw new Error(`精二版天赋黑板 JSON 格式有误: ${e.message}`); }

      const payload = draftToOperatorPayload(draft, catalog);
      const res = await fetch('/api/dev/custom/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const out = await res.json();
      if (!res.ok || !out.ok) throw new Error(out.error || `HTTP ${res.status}`);

      await loadList(out.id);
      setStatusMsg({
        ok: true,
        text: `🎉 已保存「${draft.name}」并完成双端热重载 (rev ${out.rev})！现在直接回游戏开新局即可体验！`,
      });
    } catch (e) {
      setStatusMsg({ ok: false, text: `保存失败: ${e.message}` });
    } finally {
      setBusy(false);
    }
  };

  const deleteCurrent = async () => {
    if (draft.isNew) {
      if (operators[0]) selectExisting(operators[0]);
      return;
    }
    if (!window.confirm(`确定要彻底删除自定义干员「${draft.name} (${draft.id})」及其素材吗？原版干员不受任何影响。`)) return;
    setBusy(true);
    try {
      const res = await fetch('/api/dev/custom/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: draft.id }),
      });
      const out = await res.json();
      if (!res.ok || !out.ok) throw new Error(out.error || `HTTP ${res.status}`);
      await loadList();
      setStatusMsg({ ok: true, text: `已删除 ${draft.id} 并热重载缓存` });
    } catch (e) {
      setStatusMsg({ ok: false, text: `删除失败: ${e.message}` });
    } finally {
      setBusy(false);
    }
  };

  const toggleGlobalCustom = async (nextOn) => {
    setGlobalEnabled(nextOn);
    try {
      await fetch('/api/dev/custom/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: nextOn }),
      });
      setStatusMsg({ ok: true, text: nextOn ? '已启用自定义扩展包' : '已临时关闭全部自定义干员（切回纯净原版）' });
    } catch (e) {
      setStatusMsg({ ok: false, text: e.message });
    }
  };

  if (loading) {
    return html`<div style="padding:48px;text-align:center;color:var(--mint)">正在连接本地 DIY 干员工作台...</div>`;
  }

  const activeStats = statTab === 'A' ? draft.statsA : (draft.autoScaleGolden ? scaleGoldenStats(draft.statsA) : draft.statsB);
  const statsLocked = statTab === 'B' && draft.autoScaleGolden;

  return html`
    <div class="layout">
      <!-- ==================== LEFT SIDEBAR ==================== -->
      <aside class="sidebar">
        <div class="brand">
          <div class="brand-tag">Local Dev Workbench</div>
          <h1>卫戍协议 · 干员工作台</h1>
          <div class="brand-links">
            <a class="btn sm primary" href="/" target="_blank" rel="noopener">↗ 打开游戏试玩</a>
            <button type="button" class="btn sm" onClick=${() => toggleGlobalCustom(!globalEnabled)}>
              ${globalEnabled ? '🟢 扩展已启用' : '⚪ 扩展已停用'}
            </button>
          </div>
        </div>

        <div class="op-actions">
          <button type="button" class="btn primary" style="flex:1" onClick=${startNewOperator}>＋ 新建干员</button>
          <button type="button" class="btn" onClick=${cloneCurrent} title="基于当前表单克隆一个新角色">⎘ 克隆</button>
        </div>

        <div class="op-list">
          ${selectedId === '__new__' && html`
            <div class="op-item active">
              <img class="op-thumb" src=${draft.avatarUrl || 'data:,'} alt="" />
              <div class="op-meta">
                <div class="op-name-row">
                  <span class="op-name">${draft.name || '未命名新干员'}</span>
                  <span class="badge mint">草稿</span>
                </div>
                <div class="op-id">${draft.id}</div>
              </div>
            </div>
          `}
          ${operators.map((op) => {
            const recA = Object.values(op.operator?.chess || {}).find((c) => !c.isGolden) || {};
            const av = op.operator?.assets?.char?.avatar || '';
            return html`
              <div class=${`op-item ${selectedId === op.id ? 'active' : ''}`} onClick=${() => selectExisting(op)}>
                <img class="op-thumb" src=${av || 'data:,'} alt="" />
                <div class="op-meta">
                  <div class="op-name-row">
                    <span class="op-name">${recA.name || op.id}</span>
                    <span class="badge">T${recA.tier || 1}</span>
                    ${op.testBenchCount > 0 && html`<span class="badge gold">发×${op.testBenchCount}</span>`}
                    ${!op.enabled && html`<span class="badge off">停用</span>`}
                  </div>
                  <div class="op-id">${op.id}</div>
                </div>
              </div>
            `;
          })}
        </div>
      </aside>

      <!-- ==================== CENTER FORM ==================== -->
      <main class="main-pane">
        <div class="topbar">
          <h2>
            <span>${draft.isNew ? '✨ 新建自定义干员' : `🛠️ 编辑干员：${draft.name}`}</span>
            <span class="badge mint">${draft.id}</span>
          </h2>
          <button type="button" class="btn danger sm" onClick=${deleteCurrent} disabled=${busy}>
            ${draft.isNew ? '放弃草稿' : '🗑️ 删除此干员'}
          </button>
        </div>

        ${statusMsg && html`
          <div class=${`toast-banner ${statusMsg.ok ? 'ok' : 'err'}`} style="margin-bottom:16px">
            ${statusMsg.text}
          </div>
        `}

        <!-- CARD 1: Identity, Class, Bonds, TestBench -->
        <section class="card">
          <div class="card-head">
            <div class="card-title">① 基础身份、职业定位与开局测试发牌</div>
            <label class="check-label">
              <input type="checkbox" checked=${draft.enabled}
                onChange=${(e) => setDraft({ ...draft, enabled: e.target.checked })} />
              <span>在游戏卡池中启用该干员</span>
            </label>
          </div>

          <div class="grid-3" style="margin-bottom:12px">
            <div class="field">
              <label>干员唯一 ID <span class="hint">${draft.isNew ? '仅限英文/数字/_' : '已锁定'}</span></label>
              <input type="text" value=${draft.id} readonly=${!draft.isNew}
                onInput=${(e) => {
                  const clean = e.target.value.replace(/[^A-Za-z0-9_\-]/g, '');
                  const stem = clean.replace(/^char_/, '') || 'custom_oc';
                  setDraft({
                    ...draft,
                    id: clean,
                    baseId: `chess_${stem}_a`,
                    goldenId: `chess_${stem}_b`,
                    skillId: `skchr_${stem}_1`,
                  });
                }} />
            </div>
            <div class="field">
              <label>中文代号 (Name)</label>
              <input type="text" value=${draft.name} onInput=${(e) => setDraft({ ...draft, name: e.target.value })} />
            </div>
            <div class="field">
              <label>英文/副代号 (Appellation)</label>
              <input type="text" value=${draft.appellation} onInput=${(e) => setDraft({ ...draft, appellation: e.target.value })} />
            </div>
          </div>

          <div class="grid-4" style="margin-bottom:12px">
            <div class="field">
              <label>卫戍等阶 (Tier 1~6)</label>
              <select value=${draft.tier} onChange=${(e) => {
                const t = Number(e.target.value);
                setDraft({ ...draft, tier: t, price: TIER_PRICE[t] || 3 });
              }}>
                ${[1, 2, 3, 4, 5, 6].map((t) => html`<option value=${t}>${t} 阶 (商店 ${TIER_PRICE[t]} 金)</option>`)}
              </select>
            </div>
            <div class="field">
              <label>干员星级 (Rarity)</label>
              <select value=${draft.rarity} onChange=${(e) => setDraft({ ...draft, rarity: Number(e.target.value) })}>
                ${[6, 5, 4, 3, 2, 1].map((r) => html`<option value=${r}>${r} ★</option>`)}
              </select>
            </div>
            <div class="field">
              <label>购买价格 / 售出价格</label>
              <div style="display:flex;gap:6px">
                <input type="number" min="1" max="10" value=${draft.price}
                  onInput=${(e) => setDraft({ ...draft, price: Number(e.target.value) })} title="购买价格" />
                <input type="number" min="0" max="10" value=${draft.sellPrice}
                  onInput=${(e) => setDraft({ ...draft, sellPrice: Number(e.target.value) })} title="售出价格" />
              </div>
            </div>
            <div class="field">
              <label style="color:var(--gold)">🧪 开局自动发到备战席</label>
              <select value=${draft.testBenchCount}
                onChange=${(e) => setDraft({ ...draft, testBenchCount: Number(e.target.value) })}>
                <option value="0">不自动发（仅商店刷出）</option>
                <option value="1">开局发 1 张（普通版）</option>
                <option value="3">开局发 3 张（直接三连升金！）</option>
              </select>
            </div>
          </div>

          <div class="grid-3" style="margin-bottom:12px">
            <div class="field">
              <label>主职业 (Profession)</label>
              <select value=${draft.profession} onChange=${(e) => {
                const prof = e.target.value;
                const firstSub = catalog.subProfessions.find((s) => s.profession === prof);
                if (firstSub) applySubProfessionDefaults(firstSub.subProfessionId);
                else setDraft({ ...draft, profession: prof });
              }}>
                ${PROFESSIONS.map((p) => html`<option value=${p.id}>${p.label}</option>`)}
              </select>
            </div>
            <div class="field">
              <label>
                <span>子职业分支 (自动套用机制)</span>
              </label>
              <select value=${draft.subProfessionId} onChange=${(e) => applySubProfessionDefaults(e.target.value)}>
                ${subProfsOfClass.map((s) => html`
                  <option value=${s.subProfessionId}>${s.subProfessionName} (${s.subProfessionId})</option>
                `)}
              </select>
            </div>
            <div class="field">
              <label>部署位置 / 对空</label>
              <div style="display:flex;gap:8px;align-items:center">
                <select value=${draft.position} onChange=${(e) => setDraft({ ...draft, position: e.target.value })}>
                  <option value="MELEE">地面近战位 (MELEE)</option>
                  <option value="RANGED">高台远程位 (RANGED)</option>
                </select>
                <label class="check-label" style="white-space:nowrap">
                  <input type="checkbox" checked=${draft.canHitFly}
                    onChange=${(e) => setDraft({ ...draft, canHitFly: e.target.checked })} />
                  <span>可对空</span>
                </label>
              </div>
            </div>
          </div>

          <div class="grid-3" style="margin-bottom:14px">
            <div class="field">
              <label>普攻伤害类型</label>
              <select value=${draft.dmgType} onChange=${(e) => setDraft({ ...draft, dmgType: e.target.value })}>
                <option value="phys">物理伤害 (phys)</option>
                <option value="arts">法术伤害 (arts)</option>
                <option value="heal">治疗友军 (heal)</option>
                <option value="true">真实伤害 (true)</option>
              </select>
            </div>
            <div class="field">
              <label>普攻方式</label>
              <select value=${draft.attackKind} onChange=${(e) => setDraft({ ...draft, attackKind: e.target.value })}>
                <option value="melee">近战挥击 (melee)</option>
                <option value="ranged">远程投射 (ranged)</option>
                <option value="heal">医疗恢复 (heal)</option>
              </select>
            </div>
            <div class="field">
              <label>弹道视觉特效</label>
              <select value=${draft.projectile} onChange=${(e) => setDraft({ ...draft, projectile: e.target.value })}>
                <option value="none">无弹道 / 近战瞬发 (none)</option>
                <option value="arrow">物理箭矢/子弹 (arrow)</option>
                <option value="bolt">法术光弹 (bolt)</option>
                <option value="orb">医疗绿球 (orb)</option>
              </select>
            </div>
          </div>

          <div class="field" style="margin-bottom:12px">
            <label>所属盟约 / 羁绊 (点击多选，黄框为核心盟约；至少选 1 个方可进商店卡池)</label>
            <div class="chips">
              ${catalog.bonds.map((b) => html`
                <span
                  class=${`chip ${b.isCore ? 'core' : ''} ${draft.bonds.includes(b.bondId) ? 'on' : ''}`}
                  onClick=${() => toggleBond(b.bondId)}
                >
                  ${b.isCore ? '★ ' : ''}${b.name}
                </span>
              `)}
            </div>
          </div>

          <div class="field">
            <label>卫戍特质 (Garrison，自动配对普通版 _a 与精锐版 _b)</label>
            <select value=${draft.garrisonBaseId} onChange=${(e) => setDraft({ ...draft, garrisonBaseId: e.target.value })}>
              <option value="">（无额外卫戍特质）</option>
              ${catalog.garrisons.map((g) => html`
                <option value=${g.baseId}>[${g.baseId}] ${g.desc}</option>
              `)}
            </select>
          </div>
        </section>

        <!-- CARD 2: Stats (Normal _a & Golden _b) -->
        <section class="card">
          <div class="card-head">
            <div class="card-title">② 作战面板数值</div>
            <div style="display:flex;align-items:center;gap:12px">
              <label class="check-label">
                <input type="checkbox" checked=${draft.autoScaleGolden}
                  onChange=${(e) => {
                    const on = e.target.checked;
                    setDraft((prev) => ({
                      ...prev,
                      autoScaleGolden: on,
                      statsB: on ? scaleGoldenStats(prev.statsA) : { ...scaleGoldenStats(prev.statsA) },
                    }));
                  }} />
                <span>自动按 ×1.30 推算金色精二版</span>
              </label>
              <div class="tab-bar">
                <button type="button" class=${`tab-btn ${statTab === 'A' ? 'active' : ''}`} onClick=${() => setStatTab('A')}>普通版 (_a)</button>
                <button type="button" class=${`tab-btn ${statTab === 'B' ? 'active' : ''}`} onClick=${() => setStatTab('B')}>金色精二 (_b)</button>
              </div>
            </div>
          </div>

          <div class="grid-4" style="margin-bottom:12px">
            ${[
              ['maxHp', '生命上限 HP', 10],
              ['atk', '攻击力 ATK', 5],
              ['def', '防御力 DEF', 5],
              ['res', '法术抗性 RES', 1],
              ['cost', '部署费用 DP', 1],
              ['blockCnt', '阻挡数 Block', 1],
              ['bat', '攻击间隔 BAT(秒)', 0.1],
              ['aspd', '基础攻速 ASPD', 5],
              ['respawnTime', '再部署时间(秒)', 5],
              ['spRecovery', '每秒回技力', 0.1],
              ['hpRecoveryPerSec', '每秒自回血', 5],
              ['tauntLevel', '嘲讽等级', 1],
            ].map(([k, label, step]) => html`
              <div class="field">
                <label>${label}</label>
                <input type="number" step=${step} value=${activeStats[k] ?? 0} readonly=${statsLocked}
                  onInput=${(e) => updateStat(statTab, k, e.target.value)} />
              </div>
            `)}
          </div>

          <div class="check-row">
            <span style="font-size:12px;color:var(--text-mid);font-weight:600">异常状态免疫：</span>
            ${[['stun', '晕眩免疫'], ['silence', '沉默免疫'], ['sleep', '沉睡免疫'], ['frozen', '冻结免疫'], ['levitate', '浮空免疫']].map(([k, label]) => html`
              <label class="check-label">
                <input type="checkbox" checked=${!!draft.immunities[k]}
                  onChange=${(e) => setDraft({ ...draft, immunities: { ...draft.immunities, [k]: e.target.checked } })} />
                <span>${label}</span>
              </label>
            `)}
          </div>
        </section>

        <!-- CARD 3: Interactive Attack Range Grid -->
        <section class="card">
          <div class="card-head">
            <div class="card-title">③ 攻击范围可视化点选 (以干员朝右 ★ 为基准)</div>
          </div>
          <div class="range-wrap">
            <div class="range-grid">
              ${[3, 2, 1, 0, -1, -2, -3].map((dr) =>
                [-2, -1, 0, 1, 2, 3, 4, 5, 6].map((dc) => {
                  const isSelf = dr === 0 && dc === 0;
                  const isHit = draft.rangeGrid.some((p) => p[0] === dr && p[1] === dc);
                  return html`
                    <div
                      class=${`r-cell ${isSelf ? 'self' : ''} ${isHit ? 'hit' : ''}`}
                      onClick=${() => toggleRangeCell(dr, dc)}
                      title=${`[row ${dr}, col ${dc}]`}
                    >
                      ${isSelf ? '★' : (isHit ? '■' : '')}
                    </div>
                  `;
                }),
              )}
            </div>
            <div style="flex:1;min-width:220px">
              <div style="font-size:12px;color:var(--text-mid);margin-bottom:8px;font-weight:600">一键套用常见射程模板：</div>
              <div class="chips" style="margin-bottom:10px">
                ${RANGE_PRESETS.map((p) => html`
                  <button type="button" class="btn sm" onClick=${() => setDraft({ ...draft, rangeId: p.id, rangeGrid: p.grid.map((x) => [...x]) })}>
                    ${p.name}
                  </button>
                `)}
              </div>
              <div style="font-size:12px;color:var(--text-lo)">
                提示：绿色 ★ 代表干员自身所在格 <code>[0, 0]</code>（默认向右看），点击任意格子即可点亮或取消橙色攻击范围。当前共选中 <b>${draft.rangeGrid.length}</b> 格。
              </div>
            </div>
          </div>
        </section>

        <!-- CARD 4: Trait & Talent -->
        <section class="card">
          <div class="card-head">
            <div class="card-title">④ 职业特性与干员天赋</div>
          </div>
          <div class="grid-2" style="margin-bottom:10px">
            <div class="field">
              <label>职业特性描述 (Trait)</label>
              <input type="text" value=${draft.traitDesc} onInput=${(e) => setDraft({ ...draft, traitDesc: e.target.value })} />
            </div>
            <div class="field">
              <label>天赋名称 (留空则无天赋)</label>
              <input type="text" value=${draft.talentName} onInput=${(e) => setDraft({ ...draft, talentName: e.target.value })} />
            </div>
          </div>
          <div class="grid-2" style="margin-bottom:10px">
            <div class="field">
              <label>普通版天赋描述 (_a)</label>
              <input type="text" value=${draft.talentDescA} onInput=${(e) => setDraft({ ...draft, talentDescA: e.target.value })} />
            </div>
            <div class="field">
              <label>金色精二天赋描述 (_b)</label>
              <input type="text" value=${draft.talentDescB} onInput=${(e) => setDraft({ ...draft, talentDescB: e.target.value })} />
            </div>
          </div>
          <div class="grid-2">
            <div class="field">
              <label>普通版天赋参数黑板 JSON <span class="hint">供 kit.js 读取</span></label>
              <input type="text" style="font-family:var(--mono)" value=${draft.talentBbAText}
                onInput=${(e) => setDraft({ ...draft, talentBbAText: e.target.value })} />
            </div>
            <div class="field">
              <label>金色精二天赋参数黑板 JSON</label>
              <input type="text" style="font-family:var(--mono)" value=${draft.talentBbBText}
                onInput=${(e) => setDraft({ ...draft, talentBbBText: e.target.value })} />
            </div>
          </div>
        </section>

        <!-- CARD 5: Skill & SkillSpec JS Code -->
        <section class="card">
          <div class="card-head">
            <div class="card-title">⑤ 技能配置与自定义技能代码 (前后端自动同步 + 防崩隔离)</div>
            <div class="tab-bar">
              <button type="button" class=${`tab-btn ${!draft.useCustomKit ? 'active' : ''}`}
                onClick=${() => setDraft({ ...draft, useCustomKit: false })}>免代码通用黑板</button>
              <button type="button" class=${`tab-btn ${draft.useCustomKit ? 'active' : ''}`}
                onClick=${() => setDraft({ ...draft, useCustomKit: true })}>自定义 JS 代码 (kit.js)</button>
            </div>
          </div>

          <div class="grid-4" style="margin-bottom:12px">
            <div class="field">
              <label>技能名称</label>
              <input type="text" value=${draft.skillName} onInput=${(e) => setDraft({ ...draft, skillName: e.target.value })} />
            </div>
            <div class="field">
              <label>技力回复方式</label>
              <select value=${draft.spType} onChange=${(e) => setDraft({ ...draft, spType: e.target.value })}>
                <option value="INCREASE_WITH_TIME">自动回复 (每秒+1)</option>
                <option value="INCREASE_WHEN_ATTACK">攻击回复 (每次普攻+1)</option>
                <option value="INCREASE_WHEN_TAKEN_DAMAGE">受击回复 (受击+1)</option>
                <option value="8">被动常驻 (PASSIVE)</option>
              </select>
            </div>
            <div class="field">
              <label>开启方式</label>
              <select value=${draft.skillType} onChange=${(e) => setDraft({ ...draft, skillType: e.target.value })}>
                <option value="MANUAL">手动策略开启 (MANUAL)</option>
                <option value="AUTO">满技力自动触发 (AUTO)</option>
                <option value="PASSIVE">被动技能 (PASSIVE)</option>
              </select>
            </div>
            <div class="field">
              <label>自动释放策略 (Trigger)</label>
              <select value=${draft.triggerRule} onChange=${(e) => setDraft({ ...draft, triggerRule: e.target.value })}>
                <option value="DEFAULT">默认 (即将攻击且射程有敌)</option>
                <option value="SP_FULL">技力满立即释放 (SP_FULL)</option>
                <option value="TAKE_DAMAGE">受到伤害时释放 (重装常用)</option>
                <option value="SEARCH">射程内出现敌人即开 (SEARCH)</option>
              </select>
            </div>
          </div>

          <div class="grid-3" style="margin-bottom:12px">
            <div class="field">
              <label>持续时间(秒) [普通 / 精二]</label>
              <div style="display:flex;gap:6px">
                <input type="number" step="0.5" value=${draft.durationA}
                  onInput=${(e) => setDraft({ ...draft, durationA: Number(e.target.value) })} />
                <input type="number" step="0.5" value=${draft.durationB}
                  onInput=${(e) => setDraft({ ...draft, durationB: Number(e.target.value) })} />
              </div>
            </div>
            <div class="field">
              <label>技力消耗 spCost [普通 / 精二]</label>
              <div style="display:flex;gap:6px">
                <input type="number" value=${draft.spCostA}
                  onInput=${(e) => setDraft({ ...draft, spCostA: Number(e.target.value) })} />
                <input type="number" value=${draft.spCostB}
                  onInput=${(e) => setDraft({ ...draft, spCostB: Number(e.target.value) })} />
              </div>
            </div>
            <div class="field">
              <label>初始技力 initSp [普通 / 精二]</label>
              <div style="display:flex;gap:6px">
                <input type="number" value=${draft.initSpA}
                  onInput=${(e) => setDraft({ ...draft, initSpA: Number(e.target.value) })} />
                <input type="number" value=${draft.initSpB}
                  onInput=${(e) => setDraft({ ...draft, initSpB: Number(e.target.value) })} />
              </div>
            </div>
          </div>

          <div class="grid-2" style="margin-bottom:12px">
            <div class="field">
              <label>普通版技能描述 (Lv4)</label>
              <textarea class="json-area" value=${draft.skillDescA}
                onInput=${(e) => setDraft({ ...draft, skillDescA: e.target.value })}></textarea>
            </div>
            <div class="field">
              <label>金色精二技能描述 (Lv7)</label>
              <textarea class="json-area" value=${draft.skillDescB}
                onInput=${(e) => setDraft({ ...draft, skillDescB: e.target.value })}></textarea>
            </div>
          </div>

          <div class="grid-2" style="margin-bottom:14px">
            <div class="field">
              <label>普通版技能黑板 bb (JSON) <span class="hint">如 atk, attack_speed</span></label>
              <textarea class="json-area" value=${draft.skillBbAText}
                onInput=${(e) => setDraft({ ...draft, skillBbAText: e.target.value })}></textarea>
            </div>
            <div class="field">
              <label>金色精二技能黑板 bb (JSON)</label>
              <textarea class="json-area" value=${draft.skillBbBText}
                onInput=${(e) => setDraft({ ...draft, skillBbBText: e.target.value })}></textarea>
            </div>
          </div>

          ${draft.useCustomKit ? html`
            <div style="margin-bottom:10px">
              <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px">
                <div class="chips">
                  ${SKILL_TEMPLATES.map((tpl) => html`
                    <button type="button" class="btn sm" onClick=${() => applySkillTemplate(tpl)}>${tpl.name}</button>
                  `)}
                </div>
                <div style="display:flex;gap:6px">
                  <button type="button" class="btn sm gold" onClick=${copyAiPrompt}>📋 复制 AI 写技能提示词</button>
                  <button type="button" class="btn sm" onClick=${checkKitSyntax}>✓ 校验 JS 语法</button>
                </div>
              </div>

              ${kitCheckMsg && html`
                <div class=${`toast-banner ${kitCheckMsg.ok ? 'ok' : 'err'}`} style="margin-bottom:8px;padding:6px 10px;font-size:12px">
                  ${kitCheckMsg.text}
                </div>
              `}

              <textarea
                class="code-area"
                spellcheck="false"
                value=${draft.kitSource}
                onInput=${(e) => setDraft({ ...draft, kitSource: e.target.value })}
                placeholder="在此粘贴 export default function(bb, chess, def) { ... }"
              ></textarea>
            </div>
          ` : html`
            <div style="font-size:12.5px;color:var(--text-lo);background:var(--bg-0);padding:10px 12px;border-radius:6px;border:1px solid var(--line)">
              💡 <b>免代码模式已开启</b>：引擎将通过 <code>generic.js</code> 自动识别上方黑板 <code>bb</code> 中的标准键（例如 <code>{"atk": 0.8, "def": 0.5, "attack_speed": 40, "attack@atk_scale": 2.0, "attack@max_target": 3, "attack@stun": 1.5, "hp_recovery_per_sec": 40}</code>），无需手写任何 JS 即可生效！
            </div>
          `}
        </section>
      </main>

      <!-- ==================== RIGHT PREVIEW & ASSET PANE ==================== -->
      <aside class="right-pane">
        <div style="display:flex;align-items:center;justify-content:space-between">
          <div class="card-title">🎨 棋盘实时对齐预览 & 素材上传</div>
        </div>

        <${ChibiPreviewCanvas} draft=${draft} setDraft=${setDraft} />

        <!-- Chibi Mode Selector -->
        <div class="card" style="padding:12px;margin:0">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
            <span style="font-weight:700;font-size:13px">战场 Q 版小人模式</span>
            <div class="tab-bar">
              <button type="button" class=${`tab-btn ${draft.chibiMode === 'sprite' ? 'active' : ''}`}
                onClick=${() => setDraft({ ...draft, chibiMode: 'sprite' })}>上传 GIF / PNG</button>
              <button type="button" class=${`tab-btn ${draft.chibiMode === 'spine' ? 'active' : ''}`}
                onClick=${() => setDraft({ ...draft, chibiMode: 'spine' })}>借用原版小人</button>
            </div>
          </div>

          ${draft.chibiMode === 'sprite' ? html`
            <div class="chibi-slots">
              ${[
                ['idle', 'idle', '待机小人 Idle (必选)', '支持透明 GIF(自动网格拆帧) / PNG'],
                ['attack', 'attack', '普攻动作 Attack (可选)', '未传则自动朝敌人冲刺挥击'],
                ['skillAnim', 'skill', '技能动作 Skill (可选)', '未传则自动开启脚底流光光环'],
                ['die', 'die', '阵亡倒地 Die (可选)', '未传则自动侧躺等待重部署'],
                ['back', 'back', '背面小人 Back (可选)', '朝上部署时显示，未传用正面'],
              ].map(([uploadSlot, stateKey, title, sub]) => {
                const val = draft.chibiSlots[stateKey];
                return html`
                  <div class=${`chibi-slot-row ${val ? 'filled' : ''}`}>
                    <div style="min-width:0;flex:1">
                      <div class="slot-title">${title}</div>
                      <div class="slot-sub">${val ? describeChibiSlot(val) : sub}</div>
                    </div>
                    <div style="display:flex;gap:4px">
                      <label class="btn sm">
                        上传
                        <input type="file" accept="image/gif,image/png,image/webp" style="display:none"
                          onChange=${(e) => { handleAssetUpload(uploadSlot, e.target.files?.[0]); e.target.value = ''; }} />
                      </label>
                      ${val && stateKey !== 'idle' && html`
                        <button type="button" class="btn sm danger"
                          onClick=${() => setDraft({ ...draft, chibiSlots: { ...draft.chibiSlots, [stateKey]: null } })}>✕</button>
                      `}
                    </div>
                  </div>
                `;
              })}
            </div>
          ` : html`
            <div class="field">
              <label>选择要借用的官方干员 Spine 骨骼模型</label>
              <select value=${draft.borrowedSpineId}
                onChange=${(e) => setDraft({ ...draft, borrowedSpineId: e.target.value })}>
                ${catalog.existingSpines.map((s) => html`
                  <option value=${s.charId}>${s.name} (${s.profession} · ${s.subProfessionName})</option>
                `)}
              </select>
            </div>
          `}
        </div>

        <!-- Avatar / Portrait / Skill Icon Uploads -->
        <div class="card" style="padding:12px;margin:0">
          <div style="font-weight:700;font-size:13px;margin-bottom:10px">头像、半身立绘与技能图标 (PNG / WebP / JPG)</div>
          <div class="slot-grid">
            ${[
              ['avatar', 'avatarUrl', '头像 Avatar', '商店/备战席'],
              ['portrait', 'portraitUrl', '立绘 Portrait', '干员详情卡'],
              ['skill', 'skillIconUrl', '技能图标', '128×128 推荐'],
            ].map(([slot, field, title, sub]) => html`
              <div class=${`slot-card ${draft[field] ? 'filled' : ''}`}>
                <img class="slot-preview" src=${draft[field] || 'data:,'} alt="" />
                <div class="slot-title">${title}</div>
                <div class="slot-sub">${sub}</div>
                <label class="btn sm" style="width:100%">
                  选择图片
                  <input type="file" accept="image/png,image/webp,image/jpeg,image/gif" style="display:none"
                    onChange=${(e) => { handleAssetUpload(slot, e.target.files?.[0]); e.target.value = ''; }} />
                </label>
              </div>
            `)}
          </div>
        </div>
      </aside>

      <!-- ==================== STICKY SAVE FOOTER ==================== -->
      <div class="save-bar">
        <div style="font-size:12.5px;color:var(--text-mid)">
          落盘目录：<code>custom/operators/${draft.id}/</code> & <code>public/custom-assets/${draft.id}/</code>（原版文件 0 修改）
        </div>
        <div style="display:flex;gap:10px">
          <button type="button" class="btn primary" onClick=${saveAll} disabled=${busy}>
            ${busy ? '处理中...' : '💾 一键保存并热重载到游戏'}
          </button>
        </div>
      </div>
    </div>
  `;
}

render(html`<${EditorApp} />`, document.getElementById('app'));
