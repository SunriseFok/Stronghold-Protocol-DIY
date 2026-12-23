// custom/operators/char_custom_demo/kit.js — Placeholder custom operator kit ("星芒 / Starflare").
// Runs identically on both Server (Node) and Browser (/custom-kits.js).

export default function starflareKit(bb, chess, def) {
  const atkBonus = Number(bb.atk) || 0.5;
  const aspdBonus = Number(bb.attack_speed) || 30;
  const splashScale = Number(bb.splash_scale) || 0.6;
  const splashRadius = Number(bb.splash_radius) || 1.1;
  const talentAspd = Number(chess?.talents?.[0]?.bb?.attack_speed) || 0;

  return {
    skill: {
      kind: 'duration',
      duration: def.skill?.duration || 15,
      mods: {
        atkPct: atkBonus,
        aspd: aspdBonus,
      },
      onHit({ battle, unit, target }) {
        if (!target || target.side !== 'enemy') return;
        const dmg = unit.s.atk * splashScale;
        battle.fx('aoe', { x: target.x, y: target.y, radius: splashRadius, id: unit.id, skill: def.skill?.id });
        for (const foe of battle.foesInRadius(target.x, target.y, splashRadius)) {
          if (foe.s.flags.untargetable) continue;
          battle.dealDamage(unit, foe, { amount: dmg, type: 'arts', isSkill: true, tags: ['aoe', 'custom_starflare'] });
        }
      },
    },
    talents: [
      {
        install(battle, unit) {
          if (talentAspd > 0) {
            battle.addBuff(unit, {
              key: 'custom:starflare:talent',
              mods: { aspd: talentAspd },
              persist: true,
              allowDead: true,
              tags: ['talent'],
            });
          }
        },
      },
    ],
  };
}
