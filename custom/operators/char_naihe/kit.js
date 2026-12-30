// custom/operators/char_naihe/kit.js — 奈何（医疗·链愈师）天赋与 1/2/3 技能实现（前后端同构纯 ESM）

const BASE_SHELTER = 0.15;
const WEISHI_BASE_SHELTER = 0.25;
const MAX_SHELTER_CAP = 0.90;

function isWeishiUnit(u) {
  if (!u || u.kind !== 'op') return false;
  const charId = u.def?.charId ?? u.def?.raw?.charId;
  const baseId = u.def?.baseId ?? u.defId;
  return charId === 'char_weishi' || baseId === 'chess_weishi_a' || u.defId === 'chess_weishi_a' || u.defId === 'chess_weishi_b';
}

function hasActiveWeishiOnField(battle) {
  for (let i = 0; i < battle.allyUnits.length; i++) {
    const a = battle.allyUnits[i];
    if (a && a.alive && a.deployed && !a.hidden && isWeishiUnit(a)) return true;
  }
  return false;
}

/** Forward distance along `unit.dir` (> 0 means strictly in front of `unit`). */
function localForwardDelta(unit, target) {
  const ar = target.tileR - unit.tileR;
  const ac = target.tileC - unit.tileC;
  switch (unit.dir) {
    case 'UP': return ar;
    case 'LEFT': return -ac;
    case 'DOWN': return -ar;
    default: return ac;
  }
}

function hasAnyBarrier(u) {
  if (!u || !Array.isArray(u.buffs)) return false;
  for (let i = 0; i < u.buffs.length; i++) {
    const bf = u.buffs[i];
    if (bf && (bf.shield > 1e-9 || bf.shieldHits > 0)) return true;
  }
  return false;
}

function isS3Running(unit) {
  return !!(unit && unit.alive && unit.deployed && unit.skill && unit.skill.id === 'skchr_naihe_3' && unit.skill.active);
}

export default function kit() {
  const s1Spec = {
    kind: 'duration',
    duration: 30,
    mods: { atkPct: 1.0 },
  };

  const s2Spec = {
    kind: 'duration',
    duration: 35,
    mods: { atkPct: 0.45, aspd: 45 },
  };

  const s3Spec = {
    kind: 'duration',
    duration: 80,
    mods: { atkPct: 1.0, aspd: 100 },

    onStart({ battle, unit, skill }) {
      const shieldKey = `naihe:s3:shield:${unit.id}`;
      const xianyiKey = `naihe:s3:xianyi:${unit.id}`;

      // 1. 若场上存在处于常态（尚未进入二阶段「共商我的死亡」）的惟时，无视攻击范围与部署朝向强制优先对其施加「贤医」；
      //    若惟时不在场或已处于二阶段，则回退为原有规则（前方攻击范围内生命上限最高的 1 名我方干员，无友军则跳过）
      const normalWeishiOps = battle.alliesFor(unit).filter(
        (a) => a !== unit && isWeishiUnit(a) && !(a.mem && a.mem.weishiPhase2),
      );
      let marked = null;
      if (normalWeishiOps.length > 0) {
        normalWeishiOps.sort((a, b) => (b.s.maxHp - a.s.maxHp) || (b.deploySeq - a.deploySeq) || (a.id - b.id));
        marked = normalWeishiOps[0];
      } else {
        const inRangeAllies = battle.alliesInGrid(unit);
        const frontOps = inRangeAllies.filter(
          (a) => a !== unit && a.kind === 'op' && localForwardDelta(unit, a) > 0,
        );
        frontOps.sort((a, b) => (b.s.maxHp - a.s.maxHp) || (b.deploySeq - a.deploySeq) || (a.id - b.id));
        marked = frontOps[0] || null;
      }

      if (marked) {
        const markedSeq = marked.deploySeq;
        battle.addBuff(marked, {
          key: xianyiKey,
          source: unit,
          duration: 3,
          refresh: 'replace',
          visible: true,
          tags: ['skill', 'xianyi'],
        });
        battle.after(3, () => {
          if (!marked.alive || !marked.deployed || marked.deploySeq !== markedSeq) return;
          // 参考归溟幽灵鲨二技能「视为被击倒」：不经过伤害与致命伤（无视屏障、无敌及不死/免死类效果），
          // 若目标为傀儡师本体则直接触发替身切换（dollSwitch），否则直接将其击倒（常态惟时由「因死就我」拦截转入二阶段）
          const sw = { unit: marked, reason: 'skill', done: false };
          if (battle.hasHook('dollSwitch')) battle.emit('dollSwitch', sw);
          if (!sw.done && marked.alive && marked.deployed) {
            battle.kill(marked, unit);
          }
          if (typeof unit._naiheSyncAuras === 'function') unit._naiheSyncAuras();
        });
      }

      // 2. 对攻击范围内所有敌人造成 150% 攻击力 + min(30%, 5% * 敌人数) * 目标当前生命值的法术伤害
      const foes = battle.enemiesInKeys(unit.rangeKeys, unit, { canHitFly: true });
      const hpPct = Math.min(0.30, 0.05 * foes.length);
      let maxDealt = 0;
      for (let i = 0; i < foes.length; i++) {
        const foe = foes[i];
        if (!foe || !foe.alive) continue;
        const rawAmt = unit.s.atk * 1.5 + Math.max(0, foe.hp) * hpPct;
        const dealt = battle.dealDamage(unit, foe, {
          amount: rawAmt,
          type: 'arts',
          isSkill: true,
          tags: ['skill'],
        });
        if (dealt > maxDealt) maxDealt = dealt;
      }

      // 3. 为场上所有我方干员提供屏障（技能期间获得的屏障可叠加，总值不超过各干员生命上限的 80%，持续至技能结束）
      if (maxDealt > 0) {
        const dur = Number.isFinite(skill.timeLeft) && skill.timeLeft > 0 ? skill.timeLeft : 80;
        const fieldOps = battle.alliesFor(unit).filter((a) => a.kind === 'op');
        for (let i = 0; i < fieldOps.length; i++) {
          const op = fieldOps[i];
          const cap = op.s.maxHp * 0.8;
          const cur = op.findBuff(shieldKey);
          const curVal = cur && cur.shield > 0 ? cur.shield : 0;
          const nextVal = Math.min(cap, curVal + maxDealt);
          if (nextVal > 0) {
            battle.addBuff(op, {
              key: shieldKey,
              source: unit,
              shield: nextVal,
              duration: dur,
              refresh: 'replace',
              visible: true,
              tags: ['skill', 'shield'],
            });
          }
        }
      }

      if (typeof unit._naiheSyncAuras === 'function') unit._naiheSyncAuras();
    },

    onEnd({ battle, unit }) {
      const shieldKey = `naihe:s3:shield:${unit.id}`;
      const auraKey = `naihe:s3:aura:${unit.id}`;
      for (let i = 0; i < battle.allyUnits.length; i++) {
        const a = battle.allyUnits[i];
        if (!a) continue;
        if (a.hasBuff(shieldKey)) battle.removeBuff(a, shieldKey);
        if (a.hasBuff(auraKey)) battle.removeBuff(a, auraKey);
      }
      if (typeof unit._naiheSyncAuras === 'function') unit._naiheSyncAuras();
    },
  };

  return {
    skill: s3Spec,
    skills: {
      'skcom_atk_up[3]': s1Spec,
      'skcom_quickattack[3]': s2Spec,
      skchr_naihe_3: s3Spec,
    },
    talents: [
      { name: '悬壶天生' },
      { name: '余音' },
    ],

    install(battle, unit) {
      const shelterKey = `naihe:t2:shelter:${unit.id}`;
      const weishiSelfKey = `naihe:t2:weishi_self:${unit.id}`;
      const auraKey = `naihe:s3:aura:${unit.id}`;
      const shieldKey = `naihe:s3:shield:${unit.id}`;
      const appliedShelter = new WeakMap();

      const clearAllAuras = () => {
        if (unit.hasBuff(weishiSelfKey)) battle.removeBuff(unit, weishiSelfKey);
        for (let i = 0; i < battle.allyUnits.length; i++) {
          const a = battle.allyUnits[i];
          if (!a) continue;
          if (a.hasBuff(shelterKey)) battle.removeBuff(a, shelterKey);
          if (a.hasBuff(auraKey)) battle.removeBuff(a, auraKey);
          appliedShelter.delete(a);
        }
      };

      const syncAuras = () => {
        if (!unit.alive || !unit.deployed || unit.hidden) {
          clearAllAuras();
          return;
        }
        const weishiPresent = hasActiveWeishiOnField(battle);
        if (weishiPresent) {
          if (!unit.hasBuff(weishiSelfKey)) {
            battle.addBuff(unit, {
              key: weishiSelfKey,
              source: unit,
              mods: { atkPct: 0.15, aspd: 15 },
              refresh: 'replace',
              tags: ['talent'],
            });
          }
        } else if (unit.hasBuff(weishiSelfKey)) {
          battle.removeBuff(unit, weishiSelfKey);
        }

        const baseShelter = weishiPresent ? WEISHI_BASE_SHELTER : BASE_SHELTER;
        const s3 = isS3Running(unit);
        const inRangeList = battle.alliesInGrid(unit);
        const inRangeSet = new Set(inRangeList);

        for (let i = 0; i < battle.allyUnits.length; i++) {
          const a = battle.allyUnits[i];
          if (!a) continue;
          const activeAlly = a.alive && a.deployed && !a.hidden && a.kind !== 'device' && battle.allySelectable(a, unit);
          const inRange = activeAlly && inRangeSet.has(a);

          // S3 范围内全体我方干员：攻击力 +50%、攻击速度 +50
          if (s3 && inRange && a.kind === 'op') {
            if (!a.hasBuff(auraKey)) {
              battle.addBuff(a, {
                key: auraKey,
                source: unit,
                mods: { atkPct: 0.5, aspd: 50 },
                refresh: 'replace',
                tags: ['skill', 'aura'],
              });
            }
          } else if (a.hasBuff(auraKey)) {
            battle.removeBuff(a, auraKey);
          }

          // 第二天赋「余音」：攻击范围内我方干员 15% 庇护（惟时在场提升至 25%）；
          // S3 期间无屏障 2 倍、拥有屏障 5 倍，最终庇护减伤率强制封顶 90%
          const shielded = activeAlly && hasAnyBarrier(a);
          let shelter = 0;
          if (!s3) {
            if (inRange && a.kind === 'op') shelter = baseShelter;
          } else if (shielded && (inRange || a.kind === 'op')) {
            shelter = Math.min(MAX_SHELTER_CAP, baseShelter * 5);
          } else if (inRange && a.kind === 'op') {
            shelter = Math.min(MAX_SHELTER_CAP, baseShelter * 2);
          }
          if (shelter > MAX_SHELTER_CAP) shelter = MAX_SHELTER_CAP;

          if (shelter > 0) {
            const prev = appliedShelter.get(a);
            if (prev !== shelter || !a.hasBuff(shelterKey)) {
              appliedShelter.set(a, shelter);
              const mul = Math.max(1 - MAX_SHELTER_CAP, 1 - shelter);
              battle.addBuff(a, {
                key: shelterKey,
                source: unit,
                mods: { physTakenMul: mul, artsTakenMul: mul },
                refresh: 'replace',
                tags: ['talent', 'shelter'],
              });
            }
          } else if (a.hasBuff(shelterKey)) {
            appliedShelter.delete(a);
            battle.removeBuff(a, shelterKey);
          }
        }
      };

      unit._naiheSyncAuras = syncAuras;

      // S3 治疗溢出转化屏障：范围内我方干员受到奈何治疗溢出的 50% 转化为屏障，可叠加，上限 80% 生命上限，持续至技能结束
      battle.on('heal', (ctx) => {
        if (!isS3Running(unit)) return;
        if (!ctx || ctx.source !== unit) return;
        if (ctx.opts?.regen || ctx.opts?.mode === 'restore' || ctx.opts?.mode === 'regen') return;
        const t = ctx.target;
        if (!t || !t.alive || !t.deployed || t.kind !== 'op') return;
        const inRange = battle.alliesInGrid(unit).includes(t);
        if (!inRange) return;
        const amt = Number.isFinite(ctx.amount) ? Math.max(0, ctx.amount) : 0;
        const missing = Math.max(0, t.s.maxHp - t.hp);
        const overflow = Math.max(0, amt - missing);
        if (!(overflow > 0)) return;
        const addVal = overflow * 0.5;
        const cap = t.s.maxHp * 0.8;
        const cur = t.findBuff(shieldKey);
        const curVal = cur && cur.shield > 0 ? cur.shield : 0;
        const nextVal = Math.min(cap, curVal + addVal);
        const dur = Number.isFinite(unit.skill.timeLeft) && unit.skill.timeLeft > 0 ? unit.skill.timeLeft : 80;
        if (nextVal > 0) {
          battle.addBuff(t, {
            key: shieldKey,
            source: unit,
            shield: nextVal,
            duration: dur,
            refresh: 'replace',
            visible: true,
            tags: ['skill', 'shield'],
          });
          syncAuras();
        }
      }, { owner: unit, priority: -50 });

      battle.on('deploy', ({ unit: u }) => {
        // 第一天赋「悬壶天生」：部署后立即获得 12 点技力
        if (u === unit && unit.skill) unit.skill.gainSp(12, 'talent');
        if (u && u.side === 'ally') syncAuras();
      }, { owner: unit });

      battle.on('damaged', ({ target }) => {
        if (target && target.side === 'ally') syncAuras();
      }, { owner: unit });

      battle.on('death', ({ unit: u }) => {
        if (u === unit) {
          for (let i = 0; i < battle.allyUnits.length; i++) {
            const a = battle.allyUnits[i];
            if (a && a.hasBuff(shieldKey)) battle.removeBuff(a, shieldKey);
          }
          clearAllAuras();
        } else if (u && u.side === 'ally') {
          syncAuras();
        }
      }, { owner: unit });

      battle.on('tick', () => {
        syncAuras();
        // 医疗默认仅在范围内有受伤友军时触发技能；S3 兼具范围法伤爆发，范围内存在可攻击敌人时也允许自动开启
        const sk = unit.skill;
        if (
          unit.canAct
          && !unit.s.flags.silence
          && sk
          && sk.id === 'skchr_naihe_3'
          && sk.ready
          && !(sk.active && sk.isTimed)
          && !sk.pending
          && !sk.opCooling
        ) {
          if (battle.enemiesInKeys(unit.rangeKeys, unit, { canHitFly: true }).length > 0) {
            sk.activate('DEFAULT');
          }
        }
      }, { owner: unit });
    },
  };
}
