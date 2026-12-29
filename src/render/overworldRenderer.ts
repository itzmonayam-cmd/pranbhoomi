// Grounded 2.5D Overworld Renderer (1280x720 logical, DPR <= 1.5 capped 60 fps)
// Optimizations:
// - Pre-renders static horizon-split 0.24x parallax sky + 1.0x locked floor + 6px feathered join onto an
//   opaque offscreen canvas and only redraws when cameraX or zoneId changes.
// - Uses pre-scaled sprite surfaces & pre-baked glow/shadow stamps (zero per-frame gradient allocations).
// - Zero-allocation in-place Y-sort buffer and fixed-size object pools for rain/fireflies, shards, and pulses.

import {
  GAME_SPEC,
  ZONES_DATA,
  getActiveZoneProps,
  getDepthScaleForZ,
  type GameState,
  type NearbyInteractable,
  type ZoneDef,
  type ZoneId,
  type ZonePropDef,
  type ZonePropKind,
} from '../sim';
import { assetLoader, type DrawableAsset } from './assetLoader';

interface AtmoParticle {
  active: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  phase: number;
  alpha: number;
}

interface BurstShard {
  active: boolean;
  worldX: number;
  worldY: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  life: number;
  maxLife: number;
}

interface HealPulse {
  active: boolean;
  worldX: number;
  worldZ: number;
  progress: number;
}

interface SortSlot {
  isHero: boolean;
  z: number;
  prop: ZonePropDef | null;
}

const PROP_BASE_HEIGHT: Record<ZonePropKind, number> = {
  mentor_shrine: 196,
  lantern_heal: 186,
  pillar: 224,
  clay_pot: 96,
  tall_reeds: 148,
  ward_stone: 238,
};

const HERO_BASE_HEIGHT = 152;
const MAX_ATMO_POOL = 44;
const MAX_SHARD_POOL = 24;
const MAX_PULSE_POOL = 4;
const MAX_SORT_SLOTS = 32;
const SHARD_COLORS = ['#c85634', '#9e3b20', '#f5deb8', '#e3964a', '#592012'];

function isCompactMobileViewport(): boolean {
  if (typeof window === 'undefined') return false;
  return window.innerWidth <= 960 || window.matchMedia?.('(pointer: coarse)').matches === true;
}

export class OverworldRenderer {
  private readonly particlePool: AtmoParticle[];
  private activeParticleCount = 0;
  private particleZone: ZoneId | null = null;

  private readonly shardPool: BurstShard[];
  private shardCursor = 0;

  private readonly pulsePool: HealPulse[];
  private pulseCursor = 0;

  private readonly sortSlots: SortSlot[];
  private readonly sortView: SortSlot[] = [];

  private cachedActiveProps: ZonePropDef[] = [];
  private cachedPropsZone: ZoneId | null = null;
  private cachedBrokenCount = -1;

  private walkAnimTime = 0;
  private totalTime = 0;
  private clickTarget: { worldX: number; worldZ: number; pulse: number } | null = null;

  // Offscreen static backdrop layer (only redrawn when zoneId or rounded cameraX changes!)
  private backdropCacheCanvas: HTMLCanvasElement | null = null;
  private backdropCacheCtx: CanvasRenderingContext2D | null = null;
  private cachedBackdropZone: ZoneId | null = null;
  private cachedBackdropCamX = -999999;
  private cachedBackdropSrc: DrawableAsset | null = null;

  private featherStripCanvas: HTMLCanvasElement | null = null;
  private featherStripCtx: CanvasRenderingContext2D | null = null;
  private featherMaskCanvas: HTMLCanvasElement | null = null;

  constructor() {
    this.particlePool = Array.from({ length: MAX_ATMO_POOL }, () => ({
      active: false,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      size: 2,
      phase: 0,
      alpha: 0.5,
    }));

    this.shardPool = Array.from({ length: MAX_SHARD_POOL }, () => ({
      active: false,
      worldX: 0,
      worldY: 0,
      vx: 0,
      vy: 0,
      size: 5,
      color: SHARD_COLORS[0],
      life: 0,
      maxLife: 0.55,
    }));

    this.pulsePool = Array.from({ length: MAX_PULSE_POOL }, () => ({
      active: false,
      worldX: 0,
      worldZ: 0,
      progress: 0,
    }));

    this.sortSlots = Array.from({ length: MAX_SORT_SLOTS }, () => ({
      isHero: false,
      z: 0,
      prop: null,
    }));
  }

  public setClickTarget(worldX: number, worldZ: number): void {
    if (!this.clickTarget) {
      this.clickTarget = { worldX, worldZ, pulse: 0 };
    } else {
      this.clickTarget.worldX = worldX;
      this.clickTarget.worldZ = worldZ;
      this.clickTarget.pulse = 0;
    }
  }

  public clearClickTarget(): void {
    this.clickTarget = null;
  }

  public spawnPotBreakBurst(worldX: number, worldZ: number): void {
    for (let i = 0; i < 12; i++) {
      const slot = this.shardPool[this.shardCursor];
      this.shardCursor = (this.shardCursor + 1) % MAX_SHARD_POOL;
      const angle = (i / 12) * Math.PI * 2 + (i % 3) * 0.2;
      const speed = 55 + (i % 5) * 26;
      slot.active = true;
      slot.worldX = worldX;
      slot.worldY = worldZ - 26;
      slot.vx = Math.cos(angle) * speed;
      slot.vy = Math.sin(angle) * speed * 0.55 - 95;
      slot.size = 5 + (i % 4) * 2;
      slot.color = SHARD_COLORS[i % SHARD_COLORS.length];
      slot.life = 0;
      slot.maxLife = 0.52;
    }
  }

  public spawnLanternHealPulse(worldX: number, worldZ: number): void {
    const slot = this.pulsePool[this.pulseCursor];
    this.pulseCursor = (this.pulseCursor + 1) % MAX_PULSE_POOL;
    slot.active = true;
    slot.worldX = worldX;
    slot.worldZ = worldZ;
    slot.progress = 0;
  }

  public update(dt: number, state: GameState): void {
    const clampedDt = Math.min(GAME_SPEC.maxDt, Math.max(0, dt));
    this.totalTime += clampedDt;
    if (state.player.moving) {
      this.walkAnimTime += clampedDt * 8.5;
    } else {
      this.walkAnimTime = 0;
    }

    const zone = ZONES_DATA[state.player.zoneId];
    if (this.particleZone !== zone.id) {
      this.initAtmosphere(zone);
    }
    this.updateAtmosphere(clampedDt, zone);

    for (let i = 0; i < MAX_SHARD_POOL; i++) {
      const s = this.shardPool[i];
      if (!s.active) continue;
      s.life += clampedDt;
      if (s.life >= s.maxLife) {
        s.active = false;
        continue;
      }
      s.worldX += s.vx * clampedDt;
      s.worldY += s.vy * clampedDt;
      s.vy += 320 * clampedDt;
    }

    for (let i = 0; i < MAX_PULSE_POOL; i++) {
      const hp = this.pulsePool[i];
      if (!hp.active) continue;
      hp.progress += clampedDt * 1.4;
      if (hp.progress >= 1) {
        hp.active = false;
      }
    }

    if (this.clickTarget) {
      this.clickTarget.pulse += clampedDt * 3.2;
      const dist = Math.hypot(
        state.player.x - this.clickTarget.worldX,
        state.player.z - this.clickTarget.worldZ
      );
      if (dist < 18) {
        this.clickTarget = null;
      }
    }
  }

  private initAtmosphere(zone: ZoneDef): void {
    this.particleZone = zone.id;
    const mobile = isCompactMobileViewport();
    const count =
      zone.atmosphere === 'kalo_borsha_storm'
        ? mobile
          ? 28
          : 42
        : mobile
          ? 18
          : 26;
    this.activeParticleCount = Math.min(MAX_ATMO_POOL, count);

    for (let i = 0; i < MAX_ATMO_POOL; i++) {
      const p = this.particlePool[i];
      if (i >= this.activeParticleCount) {
        p.active = false;
        continue;
      }
      p.active = true;
      const seed = (i * 73 + 19) % 1000;
      if (zone.atmosphere === 'kalo_borsha_storm') {
        p.x = (seed / 1000) * GAME_SPEC.logicalWidth;
        p.y = (i * 137) % 720;
        p.vx = -140 - (i % 5) * 18;
        p.vy = 480 + (i % 6) * 45;
        p.size = 1.8 + (i % 3) * 0.5;
        p.phase = i * 0.7;
        p.alpha = 0.28 + (i % 4) * 0.07;
      } else if (zone.atmosphere === 'fireflies_mist') {
        p.x = (seed / 1000) * GAME_SPEC.logicalWidth;
        p.y = 180 + ((i * 97) % 500);
        p.vx = (i % 2 === 0 ? 1 : -1) * (12 + (i % 4) * 5);
        p.vy = -6 + (i % 3) * 4;
        p.size = 2.4 + (i % 3) * 1.2;
        p.phase = i * 0.9;
        p.alpha = 0.65;
      } else {
        p.x = (seed / 1000) * GAME_SPEC.logicalWidth;
        p.y = 140 + ((i * 89) % 540);
        p.vx = 10 + (i % 4) * 5;
        p.vy = -18 - (i % 5) * 6;
        p.size = 2.1 + (i % 3) * 1.0;
        p.phase = i * 0.6;
        p.alpha = 0.58;
      }
    }
  }

  private updateAtmosphere(dt: number, zone: ZoneDef): void {
    const W = GAME_SPEC.logicalWidth;
    const H = GAME_SPEC.logicalHeight;
    const isStorm = zone.atmosphere === 'kalo_borsha_storm';
    for (let i = 0; i < this.activeParticleCount; i++) {
      const p = this.particlePool[i];
      p.phase += dt * 2.6;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (!isStorm) {
        p.x += Math.sin(p.phase) * 12 * dt;
      }
      if (p.x < -30) p.x += W + 60;
      else if (p.x > W + 30) p.x -= W + 60;
      if (p.y < -30) p.y += H + 60;
      else if (p.y > H + 30) p.y -= H + 60;
    }
  }

  private getCachedZoneProps(state: GameState, zoneId: ZoneId): ZonePropDef[] {
    const brokenCount = state.zoneMemory[zoneId]?.brokenPropIds.length ?? 0;
    if (this.cachedPropsZone !== zoneId || this.cachedBrokenCount !== brokenCount) {
      this.cachedPropsZone = zoneId;
      this.cachedBrokenCount = brokenCount;
      this.cachedActiveProps = getActiveZoneProps(state, zoneId);
    }
    return this.cachedActiveProps;
  }

  public render(
    ctx: CanvasRenderingContext2D,
    state: GameState,
    nearbyInteractable: NearbyInteractable | null
  ): void {
    const W = GAME_SPEC.logicalWidth;
    const H = GAME_SPEC.logicalHeight;
    const zone = ZONES_DATA[state.player.zoneId];
    const depthSpec = GAME_SPEC.depthPlaneByZone[zone.id];
    const horizonY = depthSpec.horizonY;
    const featherPx = GAME_SPEC.overworld.horizonFeatherPx;
    const camX = Math.round(state.player.cameraX);

    // 1. STATIC HORIZON-SPLIT BACKDROP CACHE (only redrawn when zone or camX changes!)
    const backdrop = assetLoader.getAsset(zone.backdrop);
    if (
      !this.backdropCacheCanvas ||
      this.cachedBackdropZone !== zone.id ||
      this.cachedBackdropCamX !== camX ||
      this.cachedBackdropSrc !== backdrop
    ) {
      this.ensureBackdropCache(backdrop, zone.id, camX, horizonY, featherPx, W, H);
    }
    if (this.backdropCacheCanvas) {
      ctx.drawImage(this.backdropCacheCanvas, 0, 0);
    }

    // 2. 1.0x WORLD-LOCKED ENCOUNTER PATCH HIGHLIGHTS & EXIT MARKERS (culled to viewport)
    this.drawWorldGroundMarkers(ctx, zone, state, camX, horizonY);

    // 3. CLICK-TO-WALK RING & HEAL PULSES (1.0x world space, viewport-culled)
    if (this.clickTarget) {
      const sx = Math.round(this.clickTarget.worldX - camX);
      if (sx >= -60 && sx <= W + 60) {
        const sy = Math.round(this.clickTarget.worldZ);
        const frac = this.clickTarget.pulse % 1;
        const r = 14 + frac * 16;
        ctx.save();
        ctx.strokeStyle = `rgba(245, 204, 108, ${(1 - frac) * 0.85})`;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.ellipse(sx, sy, r, r * 0.42, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    for (let i = 0; i < MAX_PULSE_POOL; i++) {
      const hp = this.pulsePool[i];
      if (!hp.active) continue;
      const sx = Math.round(hp.worldX - camX);
      if (sx < -150 || sx > W + 150) continue;
      const sy = Math.round(hp.worldZ);
      const r = 24 + hp.progress * 115;
      ctx.save();
      ctx.strokeStyle = `rgba(255, 224, 128, ${(1 - hp.progress) * 0.9})`;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.ellipse(sx, sy, r, r * 0.4, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 4. ZERO-ALLOCATION IN-PLACE Y-SORTED ENTITIES WITH VIEWPORT CULLING
    const activeProps = this.getCachedZoneProps(state, zone.id);
    this.sortView.length = 0;
    let slotIdx = 0;

    for (let i = 0; i < activeProps.length && slotIdx < MAX_SORT_SLOTS - 1; i++) {
      const prop = activeProps[i];
      const screenX = prop.x - camX;
      // Early viewport cull before adding to Y-sort queue
      if (screenX < -180 || screenX > W + 180) continue;
      const slot = this.sortSlots[slotIdx++];
      slot.isHero = false;
      slot.z = prop.z;
      slot.prop = prop;
      this.sortView.push(slot);
    }

    const heroSlot = this.sortSlots[slotIdx++];
    heroSlot.isHero = true;
    heroSlot.z = state.player.z;
    heroSlot.prop = null;
    this.sortView.push(heroSlot);

    this.sortView.sort((a, b) => a.z - b.z);

    for (let i = 0; i < this.sortView.length; i++) {
      const ent = this.sortView[i];
      if (ent.isHero) {
        this.drawHeroEntity(ctx, state, zone.id, camX);
      } else if (ent.prop) {
        this.drawPropEntity(ctx, ent.prop, zone.id, camX, state, nearbyInteractable);
      }
    }

    // 5. POOLED POT BREAK CLAY DEBRIS SHARDS (culled)
    ctx.save();
    for (let i = 0; i < MAX_SHARD_POOL; i++) {
      const s = this.shardPool[i];
      if (!s.active) continue;
      const sx = Math.round(s.worldX - camX - s.size * 0.5);
      if (sx < -24 || sx > W + 24) continue;
      ctx.globalAlpha = Math.max(0, 1 - s.life / s.maxLife);
      ctx.fillStyle = s.color;
      ctx.fillRect(sx, Math.round(s.worldY - s.size * 0.5), s.size, s.size);
    }
    ctx.restore();

    // 6. ZONE ATMOSPHERIC PARTICLES
    this.drawAtmosphere(ctx, zone, W);

    // 7. FLOATING WORLD-SPACE INTERACT PROMPT PILL
    if (nearbyInteractable) {
      this.drawInteractPrompt(ctx, nearbyInteractable, zone.id, camX);
    }
  }

  private ensureBackdropCache(
    backdrop: DrawableAsset,
    zoneId: ZoneId,
    camX: number,
    horizonY: number,
    featherPx: number,
    W: number,
    H: number
  ): void {
    if (!this.backdropCacheCanvas) {
      this.backdropCacheCanvas = document.createElement('canvas');
      this.backdropCacheCanvas.width = W;
      this.backdropCacheCanvas.height = H;
      this.backdropCacheCtx = this.backdropCacheCanvas.getContext('2d', { alpha: false });
    }
    if (!this.backdropCacheCtx) return;

    this.cachedBackdropZone = zoneId;
    this.cachedBackdropCamX = camX;
    this.cachedBackdropSrc = backdrop;

    const bCtx = this.backdropCacheCtx;
    const srcW = backdrop.width || 1280;
    const srcH = backdrop.height || 720;
    const srcHorizonY = Math.round((horizonY / H) * srcH);

    // A) Upper background above horizonY drifting at exact 0.24x parallax
    const farOffset = Math.round(camX * GAME_SPEC.overworld.farParallax);
    const firstFarTile = Math.floor(farOffset / W);
    const lastFarTile = Math.floor((farOffset + W) / W);

    for (let tile = firstFarTile; tile <= lastFarTile; tile++) {
      const dstX = tile * W - farOffset;
      const mirror = Math.abs(tile) % 2 === 1;
      if (mirror) {
        bCtx.save();
        bCtx.translate(dstX + W, 0);
        bCtx.scale(-1, 1);
        bCtx.drawImage(backdrop, 0, 0, srcW, srcHorizonY, 0, 0, W, horizonY);
        bCtx.restore();
      } else {
        bCtx.drawImage(backdrop, 0, 0, srcW, srcHorizonY, dstX, 0, W, horizonY);
      }
    }

    // B) Walkable floor below horizonY locked at EXACT 1.0x world space (-camX)
    const floorDstH = H - horizonY;
    const floorSrcH = srcH - srcHorizonY;
    const firstFloorTile = Math.floor(camX / W);
    const lastFloorTile = Math.floor((camX + W) / W);

    for (let tile = firstFloorTile; tile <= lastFloorTile; tile++) {
      const dstX = tile * W - camX;
      const mirror = Math.abs(tile) % 2 === 1;
      if (mirror) {
        bCtx.save();
        bCtx.translate(dstX + W, 0);
        bCtx.scale(-1, 1);
        bCtx.drawImage(backdrop, 0, srcHorizonY, srcW, floorSrcH, 0, horizonY, W, floorDstH);
        bCtx.restore();
      } else {
        bCtx.drawImage(backdrop, 0, srcHorizonY, srcW, floorSrcH, dstX, horizonY, W, floorDstH);
      }
    }

    // C) Smooth 6px feathered alpha join using pre-baked linear alpha mask canvas
    const halfF = Math.max(3, Math.round(featherPx));
    const stripH = halfF * 2;
    if (!this.featherStripCanvas) {
      this.featherStripCanvas = document.createElement('canvas');
      this.featherStripCanvas.width = W;
      this.featherStripCanvas.height = stripH;
      this.featherStripCtx = this.featherStripCanvas.getContext('2d');

      this.featherMaskCanvas = document.createElement('canvas');
      this.featherMaskCanvas.width = 8;
      this.featherMaskCanvas.height = stripH;
      const mCtx = this.featherMaskCanvas.getContext('2d')!;
      const mask = mCtx.createLinearGradient(0, 0, 0, stripH);
      mask.addColorStop(0, 'rgba(0,0,0,1)');
      mask.addColorStop(1, 'rgba(0,0,0,0)');
      mCtx.fillStyle = mask;
      mCtx.fillRect(0, 0, 8, stripH);
    }

    if (this.featherStripCanvas && this.featherStripCtx && this.featherMaskCanvas) {
      const fCtx = this.featherStripCtx;
      const srcStripTop = Math.max(0, Math.round(((horizonY - halfF) / H) * srcH));
      const srcStripH = Math.max(2, Math.round((stripH / H) * srcH));

      fCtx.clearRect(0, 0, W, stripH);
      fCtx.globalCompositeOperation = 'source-over';
      for (let tile = firstFarTile; tile <= lastFarTile; tile++) {
        const dstX = tile * W - farOffset;
        const mirror = Math.abs(tile) % 2 === 1;
        if (mirror) {
          fCtx.save();
          fCtx.translate(dstX + W, 0);
          fCtx.scale(-1, 1);
          fCtx.drawImage(backdrop, 0, srcStripTop, srcW, srcStripH, 0, 0, W, stripH);
          fCtx.restore();
        } else {
          fCtx.drawImage(backdrop, 0, srcStripTop, srcW, srcStripH, dstX, 0, W, stripH);
        }
      }

      fCtx.globalCompositeOperation = 'destination-in';
      fCtx.drawImage(this.featherMaskCanvas, 0, 0, W, stripH);
      bCtx.drawImage(this.featherStripCanvas, 0, horizonY - halfF);
    }
  }

  private drawWorldGroundMarkers(
    ctx: CanvasRenderingContext2D,
    zone: ZoneDef,
    state: GameState,
    camX: number,
    horizonY: number
  ): void {
    const W = GAME_SPEC.logicalWidth;
    const reedStamp = assetLoader.getGlowStamp('reedPatch');

    for (let i = 0; i < zone.encounterPatches.length; i++) {
      const patch = zone.encounterPatches[i];
      const x0 = patch.xMin - camX;
      const x1 = patch.xMax - camX;
      if (x1 < -20 || x0 > W + 20) continue;
      ctx.drawImage(reedStamp, x0, patch.zMin, x1 - x0, patch.zMax - patch.zMin);
    }

    for (let i = 0; i < zone.exits.length; i++) {
      const exit = zone.exits[i];
      const centerWorldX =
        exit.direction === 'east' ? exit.triggerXMin - 24 : exit.triggerXMax + 24;
      const sx = Math.round(centerWorldX - camX);
      if (sx < -120 || sx > W + 120) continue;

      const sy = Math.round((zone.zMin + zone.zMax) * 0.5);
      const locked = exit.requiresStarter && state.party.length === 0;
      const pulse = 0.7 + 0.3 * Math.sin(this.totalTime * 3.5);
      const targetName = ZONES_DATA[exit.targetZoneId].name;

      ctx.save();
      ctx.fillStyle = locked
        ? 'rgba(180, 95, 72, 0.26)'
        : `rgba(242, 194, 96, ${0.24 * pulse})`;
      ctx.strokeStyle = locked
        ? 'rgba(225, 130, 98, 0.7)'
        : `rgba(255, 226, 138, ${0.82 * pulse})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(sx, sy, 48, 22, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      const label = exit.direction === 'east' ? `${targetName} ▶` : `◀ ${targetName}`;
      ctx.font = '600 13px "Georgia", serif';
      const tw = ctx.measureText(label).width;
      const bx = Math.max(12, Math.min(W - tw - 28, sx - tw * 0.5 - 10));
      const by = Math.max(horizonY + 12, sy - 46);
      ctx.fillStyle = 'rgba(20, 16, 24, 0.86)';
      ctx.strokeStyle = locked ? '#c96f53' : '#e0ad52';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(bx, by, tw + 20, 24, 12);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = locked ? '#f0b6a4' : '#ffe9b8';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, bx + 10, by + 12);
      ctx.restore();
    }
  }

  public static drawTwoLayerContactShadow(
    ctx: CanvasRenderingContext2D,
    screenX: number,
    footZ: number,
    outerRx: number,
    outerRy: number
  ): void {
    // Draws pre-baked two-layer AO shadow stamp with a single drawImage (zero gradient allocation!)
    const stamp = assetLoader.getGlowStamp('shadow');
    ctx.drawImage(stamp, screenX - outerRx, footZ - outerRy, outerRx * 2, outerRy * 2);
  }

  private drawPropEntity(
    ctx: CanvasRenderingContext2D,
    prop: ZonePropDef,
    zoneId: ZoneId,
    camX: number,
    state: GameState,
    nearbyInteractable: NearbyInteractable | null
  ): void {
    const screenX = Math.round(prop.x - camX);
    const depthScale = getDepthScaleForZ(prop.z, zoneId);
    const metrics = assetLoader.getMetrics(prop.sprite);

    const baseH = PROP_BASE_HEIGHT[prop.kind] ?? 150;
    const drawH = baseH * depthScale;
    const drawW = drawH * (metrics.width / Math.max(1, metrics.height));
    const sprite = assetLoader.getPrescaledSprite(prop.sprite, drawW, drawH);

    const shadowRx = Math.max(24, Math.min(72, drawW * 0.48)) * (prop.kind === 'tall_reeds' ? 0.75 : 1);
    const shadowRy = Math.max(9, shadowRx * 0.36);
    OverworldRenderer.drawTwoLayerContactShadow(ctx, screenX, prop.z, shadowRx, shadowRy);

    const isHighlighted = nearbyInteractable?.prop.id === prop.id;
    if (
      prop.kind === 'mentor_shrine' ||
      prop.kind === 'lantern_heal' ||
      prop.kind === 'ward_stone' ||
      isHighlighted
    ) {
      const pulse = 0.75 + 0.25 * Math.sin(this.totalTime * 3.8);
      const isPurified = Boolean(state.storyFlags.lalMatiSealRestored);
      ctx.save();
      ctx.strokeStyle =
        prop.kind === 'ward_stone' && !isPurified
          ? `rgba(198, 92, 255, ${0.46 * pulse})`
          : `rgba(248, 198, 92, ${(isHighlighted ? 0.58 : 0.36) * pulse})`;
      ctx.lineWidth = isHighlighted ? 3 : 2;
      ctx.beginPath();
      ctx.ellipse(screenX, prop.z, shadowRx * 1.18, shadowRy * 1.22, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    let swayRad = 0;
    if (prop.kind === 'tall_reeds') {
      const dx = Math.abs(state.player.x - prop.x);
      if (dx < 80 && Math.abs(state.player.z - prop.z) < 55 && state.player.moving) {
        swayRad = Math.sin(this.totalTime * 11 + prop.x * 0.02) * 0.085;
      } else {
        swayRad = Math.sin(this.totalTime * 2.2 + prop.x * 0.02) * 0.022;
      }
    }

    const sinkPx = GAME_SPEC.overworld.contactShadowSinkPx;
    const anchorY = prop.z + sinkPx;
    const topY = anchorY - drawH * metrics.footYRatio;

    if (swayRad !== 0) {
      ctx.save();
      ctx.translate(screenX, anchorY);
      ctx.rotate(swayRad);
      ctx.drawImage(sprite, -drawW * 0.5, topY - anchorY, drawW, drawH);
      ctx.restore();
    } else {
      ctx.drawImage(sprite, Math.round(screenX - drawW * 0.5), Math.round(topY), Math.round(drawW), Math.round(drawH));
    }

    if (prop.kind === 'mentor_shrine' || prop.kind === 'lantern_heal') {
      const glowY = topY + drawH * 0.32;
      const r = 62 * depthScale;
      ctx.save();
      ctx.globalAlpha = 0.52;
      ctx.drawImage(assetLoader.getGlowStamp('gold'), screenX - r, glowY - r, r * 2, r * 2);
      ctx.restore();
    }
  }

  private drawHeroEntity(
    ctx: CanvasRenderingContext2D,
    state: GameState,
    zoneId: ZoneId,
    camX: number
  ): void {
    const screenX = Math.round(state.player.x - camX);
    const footZ = state.player.z;
    const depthScale = getDepthScaleForZ(footZ, zoneId);

    let spritePath = './assets/heroes/warden_idle.png';
    let bobY = Math.sin(this.totalTime * 2.8) * 1.2;
    if (state.player.moving) {
      const stepPhase = Math.floor(this.walkAnimTime) % 4;
      if (stepPhase === 0) spritePath = './assets/heroes/warden_walk_1.png';
      else if (stepPhase === 2) spritePath = './assets/heroes/warden_walk_2.png';
      bobY = -Math.abs(Math.sin(this.walkAnimTime * Math.PI * 0.5)) * 3.2;
    }

    const metrics = assetLoader.getMetrics(spritePath);
    const drawH = HERO_BASE_HEIGHT * depthScale;
    const drawW = drawH * (metrics.width / Math.max(1, metrics.height));
    const sprite = assetLoader.getPrescaledSprite(spritePath, drawW, drawH);

    OverworldRenderer.drawTwoLayerContactShadow(
      ctx,
      screenX,
      footZ,
      Math.max(26, drawW * 0.48),
      Math.max(10, drawW * 0.18)
    );

    const sinkPx = GAME_SPEC.overworld.contactShadowSinkPx;
    const topY = footZ + sinkPx + bobY - drawH * metrics.footYRatio;

    if (state.player.facing === 'left') {
      ctx.save();
      ctx.translate(screenX, Math.round(topY));
      ctx.scale(-1, 1);
      ctx.drawImage(sprite, Math.round(-drawW * 0.5), 0, Math.round(drawW), Math.round(drawH));
      ctx.restore();
    } else {
      ctx.drawImage(
        sprite,
        Math.round(screenX - drawW * 0.5),
        Math.round(topY),
        Math.round(drawW),
        Math.round(drawH)
      );
    }

    // Warm lantern-orb glow carried by the River Warden via pre-baked stamp
    const lanternOffsetX = state.player.facing === 'right' ? drawW * 0.34 : -drawW * 0.34;
    const lanternY = topY + drawH * 0.38;
    const r = 44 * depthScale;
    ctx.save();
    ctx.globalAlpha = 0.42;
    ctx.drawImage(
      assetLoader.getGlowStamp('gold'),
      screenX + lanternOffsetX - r,
      lanternY - r,
      r * 2,
      r * 2
    );
    ctx.restore();
  }

  private drawAtmosphere(ctx: CanvasRenderingContext2D, zone: ZoneDef, W: number): void {
    ctx.save();
    if (zone.atmosphere === 'kalo_borsha_storm') {
      ctx.strokeStyle = 'rgba(196, 178, 255, 0.28)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      for (let i = 0; i < this.activeParticleCount; i++) {
        const p = this.particlePool[i];
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - 9, p.y + 26);
      }
      ctx.stroke();

      ctx.drawImage(assetLoader.getGlowStamp('stormVignette'), 0, 0, W, 180);
    } else if (zone.atmosphere === 'fireflies_mist') {
      ctx.drawImage(assetLoader.getGlowStamp('mistBand'), 0, 445, W, 110);

      for (let i = 0; i < this.activeParticleCount; i++) {
        const p = this.particlePool[i];
        const glow = 0.4 + 0.6 * Math.abs(Math.sin(p.phase));
        ctx.globalAlpha = p.alpha * glow;
        ctx.fillStyle = '#e0ff76';
        ctx.fillRect(p.x - p.size, p.y - p.size, p.size * 2, p.size * 2);
      }
    } else {
      for (let i = 0; i < this.activeParticleCount; i++) {
        const p = this.particlePool[i];
        const glow = 0.45 + 0.55 * Math.abs(Math.sin(p.phase));
        ctx.globalAlpha = p.alpha * glow;
        ctx.fillStyle = '#ffce6c';
        ctx.fillRect(p.x - p.size, p.y - p.size, p.size * 2, p.size * 2);
      }
    }
    ctx.restore();
  }

  private drawInteractPrompt(
    ctx: CanvasRenderingContext2D,
    nearby: NearbyInteractable,
    zoneId: ZoneId,
    camX: number
  ): void {
    const W = GAME_SPEC.logicalWidth;
    const prop = nearby.prop;
    const screenX = Math.round(prop.x - camX);
    if (screenX < -100 || screenX > W + 100) return;

    const depthScale = getDepthScaleForZ(prop.z, zoneId);
    const propH = (PROP_BASE_HEIGHT[prop.kind] ?? 140) * depthScale;
    const bob = Math.sin(this.totalTime * 4.5) * 3;
    const promptY = Math.max(96, Math.round(prop.z - propH - 18 + bob));

    ctx.save();
    ctx.font = '600 14px "Georgia", serif';
    const text = nearby.promptText;
    const textW = ctx.measureText(text).width;
    const boxW = textW + 28;
    const boxH = 32;
    const boxX = Math.max(16, Math.min(W - boxW - 16, Math.round(screenX - boxW * 0.5)));
    const boxY = promptY - boxH;

    ctx.fillStyle = 'rgba(24, 16, 18, 0.92)';
    ctx.strokeStyle = '#f0be63';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(boxX, boxY, boxW, boxH, 16);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#f0be63';
    ctx.beginPath();
    ctx.moveTo(screenX - 6, boxY + boxH);
    ctx.lineTo(screenX + 6, boxY + boxH);
    ctx.lineTo(screenX, boxY + boxH + 7);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#fff3d6';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, boxX + 14, boxY + boxH * 0.5);
    ctx.restore();
  }
}
