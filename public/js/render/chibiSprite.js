// public/js/render/chibiSprite.js — PixiJS battle chibi actor for static PNGs and unpacked 2D-grid GIF SpriteSheets.
//
// Pure at import time (no PIXI or DOM access until a method/constructor is called, so Node static/unit tests import cleanly).
// Implements the full SpineActor driving contract expected by render/units.js:
//   actor.spine (PIXI.Container with .tint proxy), actor.clipped (false), actor.wantsAttackLunge (bool),
//   setBase('idle'|'move'|'stun'), setSkill(on), setSkillIndex(i), setForm(roles, change, end),
//   attack(interval, once), windUp(interval, lead, once), deploy(), deployElapsed(), die(), revive(),
//   setClipping(on), update(dt), destroy().
//
// Normalization:
//   render/units.js scales `actor.spine` by `sc = pxPerTile * UNIT.modelScale` (where UNIT.modelScale = 1/320, sized for
//   ~384-unit Spine skeletons ≈ 1.2 tiles tall). ChibiSpriteActor normalizes its internal sprite by `(384 / refFrameH) * scale`
//   so ANY resolution PNG or GIF frame defaults to ~1.2 tiles tall at `scale = 1.0`, anchored at bottom-center (0.5, 1.0)
//   with `offsetX` / `offsetY` pixel nudges.

import { fxAtlas } from './textures.js';

const TARGET_SPINE_HEIGHT = 384; // 384 * (1/320) = 1.20 tiles (matches official Spine operator height & headroom 1.18)
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const fin = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/**
 * Normalize a chibi slot record (`"/url.png"` | `{ url }` | `{ sheet, frameW, frameH, cols, frameCount, delays }`).
 * Returns `{ url, frameW, frameH, cols, frameCount, delays }` or null.
 */
export function normalizeChibiSlot(slot) {
  if (typeof slot === 'string' && slot.startsWith('/')) {
    return { url: slot, isSheet: false, frameW: 0, frameH: 0, cols: 1, frameCount: 1, delays: [100] };
  }
  if (!slot || typeof slot !== 'object' || Array.isArray(slot)) return null;
  const sheet = typeof slot.sheet === 'string' && slot.sheet.startsWith('/') ? slot.sheet : null;
  const url = sheet || (typeof slot.url === 'string' && slot.url.startsWith('/') ? slot.url : null);
  if (!url) return null;
  const frameCount = Math.max(1, Math.floor(Number(slot.frameCount ?? slot.frames) || 1));
  const frameW = Math.max(0, Math.floor(Number(slot.frameW ?? slot.frameWidth) || 0));
  const frameH = Math.max(0, Math.floor(Number(slot.frameH ?? slot.frameHeight) || 0));
  const isSheet = !!(sheet && frameCount > 1 && frameW > 0 && frameH > 0);
  const cols = isSheet ? Math.max(1, Math.floor(Number(slot.cols) || frameCount)) : 1;
  const rawDelays = Array.isArray(slot.delays) ? slot.delays : [];
  const delays = Array.from({ length: isSheet ? frameCount : 1 }, (_, i) => Math.max(20, Math.round(Number(rawDelays[i]) || 100)));
  return { url, isSheet, frameW, frameH, cols, frameCount: isSheet ? frameCount : 1, delays };
}

/**
 * Slice a loaded HTMLImageElement / BaseTexture into per-frame PIXI.Textures according to a normalized 2D-grid slot.
 * @param {any} imgOrBase HTMLImageElement or PIXI.BaseTexture
 * @param {ReturnType<typeof normalizeChibiSlot>} slot
 * @returns {{ textures: any[], delaysSec: number[], w: number, h: number, totalDur: number }}
 */
export function buildSlotFrames(imgOrBase, slot) {
  const P = globalThis.PIXI;
  const base = imgOrBase && imgOrBase.isTexture ? imgOrBase.baseTexture
    : (imgOrBase instanceof P.BaseTexture ? imgOrBase : P.BaseTexture.from(imgOrBase));
  const bw = Math.max(1, base.realWidth || base.width || imgOrBase?.naturalWidth || imgOrBase?.width || 1);
  const bh = Math.max(1, base.realHeight || base.height || imgOrBase?.naturalHeight || imgOrBase?.height || 1);

  if (!slot.isSheet || slot.frameCount <= 1) {
    const tex = new P.Texture(base);
    return { textures: [tex], delaysSec: [0.1], w: bw, h: bh, totalDur: 0.1 };
  }

  const fw = Math.min(bw, slot.frameW);
  const fh = Math.min(bh, slot.frameH);
  const cols = Math.max(1, slot.cols);
  const textures = [];
  const delaysSec = [];
  let totalDur = 0;

  for (let i = 0; i < slot.frameCount; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const rx = col * fw;
    const ry = row * fh;
    if (rx + fw > bw || ry + fh > bh) break;
    textures.push(new P.Texture(base, new P.Rectangle(rx, ry, fw, fh)));
    const d = Math.max(0.02, (slot.delays[i] || 100) / 1000);
    delaysSec.push(d);
    totalDur += d;
  }

  if (!textures.length) {
    textures.push(new P.Texture(base));
    delaysSec.push(0.1);
    totalDur = 0.1;
  }
  return { textures, delaysSec, w: fw, h: fh, totalDur };
}

/**
 * Load all configured slots of a chibi manifest entry via `assets.image(url)` and build their frame sets.
 * Resolves to `{ idle, attack?, skill?, die? }` or throws if `idle` fails to load.
 */
export async function loadChibiSlotFrames(entry, loadImage) {
  const names = ['idle', 'attack', 'skill', 'die'];
  const loaded = {};
  await Promise.all(names.map(async (name) => {
    const norm = normalizeChibiSlot(entry[name]);
    if (!norm) return;
    const img = await loadImage(norm.url);
    if (!img) return;
    loaded[name] = buildSlotFrames(img, norm);
  }));
  if (!loaded.idle) throw new Error('chibi idle image unavailable');
  return loaded;
}

export class ChibiSpriteActor {
  /**
   * @param {{ idle: any, attack?: any, skill?: any, die?: any }} slots built frame sets from loadChibiSlotFrames
   * @param {{ scale?: number, offsetX?: number, offsetY?: number }} entry chibi manifest entry
   */
  constructor(slots, entry = {}) {
    const P = globalThis.PIXI;
    this.isChibiSprite = true;
    this.clipped = false;
    this.clipOn = false;
    this.clipPerAttack = false;
    this.entry = entry || {};
    this.slots = slots;

    // When no dedicated attack animation was uploaded, let UnitView also run its 0.12-tile directional attack lunge
    this.wantsAttackLunge = !slots.attack;

    this.userScale = clamp(fin(entry.scale, 1), 0.15, 5);
    this.offsetX = fin(entry.offsetX, 0);
    this.offsetY = fin(entry.offsetY, 0);

    const refH = Math.max(16, slots.idle.h || 128);
    this.normScale = (TARGET_SPINE_HEIGHT / refH) * this.userScale;

    // Root container exposed as `.spine` for SpineActor drop-in compatibility with UnitView & ImpostorAtlas
    const root = new P.Container();
    this.spine = root;

    // Subtle ground/body skill glow when skill is active without a dedicated skill GIF
    let skillHalo = null;
    try {
      const fx = fxAtlas();
      if (fx?.tex?.glow) {
        skillHalo = new P.Sprite(fx.tex.glow);
        skillHalo.anchor.set(0.5, 0.65);
        skillHalo.tint = 0x59f4ca;
        skillHalo.blendMode = P.BLEND_MODES.ADD;
        skillHalo.visible = false;
        root.addChild(skillHalo);
      }
    } catch { /* headless test without canvas */ }
    this.skillHalo = skillHalo;

    const spr = new P.Sprite(slots.idle.textures[0]);
    spr.anchor.set(0.5, 1.0); // Bottom-center feet anchor
    root.addChild(spr);
    this.sprite = spr;

    // Forward `.spine.tint` reads/writes from UnitView onto the inner sprite
    let tintVal = 0xffffff;
    Object.defineProperty(root, 'tint', {
      configurable: true,
      enumerable: true,
      get: () => tintVal,
      set: (v) => { tintVal = v; spr.tint = v; },
    });

    // Animation state machine
    this.base = 'idle';
    this.skillOn = false;
    this.dead = false;
    this.frozen = false;

    this.activeSlotName = 'idle';
    this.frameIdx = 0;
    this.frameElapsed = 0;
    this.loopSlot = true;

    // Procedural fallback timers (seconds in game time)
    this.clock = 0;
    this.deployT = -1;       // 0..0.28 while dropping in
    this.attackPunchT = 0;   // >0 during procedural attack swing
    this.attackClipLeft = 0; // >0 while playing dedicated attack slot
    this.dieFallT = 0;       // 0..0.32 procedural fall tilt when no `die` slot exists

    this._applyPose();
  }

  // ---- SpineActor interface compatibility -------------------------------------------------------------------

  setClipping() {}
  setSkillIndex() {}
  setForm() {}
  dur(name) {
    if (name === 'Die') return this.slots.die ? this.slots.die.totalDur : 0.32;
    return 0;
  }

  setBase(role) {
    this.base = role || 'idle';
    this.frozen = this.base === 'stun';
  }

  setSkill(on) {
    const next = !!on;
    if (next === this.skillOn) return;
    this.skillOn = next;
    if (!this.dead && this.attackClipLeft <= 0) {
      this._selectSlot(next && this.slots.skill ? 'skill' : 'idle', true);
    }
  }

  windUp() {
    return false;
  }

  attack(interval = 1) {
    if (this.dead) return;
    if (this.slots.attack) {
      const slot = this.slots.attack;
      this._selectSlot('attack', false);
      // Speed up attack GIF only if attacks fire faster than the clip's natural duration
      this.attackRate = slot.totalDur > interval * 0.85 ? slot.totalDur / Math.max(0.1, interval * 0.85) : 1;
      this.attackClipLeft = slot.totalDur / this.attackRate;
    } else {
      // Procedural attack punch (paired with UnitView's directional tile lunge)
      this.attackPunchT = 0.22;
    }
  }

  deploy() {
    if (this.dead) this.revive();
    this.deployT = 0;
  }

  deployElapsed() {
    return this.deployT >= 0 && this.deployT < 0.28 ? this.deployT : null;
  }

  die() {
    if (this.dead) return 0.32;
    this.dead = true;
    this.attackClipLeft = 0;
    this.attackPunchT = 0;
    if (this.slots.die) {
      this._selectSlot('die', false);
      return this.slots.die.totalDur;
    }
    this.dieFallT = 0;
    return 0.32;
  }

  revive() {
    this.dead = false;
    this.dieFallT = 0;
    this.attackClipLeft = 0;
    this.attackPunchT = 0;
    this._selectSlot(this.skillOn && this.slots.skill ? 'skill' : 'idle', true);
    this._applyPose();
  }

  _selectSlot(name, loop) {
    const slot = this.slots[name] || this.slots.idle;
    const actualName = this.slots[name] ? name : 'idle';
    if (this.activeSlotName === actualName && this.loopSlot === loop && loop) return;
    this.activeSlotName = actualName;
    this.loopSlot = loop;
    this.frameIdx = 0;
    this.frameElapsed = 0;
    this.sprite.texture = slot.textures[0];
  }

  update(dt) {
    if (!(dt > 0)) return;
    this.clock += dt;

    // 1. Advance deploy bounce
    if (this.deployT >= 0) {
      this.deployT += dt;
      if (this.deployT >= 0.28) this.deployT = -1;
    }

    // 2. Advance dedicated attack clip or procedural attack punch
    if (this.attackClipLeft > 0) {
      this.attackClipLeft -= dt;
      if (this.attackClipLeft <= 0 && !this.dead) {
        this.attackClipLeft = 0;
        this._selectSlot(this.skillOn && this.slots.skill ? 'skill' : 'idle', true);
      }
    }
    if (this.attackPunchT > 0) {
      this.attackPunchT = Math.max(0, this.attackPunchT - dt);
    }

    // 3. Advance death fall
    if (this.dead && !this.slots.die) {
      this.dieFallT = Math.min(0.32, this.dieFallT + dt);
    }

    // 4. Advance sprite sheet frames using per-frame GIF delays
    const slot = this.slots[this.activeSlotName] || this.slots.idle;
    const freezeFrames = this.frozen || (this.dead && !this.slots.die);
    if (!freezeFrames && slot.textures.length > 1) {
      let rate = 1;
      if (this.activeSlotName === 'attack' && this.attackRate > 1) rate = this.attackRate;
      else if (this.skillOn && !this.slots.skill) rate = 1.22; // lively cadence while skill runs on idle GIF
      this.frameElapsed += dt * rate;

      let guard = 0;
      while (guard++ < 16) {
        const curDelay = slot.delaysSec[this.frameIdx] || 0.1;
        if (this.frameElapsed < curDelay) break;
        this.frameElapsed -= curDelay;
        if (this.frameIdx + 1 < slot.textures.length) {
          this.frameIdx++;
        } else if (this.loopSlot) {
          this.frameIdx = 0;
        } else {
          this.frameIdx = slot.textures.length - 1;
          this.frameElapsed = 0;
          break;
        }
      }
      const wantTex = slot.textures[this.frameIdx];
      if (this.sprite.texture !== wantTex) this.sprite.texture = wantTex;
    }

    this._applyPose();
  }

  _applyPose() {
    const slot = this.slots[this.activeSlotName] || this.slots.idle;
    // Keep visual height consistent even if an optional slot has slightly different canvas pixel height
    const slotScale = (TARGET_SPINE_HEIGHT / Math.max(16, slot.h || 128)) * this.userScale;

    let sx = slotScale;
    let sy = slotScale;
    let rot = 0;
    let dy = 0;

    if (this.dead && !this.slots.die) {
      // Smoothly tip onto side and hold knocked-out pose under the redeploy countdown ring
      const k = clamp(this.dieFallT / 0.32, 0, 1);
      const ease = 1 - (1 - k) * (1 - k);
      rot = -Math.PI * 0.44 * ease;
      sy *= 1 - 0.08 * ease;
      dy = 18 * ease;
    } else {
      // Static single-frame PNG gets a gentle breathing bob so it never looks stiff
      if (slot.textures.length === 1 && !this.frozen) {
        const breath = Math.sin(this.clock * 3.1) * 0.022;
        sy *= 1 + breath;
        sx *= 1 - breath * 0.5;
      }
      // Deploy landing squash & stretch
      if (this.deployT >= 0 && this.deployT < 0.28) {
        const p = this.deployT / 0.28;
        if (p < 0.55) {
          const drop = 1 - p / 0.55;
          dy -= drop * 110;
          sy *= 1.08;
          sx *= 0.93;
        } else {
          const reb = Math.sin(((p - 0.55) / 0.45) * Math.PI);
          sy *= 1 - 0.14 * reb;
          sx *= 1 + 0.12 * reb;
        }
      }
      // Procedural attack swing squash & forward tilt
      if (this.attackPunchT > 0) {
        const p = Math.sin((this.attackPunchT / 0.22) * Math.PI);
        rot = 0.14 * p;
        sx *= 1 + 0.09 * p;
        sy *= 1 - 0.06 * p;
      }
    }

    // Offset nudges in normalized Spine units (1 px in offset UI = 1 Spine unit ≈ 1/320 tile)
    this.sprite.position.set(this.offsetX, -this.offsetY + dy);
    this.sprite.scale.set(sx, sy);
    this.sprite.rotation = rot;

    if (this.skillHalo) {
      const showHalo = this.skillOn && !this.dead;
      this.skillHalo.visible = showHalo;
      if (showHalo) {
        const pulse = 0.45 + 0.18 * Math.sin(this.clock * 6.5);
        this.skillHalo.alpha = pulse;
        this.skillHalo.position.set(this.offsetX, -this.offsetY - 110);
        this.skillHalo.scale.set(2.4 * this.userScale, 2.8 * this.userScale);
      }
    }
  }

  destroy() {
    // Only destroy the actor's own display objects, NEVER the shared BaseTextures cached in assets.image
    try {
      this.spine.destroy({ children: true, texture: false, baseTexture: false });
    } catch { /* ignore */ }
  }
}
