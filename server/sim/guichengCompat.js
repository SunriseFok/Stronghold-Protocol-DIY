// Keep the original host's attack/profile contracts for its existing units.
export function isGuichengUnit(u) {
  return !!(u?.def?.raw?.guichengSource || u?.ownerUnit?.def?.raw?.guichengSource || u?.mem?.lethaniaPursuit);
}
