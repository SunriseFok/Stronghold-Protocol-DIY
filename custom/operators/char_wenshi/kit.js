// custom/operators/char_wenshi/kit.js — 温氏（特种·怪杰）天赋与 1/2/3 技能实现（前后端同构纯 ESM）

function isS3Running(unit) {
  return !!(unit && unit.alive && unit.deployed && unit.skill && unit.skill.id === 'skchr_wenshi_3' && unit.skill.active);
}

function getInRangeAlliedOps(battle, unit) {
  const allies = battle.alliesInGrid(unit).filter((a) => a !== unit && a.kind === 'op');
  allies.sort(
    (a, b) => (b.s.taunt - a.s.taunt)
      || ((b.aggroSeq ?? b.deploySeq) - (a.aggroSeq ?? a.deploySeq))
      || (a.id - b.id),
  );
  return allies;
}

function pickWenshiTargets(battle, unit) {
  const maxT = (isS3Running(unit) ? 3 : 1) + Math.max(0, Math.floor(unit.s.maxTargets || 0));
  const picked = getInRangeAlliedOps(battle, unit).slice(0, maxT);
  if (picked.length < maxT) {
    const prof = battle.effectiveProfile(unit);
    const foes = battle.enemiesInKeys(unit.rangeKeys, unit, prof);
    if (unit.blocking && unit.blocking.length) {
      for (const e of battle.blockedTargets(unit, prof)) {
        if (!foes.includes(e)) foes.push(e);
      }
    }
    foes.sort(
      (a, b) => ((b.blockedBy === unit ? 1 : 0) - (a.blockedBy === unit ? 1 : 0))
        || (b.s.taunt - a.s.taunt)
        || (battle.remainingDistance(a) - battle.remainingDistance(b))
        || (a.id - b.id),
    );
    const rem = maxT - picked.length;
    for (let i = 0; i < foes.length && i < rem; i++) picked.push(foes[i]);
  }
  return picked;
}

export default function kit() {
  const s1Spec = {
    kind: 'duration',
    duration: 30,
    mods: { atkPct: 1.0 },
  };

  // 二技能「落炭」：消耗 0｜初始 0｜持续时间无限，默认生效；阻挡数-1，攻击变为二连击，自身获得隐匿
  const s2Spec = {
    kind: 'toggle',
    spCost: 0,
    initSp: 0,
    mods: { blockCnt: -1 },
    flags: { stealth: true },
    attack: { hits: 2 },
    onStart({ battle, unit }) {
      const cap = unit.s.blockCnt;
      if (cap <= 0) {
        battle.releaseBlocked(unit);
        return;
      }
      let used = 0;
      for (let i = 0; i < unit.blocking.length; i++) used += unit.blocking[i].blockWeight ?? 1;
      while (used > cap && unit.blocking.length) {
        const e = unit.blocking.pop();
        if (e.blockedBy === unit) {
          e.blockedBy = null;
          battle._stealthSwitch(e);
        }
        used -= e.blockWeight ?? 1;
      }
    },
  };

  // 三技能「之死靡它」：至多 3 目标（优先友军，不足补打敌人 100% 全额伤害）；鼓舞 25%、攻速 +35；命中友军各回 1 点技力
  const s3Spec = {
    kind: 'duration',
    duration: 20,
    targeting: { maxTargets: 3 },
  };

  return {
    skill: s3Spec,
    skills: {
      'skcom_atk_up[3]': s1Spec,
      skchr_wenshi_2: s2Spec,
      skchr_wenshi_3: s3Spec,
    },
    trait: {
      // 第一天赋「夜诊」：攻击造成法术伤害；攻击我方干员造成 15% 攻击力法术伤害，攻击敌方保持 100% 全额法术伤害
      dmgType: 'arts',
      dmgMul: (_battle, _u, target) => (target && target.side === 'ally' ? 0.15 : 1),
    },
    talents: [
      {
        name: '夜诊',
      },
      {
        name: '请罪',
      },
    ],

    install(battle, unit) {
      const qingzuiKey = `wenshi:t2:qingzui:${unit.id}`;
      let lastAtkPct = NaN;

      // 第二天赋「请罪」：初始攻击力 -50%，生命每损失 1% 攻击力 +2.5%（生命值为 1 时达到 +200%）
      const syncQingzui = () => {
        if (!unit.alive || !unit.deployed) return;
        const maxHp = Math.max(1, unit.s.maxHp);
        const lostPct = unit.hp <= 1
          ? 100
          : Math.min(100, Math.max(0, ((maxHp - unit.hp) / maxHp) * 100));
        const atkPct = -0.5 + 0.025 * lostPct;
        if (Math.abs(atkPct - lastAtkPct) <= 1e-6 && unit.hasBuff(qingzuiKey)) return;
        lastAtkPct = atkPct;
        battle.addBuff(unit, {
          key: qingzuiKey,
          source: unit,
          mods: { atkPct },
          refresh: 'replace',
          tags: ['talent'],
        });
      };

      battle.on('deploy', ({ unit: u }) => {
        if (u !== unit) return;
        lastAtkPct = NaN;
        syncQingzui();
        // 二技能「落炭」部署即默认开启（同时计入 1 次无限持续主动技能开启）
        if (unit.skill && unit.skill.id === 'skchr_wenshi_2' && !unit.skill.active) {
          unit.skill.activate('deploy');
        }
      }, { owner: unit });

      battle.on('damaged', ({ target }) => {
        if (target === unit) syncQingzui();
      }, { owner: unit });

      battle.on('heal', ({ target }) => {
        if (target === unit) syncQingzui();
      }, { owner: unit });

      // 优先选择范围内我方干员（S3 至多 3 目标，友军不足时补打范围内敌人）
      battle.on('beforeAttack', (ctx) => {
        if (ctx.attacker !== unit) return;
        syncQingzui();
        const picked = pickWenshiTargets(battle, unit);
        if (picked.length) ctx.targets = picked;
      }, { owner: unit });

      // 攻击命中我方干员后赋予鼓舞（最终加算 atkFinal）与攻速（不叠加，刷新 4 秒）；S3 额外为命中友军恢复 1 点技力
      battle.on('attack', ({ attacker, targets }) => {
        if (attacker !== unit || !Array.isArray(targets)) return;
        syncQingzui();
        const s3 = isS3Running(unit);
        const inspireVal = unit.s.atk * (s3 ? 0.25 : 0.15);
        const aspdBonus = s3 ? 35 : 20;
        const seen = new Set();
        for (let i = 0; i < targets.length; i++) {
          const t = targets[i];
          if (!t || seen.has(t)) continue;
          seen.add(t);
          if (t.side !== 'ally' || t.kind !== 'op' || !t.alive || !t.deployed) continue;
          battle.addBuff(t, {
            key: 'wenshi:yezhen',
            source: unit,
            duration: 4,
            refresh: 'replace',
            visible: true,
            mods: { atkFinal: inspireVal, aspd: aspdBonus },
            tags: ['talent', 'inspire'],
          });
          if (s3 && t.skill) {
            t.skill.gainSp(1, 'skill');
          }
        }
      }, { owner: unit });

      // 当范围内没有敌人但存在我方干员时，原版索敌不会主动挥刀，此处驱动对友军的正常攻击与自动开技循环
      battle.on('tick', () => {
        syncQingzui();
        if (!unit.canAct || unit.s.flags.disarm || unit.atkCd > 0) return;
        const allies = getInRangeAlliedOps(battle, unit);
        if (!allies.length) return;
        const sk = unit.skill;
        if (
          sk
          && sk.ready
          && !unit.s.flags.silence
          && !(sk.active && sk.isTimed)
          && !sk.pending
          && !sk.opCooling
        ) {
          sk.activate('DEFAULT');
        }
        const picked = pickWenshiTargets(battle, unit);
        if (picked.length && battle.forceAttack(unit, picked)) {
          unit.atkCd = Math.max(unit.atkCd, unit.s.interval);
        }
      }, { owner: unit });
    },
  };
}
