// custom/operators/char_weishi/kit.js — 惟时（近卫·收割者）天赋与 1/2/3 技能实现（前后端同构纯 ESM）

function totalBarrierOf(u) {
  if (!u || !Array.isArray(u.buffs)) return 0;
  let sum = 0;
  for (let i = 0; i < u.buffs.length; i++) {
    const bf = u.buffs[i];
    if (bf && bf.shield > 0) sum += bf.shield;
  }
  return sum;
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

  // 三技能「终刻」（攻击回复｜自动触发｜初始 0｜消耗 6）：
  // 下次攻击变为单次 600% 物理伤害重斩（攻击范围内所有敌人）；若此次攻击击倒至少一名敌人，攻击结束后立即恢复 6 点技力
  const s3Spec = {
    kind: 'instant',
    attack: {
      atkScale: 6.0,
      hits: 1,
      hitsFn: () => 1,
    },
    targeting: {
      allInRange: true,
    },
    onStart({ unit }) {
      unit.mem.weishiS3SlashActive = true;
      unit.mem.weishiS3Killed = false;
    },
    onEnd({ unit, skill, reason }) {
      const killed = !!unit.mem.weishiS3Killed;
      unit.mem.weishiS3SlashActive = false;
      unit.mem.weishiS3Killed = false;
      if (reason !== 'death' && killed && unit.alive && unit.deployed) {
        skill.gainSp(6, 'skill');
      }
    },
  };

  return {
    skill: s3Spec,
    skills: {
      'skcom_atk_up[3]': s1Spec,
      'skcom_quickattack[3]': s2Spec,
      skchr_weishi_3: s3Spec,
    },
    trait: {
      // 二阶段普攻变为二连击；若当前正在释放三技能「终刻」重斩，强制替代为单次重斩（严禁 600% × 2）
      hitsFn: (_battle, u) => {
        if (u.mem && u.mem.weishiS3SlashActive) return 1;
        if (u.skill && u.skill.id === 'skchr_weishi_3' && u.skill.active && u.skill.pending) return 1;
        return u.mem && u.mem.weishiPhase2 ? 2 : 1;
      },
    },
    talents: [
      { name: '白孔雀的来仪' },
      { name: '因死就我' },
    ],

    install(battle, unit) {
      const t1ShieldKey = `weishi:t1:shield:${unit.id}`;
      const phase2Key = `weishi:t2:phase2:${unit.id}`;
      let skipTriggerDamaged = false;

      const resetState = () => {
        unit.mem.weishiPhase2 = false;
        unit.mem.weishiPhase2Damage = 0;
        unit.mem.weishiS3SlashActive = false;
        unit.mem.weishiS3Killed = false;
        skipTriggerDamaged = false;
        unit.negFill = null;
        if (unit.hasBuff(phase2Key)) {
          battle.removeBuff(unit, phase2Key);
          battle._refreshRange(unit);
        }
      };

      const enterPhase2 = ({ fromDamage = true } = {}) => {
        unit.mem.weishiTriggeredSeq = unit.deploySeq;
        unit.mem.weishiPhase2 = true;
        unit.mem.weishiPhase2Damage = 0;
        skipTriggerDamaged = !!fromDamage;

        // 「共商我的死亡」：
        // 1) 攻击范围向前扩大一格 (rangeExtend: 1)
        // 2) 攻击力 +60%、攻击速度 +30、造成的所有伤害提升至 160% (dmgDealtMul: 1.6)
        // 3) 防御力与法术抗性强制归零 (defMul: 0, resMul: 0)，彻底禁止一切回血与收割者特性回血
        battle.addBuff(unit, {
          key: phase2Key,
          source: unit,
          duration: Infinity,
          refresh: 'replace',
          visible: true,
          flags: { noHeal: true, healFree: true },
          mods: {
            rangeExtend: 1,
            atkPct: 0.60,
            aspd: 30,
            dmgDealtMul: 1.6,
            defMul: 0,
            resMul: 0,
            healingTakenMul: 0,
            hpRegen: -1e6,
            hpRegenRatio: -100,
          },
          tags: ['talent', 'phase2'],
        });
        battle._refreshRange(unit);

        // 暴露二阶段积伤进度条供快照渲染
        unit.negFill = () => (unit.mem.weishiPhase2
          ? Math.min(1, (unit.mem.weishiPhase2Damage || 0) / Math.max(1, unit.s.maxHp * 2.2))
          : 0);
      };

      battle.on('deploy', ({ unit: u }) => {
        if (u !== unit) return;
        resetState();
      }, { owner: unit });

      battle.on('death', ({ unit: u }) => {
        if (u !== unit) return;
        resetState();
      }, { owner: unit });

      // 第一天赋「白孔雀的来仪」：每秒回复实时 maxHp * 2% 的屏障，自身回复上限为实时 maxHp * 25%；
      // 若已持有高于 25% maxHp 的外部屏障，绝不覆盖或截断；「共商我的死亡」二阶段状态下依然正常恢复屏障
      battle.every(1, () => {
        if (!unit.alive || !unit.deployed || unit.hidden) return;
        const maxHp = unit.s.maxHp;
        if (!(maxHp > 0)) return;
        const cap = maxHp * 0.25;
        const curTotal = totalBarrierOf(unit);
        if (curTotal >= cap - 1e-9) return;
        const gain = Math.min(maxHp * 0.02, cap - curTotal);
        if (!(gain > 0)) return;
        const ownBuff = unit.findBuff(t1ShieldKey);
        const curOwn = ownBuff && ownBuff.shield > 0 ? ownBuff.shield : 0;
        battle.addBuff(unit, {
          key: t1ShieldKey,
          source: unit,
          shield: curOwn + gain,
          duration: Infinity,
          refresh: 'replace',
          visible: true,
          tags: ['talent', 'shield'],
        });
      }, { owner: unit });

      // 二阶段彻底阻断所有治疗手段（包括自疗、收割者特性、禁疗无视治疗等）
      battle.on('heal', (ctx) => {
        if (ctx && ctx.target === unit && unit.mem.weishiPhase2) {
          ctx.amount = 0;
        }
      }, { owner: unit, priority: 100 });

      // 三技能「终刻」重斩期间击倒敌人记录，以及常态被直接击倒（如奈何「贤医」）时触发「因死就我」进入二阶段
      battle.on('kill', (kctx) => {
        if (!kctx) return;
        const { killer, victim } = kctx;
        if (victim === unit && unit.alive && unit.deployed) {
          if (!unit.mem.weishiPhase2 && unit.mem.weishiTriggeredSeq !== unit.deploySeq) {
            enterPhase2({ fromDamage: false });
            unit.hp = 1;
            kctx.stopPropagation = true;
            return;
          }
        }
        if (killer !== unit || !victim || victim.side !== 'enemy') return;
        if (
          unit.mem.weishiS3SlashActive
          || (unit.skill && unit.skill.id === 'skchr_weishi_3' && unit.skill.active && unit.skill.pending)
        ) {
          unit.mem.weishiS3Killed = true;
        }
      }, { owner: unit, priority: 1000 });

      // 第二天赋「因死就我」致命伤拦截与二阶段 220% 实时 maxHp 积伤判定
      battle.on('fatal', (fctx) => {
        if (!fctx || fctx.unit !== unit || fctx.prevented) return;
        if (!unit.mem.weishiPhase2) {
          if (unit.mem.weishiTriggeredSeq === unit.deploySeq) return;
          fctx.prevented = true;
          enterPhase2();
          return;
        }
        // 已在二阶段：检查本次过盾/减伤后的实际伤害累加后是否达到实时 maxHp * 220%
        const incoming = Number.isFinite(fctx.amount) ? Math.max(0, fctx.amount) : 0;
        const nextTotal = (unit.mem.weishiPhase2Damage || 0) + incoming;
        const limit = unit.s.maxHp * 2.2;
        if (nextTotal < limit - 1e-9) {
          fctx.prevented = true;
        }
      }, { owner: unit, priority: 50 });

      battle.on('damaged', (ctx) => {
        if (!ctx || ctx.target !== unit || !unit.mem.weishiPhase2) return;
        if (ctx.type === 'element') return; // 元素损伤条积累不属于实际生命伤害
        if (skipTriggerDamaged) {
          // 触发转阶段的那次致命攻击及其溢出伤害不计入二阶段积伤
          skipTriggerDamaged = false;
          if (unit.alive && unit.hp > 1) unit.hp = 1;
          return;
        }
        const actual = Number.isFinite(ctx.amount) ? Math.max(0, ctx.amount) : 0;
        if (actual > 0) {
          unit.mem.weishiPhase2Damage = (unit.mem.weishiPhase2Damage || 0) + actual;
        }
        if (unit.alive) {
          if (unit.hp > 1) unit.hp = 1;
          if (unit.mem.weishiPhase2Damage >= unit.s.maxHp * 2.2 - 1e-9) {
            unit.hp = 0;
            battle.kill(unit, ctx.credit ?? ctx.source ?? null);
          }
        }
      }, { owner: unit, priority: -50 });

      battle.on('tick', () => {
        if (unit.alive && unit.deployed && unit.mem.weishiPhase2 && unit.hp > 1) {
          unit.hp = 1;
        }
      }, { owner: unit });
    },
  };
}
