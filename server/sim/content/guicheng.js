// Source-authored rules for the four imported bonds and their operator traits.
import { installExtra } from './bonds/regulation.js';
import { install as installGarrisons } from './garrisons/guichengBattle.js';
import { registerMeta as registerGarrisons } from './garrisons/guichengMeta.js';
export function install(battle) {
  battle._guichengCombat = battle.allyUnits.some(u => !!u.def?.raw?.guichengSource);
  installGarrisons(battle); installExtra(battle);
}
export function registerMeta(registry) {
  registerGarrisons({ garrison(key, handler) { registry.garrison(`guicheng:${key}`, handler); if (!registry.get(`garrison:${key}`)) registry.garrison(key, handler); } });
  registry.global('guicheng_temporary_layers', {
    onBattleResult(ctx, ev) {
      ctx.setTempLayers(ev?.result?.tempLayerGains || {});
    },
  });
}
