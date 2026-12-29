// Grounded 2.5D Overworld Renderer (1280x720 logical, DPR-scaled 60 fps)
// Implements Horizon-Split 1.0x Floor Lock, 0.24x upper parallax with 6px feathered join,
// ascending-Z sorting, 0.86x..1.10x depth scaling, Two-Layer AO Contact Shadows (+3px sink),
// zone-specific atmospheric particles, pot-break bursts, and world-space interaction prompts.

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
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  phase: number;
  alpha: number;
}

interface BurstShard {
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
  worldX: number;
  worldZ: number;
  progress: number;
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

export class OverworldRenderer {
  private particles: AtmoParticle[] = [];
  private particleZone: ZoneId | null = null;
  private burstShards: BurstShard[] = [];
  private healPulses: HealPulse[] = [];
  private walkAnimTime = 0;
  private totalTime = 0;
  private clickTarget: { worldX: number; worldZ: number; pulse: number } | null = null;
  private featherStripCanvas: HTMLCanvasElement | null = null;
  private featherStripCtx: CanvasRenderingContext2D | null = null;

  public setClickTarget(worldX: number, worldZ: number): void {
    this.clickTarget = { worldX, worldZ, pulse: 0 };
  }

  public clearClickTarget(): void {
    this.clickTarget = null;
  }

  public spawnPotBreakBurst(worldX: number, worldZ: number): void {
    const colors = ['#c85634', '#9e3b20', '#f5deb8', '#e3964a', '#592012'];
    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2 + (i % 3) * 0.2;
      const speed = 55 + (i % 5) * 26;
      this.burstShards.push({
        worldX,
        worldY: worldZ - 26,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed * 0.55 - 95,
        size: 5 + (i % 4) * 2,
        color: colors[i % colors.length],
        life: 0,
        maxLife: 0.55,
      });
    }
  }

  public spawnLanternHealPulse(worldX: number, worldZ: number): void {
    this.healPulses.push({ worldX, worldZ, progress: 0 });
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

    // Update pot debris bursts
    for (let i = this.burstShards.length - 1; i >= 0; i--) {
      const s = this.burstShards[i];
      s.life += clampedDt;
      s.worldX += s.vx * clampedDt;
      s.worldY += s.vy * clampedDt;
      s.vy += 320 * clampedDt;
      if (s.life >= s.maxLife) {
        this.burstShards.splice(i, 1);
      }
    }

    // Update shrine heal pulses
    for (let i = this.healPulses.length - 1; i >= 0; i--) {
      this.healPulses[i].progress += clampedDt * 1.4;
      if (this.healPulses[i].progress >= 1) {
        this.healPulses.splice(i, 1);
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
    this.particles = [];
    const count = zone.atmosphere === 'kalo_borsha_storm' ? 68 : 38;
    for (let i = 0; i < count; i++) {
      const seed = (i * 73 + 19) % 1000;
      if (zone.atmosphere === 'kalo_borsha_storm') {
        this.particles.push({
          x: (seed / 1000) * GAME_SPEC.logicalWidth,
          y: ((i * 137) % 720),
          vx: -140 - (i % 5) * 18,
          vy: 480 + (i % 6) * 45,
          size: 1.8 + (i % 3) * 0.6,
          phase: i * 0.7,
          alpha: 0.28 + (i % 4) * 0.08,
        });
      } else if (zone.atmosphere === 'fireflies_mist') {
        this.particles.push({
          x: (seed / 1000) * GAME_SPEC.logicalWidth,
          y: 180 + ((i * 97) % 500),
          vx: (i % 2 === 0 ? 1 : -1) * (12 + (i % 4) * 5),
          vy: -6 + (i % 3) * 4,
          size: 2.5 + (i % 3) * 1.3,
          phase: i * 0.9,
          alpha: 0.65,
        });
      } else {
        // lantern_sparks
        this.particles.push({
          x: (seed / 1000) * GAME_SPEC.logicalWidth,
          y: 140 + ((i * 89) % 540),
          vx: 10 + (i % 4) * 5,
          vy: -18 - (i % 5) * 6,
          size: 2.2 + (i % 3) * 1.1,
          phase: i * 0.6,
          alpha: 0.58,
        });
      }
    }
  }

  private updateAtmosphere(dt: number, zone: ZoneDef): void {
    const W = GAME_SPEC.logicalWidth;
    const H = GAME_SPEC.logicalHeight;
    for (const p of this.particles) {
      p.phase += dt * 2.6;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (zone.atmosphere !== 'kalo_borsha_storm') {
        p.x += Math.sin(p.phase) * 12 * dt;
      }
      if (p.x < -30) p.x += W + 60;
      if (p.x > W + 30) p.x -= W + 60;
      if (p.y < -30) p.y += H + 60;
      if (p.y > H + 30) p.y -= H + 60;
    }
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
    const horizonY = depthSpec.horizonY; // 510
    const featherPx = GAME_SPEC.overworld.horizonFeatherPx; // 6
    const camX = Math.round(state.player.cameraX);

    ctx.clearRect(0, 0, W, H);

    // 1. HORIZON-SPLIT 0.24x PARALLAX SKY + EXACT 1.0x LOCKED WALKABLE FLOOR
    const backdrop = assetLoader.getAsset(zone.backdrop);
    this.drawHorizonSplitBackdrop(ctx, backdrop, camX, horizonY, featherPx, W, H);

    // 2. 1.0x WORLD-LOCKED ENCOUNTER PATCH HIGHLIGHTS & EXIT MARKERS
    this.drawWorldGroundMarkers(ctx, zone, state, camX, horizonY);

    // 3. CLICK-TO-WALK RING & HEAL PULSES (1.0x world space)
    if (this.clickTarget) {
      const sx = Math.round(this.clickTarget.worldX - camX);
      const sy = Math.round(this.clickTarget.worldZ);
      const r = 14 + (this.clickTarget.pulse % 1) * 16;
      const a = 1 - (this.clickTarget.pulse % 1);
      ctx.save();
      ctx.strokeStyle = `rgba(245, 204, 108, ${a * 0.85})`;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.ellipse(sx, sy, r, r * 0.42, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    for (const hp of this.healPulses) {
      const sx = Math.round(hp.worldX - camX);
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

    // 4. DEPTH-SORTED ENTITIES (PROPS + HERO) WITH 0.86..1.10x DEPTH SCALE & TWO-LAYER AO SHADOWS
    const activeProps = getActiveZoneProps(state, zone.id);
    type RenderableEntity =
      | { kind: 'prop'; z: number; prop: ZonePropDef }
      | { kind: 'hero'; z: number };

    const entities: RenderableEntity[] = activeProps.map((prop) => ({
      kind: 'prop',
      z: prop.z,
      prop,
    }));
    entities.push({ kind: 'hero', z: state.player.z });

    entities.sort((a, b) => a.z - b.z);

    for (const ent of entities) {
      if (ent.kind === 'prop') {
        this.drawPropEntity(ctx, ent.prop, zone.id, camX, state, nearbyInteractable);
      } else {
        this.drawHeroEntity(ctx, state, zone.id, camX);
      }
    }

    // 5. POT BREAK CLAY DEBRIS SHARDS
    for (const s of this.burstShards) {
      const alpha = 1 - s.life / s.maxLife;
      ctx.save();
      ctx.fillStyle = s.color;
      ctx.globalAlpha = Math.max(0, alpha);
      ctx.fillRect(Math.round(s.worldX - camX - s.size * 0.5), Math.round(s.worldY - s.size * 0.5), s.size, s.size);
      ctx.restore();
    }

    // 6. ZONE ATMOSPHERIC PARTICLES & LIGHTING VIGNETTE
    this.drawAtmosphere(ctx, zone, W, H);

    // 7. FLOATING WORLD-SPACE INTERACT PROMPT PILL
    if (nearbyInteractable) {
      this.drawInteractPrompt(ctx, nearbyInteractable, zone.id, camX);
    }
  }

  private drawHorizonSplitBackdrop(
    ctx: CanvasRenderingContext2D,
    backdrop: DrawableAsset,
    camX: number,
    horizonY: number,
    featherPx: number,
    W: number,
    H: number
  ): void {
    const srcW = backdrop.width || 1280;
    const srcH = backdrop.height || 720;
    const srcHorizonY = Math.round((horizonY / H) * srcH);

    // A) Upper background above horizonY + featherPx drifting at exact 0.24x parallax
    const farOffset = Math.round(camX * GAME_SPEC.overworld.farParallax);
    const firstFarTile = Math.floor(farOffset / W);
    const lastFarTile = Math.floor((farOffset + W) / W);

    for (let tile = firstFarTile; tile <= lastFarTile; tile++) {
      const dstX = tile * W - farOffset;
      const mirror = Math.abs(tile) % 2 === 1;
      ctx.save();
      if (mirror) {
        ctx.translate(dstX + W, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(backdrop, 0, 0, srcW, srcHorizonY, 0, 0, W, horizonY);
      } else {
        ctx.drawImage(backdrop, 0, 0, srcW, srcHorizonY, dstX, 0, W, horizonY);
      }
      ctx.restore();
    }

    // B) Walkable floor below horizonY locked at EXACT 1.0x world space (-camX) -> (0, 0) foot slip!
    const floorDstH = H - horizonY;
    const floorSrcH = srcH - srcHorizonY;
    const firstFloorTile = Math.floor(camX / W);
    const lastFloorTile = Math.floor((camX + W) / W);

    for (let tile = firstFloorTile; tile <= lastFloorTile; tile++) {
      const dstX = tile * W - camX;
      const mirror = Math.abs(tile) % 2 === 1;
      ctx.save();
      if (mirror) {
        ctx.translate(dstX + W, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(backdrop, 0, srcHorizonY, srcW, floorSrcH, 0, horizonY, W, floorDstH);
      } else {
        ctx.drawImage(backdrop, 0, srcHorizonY, srcW, floorSrcH, dstX, horizonY, W, floorDstH);
      }
      ctx.restore();
    }

    // C) Smooth 6px feathered alpha join across [horizonY - featherPx/2 .. horizonY + featherPx/2]
    const halfF = Math.max(3, Math.round(featherPx));
    if (!this.featherStripCanvas) {
      this.featherStripCanvas = document.createElement('canvas');
      this.featherStripCanvas.width = W;
      this.featherStripCanvas.height = halfF * 2;
      this.featherStripCtx = this.featherStripCanvas.getContext('2d');
    }
    if (this.featherStripCanvas && this.featherStripCtx) {
      const fCtx = this.featherStripCtx;
      const stripH = halfF * 2;
      const srcStripTop = Math.max(0, Math.round(((horizonY - halfF) / H) * srcH));
      const srcStripH = Math.max(2, Math.round((stripH / H) * srcH));

      fCtx.clearRect(0, 0, W, stripH);
      fCtx.globalCompositeOperation = 'source-over';
      for (let tile = firstFarTile; tile <= lastFarTile; tile++) {
        const dstX = tile * W - farOffset;
        const mirror = Math.abs(tile) % 2 === 1;
        fCtx.save();
        if (mirror) {
          fCtx.translate(dstX + W, 0);
          fCtx.scale(-1, 1);
          fCtx.drawImage(backdrop, 0, srcStripTop, srcW, srcStripH, 0, 0, W, stripH);
        } else {
          fCtx.drawImage(backdrop, 0, srcStripTop, srcW, srcStripH, dstX, 0, W, stripH);
        }
        fCtx.restore();
      }

      // Linear alpha feather fading 1.0 at top of join strip -> 0.0 at bottom of join strip
      fCtx.globalCompositeOperation = 'destination-in';
      const mask = fCtx.createLinearGradient(0, 0, 0, stripH);
      mask.addColorStop(0, 'rgba(0,0,0,1)');
      mask.addColorStop(1, 'rgba(0,0,0,0)');
      fCtx.fillStyle = mask;
      fCtx.fillRect(0, 0, W, stripH);

      ctx.drawImage(this.featherStripCanvas, 0, horizonY - halfF);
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

    // Subtle tall-reed encounter patch ground shimmer (locked 1.0x world space)
    for (const patch of zone.encounterPatches) {
      const x0 = patch.xMin - camX;
      const x1 = patch.xMax - camX;
      if (x1 < -40 || x0 > W + 40) continue;
      ctx.save();
      const grad = ctx.createLinearGradient(x0, patch.zMin, x0, patch.zMax);
      grad.addColorStop(0, 'rgba(104, 210, 146, 0.06)');
      grad.addColorStop(0.5, 'rgba(104, 210, 146, 0.14)');
      grad.addColorStop(1, 'rgba(104, 210, 146, 0.05)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.roundRect(x0, patch.zMin, x1 - x0, patch.zMax - patch.zMin, 22);
      ctx.fill();

      ctx.strokeStyle = 'rgba(176, 245, 168, 0.22)';
      ctx.setLineDash([6, 6]);
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    }

    // Glowing Alpona exit chevron markers on ground at East/West zone transitions
    for (const exit of zone.exits) {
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

      // Label above exit marker
      const label =
        exit.direction === 'east' ? `${targetName} ▶` : `◀ ${targetName}`;
      ctx.font = '600 13px "Georgia", serif';
      const tw = ctx.measureText(label).width;
      const bx = Math.max(12, Math.min(W - tw - 28, sx - tw * 0.5 - 10));
      const by = Math.max(horizonY + 12, sy - 46);
      ctx.fillStyle = 'rgba(20, 16, 24, 0.82)';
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
    ctx.save();
    // Layer 1: Outer soft ambient occlusion ellipse
    const outerGrad = ctx.createRadialGradient(screenX, footZ, outerRx * 0.15, screenX, footZ, outerRx);
    outerGrad.addColorStop(0, 'rgba(10, 7, 14, 0.34)');
    outerGrad.addColorStop(0.65, 'rgba(10, 7, 14, 0.18)');
    outerGrad.addColorStop(1, 'rgba(10, 7, 14, 0)');
    ctx.fillStyle = outerGrad;
    ctx.beginPath();
    ctx.ellipse(screenX, footZ, outerRx, outerRy, 0, 0, Math.PI * 2);
    ctx.fill();

    // Layer 2: Inner dark core contact ellipse directly under feet
    ctx.fillStyle = 'rgba(8, 5, 12, 0.56)';
    ctx.beginPath();
    ctx.ellipse(screenX, footZ, outerRx * 0.54, outerRy * 0.52, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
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
    if (screenX < -220 || screenX > GAME_SPEC.logicalWidth + 220) return;

    const depthScale = getDepthScaleForZ(prop.z, zoneId);
    const asset = assetLoader.getAsset(prop.sprite);
    const metrics = assetLoader.getMetrics(prop.sprite);

    const baseH = PROP_BASE_HEIGHT[prop.kind] ?? 150;
    const drawH = baseH * depthScale;
    const aspect = metrics.width / Math.max(1, metrics.height);
    const drawW = drawH * aspect;

    // Two-Layer AO Contact Shadow anchored at prop.z
    const shadowRx = Math.max(24, Math.min(72, drawW * 0.48)) * (prop.kind === 'tall_reeds' ? 0.75 : 1);
    const shadowRy = Math.max(9, shadowRx * 0.36);
    OverworldRenderer.drawTwoLayerContactShadow(ctx, screenX, prop.z, shadowRx, shadowRy);

    // Subtle sacred glow ring under mentor_shrine / lantern_heal / ward_stone
    const isHighlighted = nearbyInteractable?.prop.id === prop.id;
    if (prop.kind === 'mentor_shrine' || prop.kind === 'lantern_heal' || prop.kind === 'ward_stone' || isHighlighted) {
      const pulse = 0.75 + 0.25 * Math.sin(this.totalTime * 3.8);
      ctx.save();
      const isPurified = Boolean(state.storyFlags.lalMatiSealRestored);
      const ringColor =
        prop.kind === 'ward_stone' && !isPurified
          ? `rgba(198, 92, 255, ${0.46 * pulse})`
          : `rgba(248, 198, 92, ${(isHighlighted ? 0.58 : 0.36) * pulse})`;
      ctx.strokeStyle = ringColor;
      ctx.lineWidth = isHighlighted ? 3 : 2;
      ctx.beginPath();
      ctx.ellipse(screenX, prop.z, shadowRx * 1.18, shadowRy * 1.22, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Slight wind sway for non-solid tall reeds when player walks through them
    let swayRad = 0;
    if (prop.kind === 'tall_reeds') {
      const dist = Math.hypot(state.player.x - prop.x, state.player.z - prop.z);
      const rustle = dist < 68 && state.player.moving ? 0.09 : 0.025;
      swayRad = Math.sin(this.totalTime * (dist < 68 ? 11 : 2.2) + prop.x * 0.02) * rustle;
    }

    // Anchor footY with +3px visual sink so nothing ever floats!
    const sinkPx = GAME_SPEC.overworld.contactShadowSinkPx;
    const anchorY = prop.z + sinkPx;
    const topY = anchorY - drawH * metrics.footYRatio;

    ctx.save();
    if (swayRad !== 0) {
      ctx.translate(screenX, anchorY);
      ctx.rotate(swayRad);
      ctx.drawImage(asset, -drawW * 0.5, topY - anchorY, drawW, drawH);
    } else {
      ctx.drawImage(asset, Math.round(screenX - drawW * 0.5), Math.round(topY), Math.round(drawW), Math.round(drawH));
    }

    // Warm lantern light halo atop lanterns
    if (prop.kind === 'mentor_shrine' || prop.kind === 'lantern_heal') {
      const glowY = topY + drawH * 0.32;
      const halo = ctx.createRadialGradient(screenX, glowY, 4, screenX, glowY, 64 * depthScale);
      halo.addColorStop(0, 'rgba(255, 232, 150, 0.42)');
      halo.addColorStop(0.5, 'rgba(245, 162, 56, 0.18)');
      halo.addColorStop(1, 'rgba(245, 162, 56, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(screenX, glowY, 64 * depthScale, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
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

    // Choose walk cycle frame (warden canonically faces RIGHT)
    let spritePath = './assets/heroes/warden_idle.png';
    let bobY = Math.sin(this.totalTime * 2.8) * 1.2;
    if (state.player.moving) {
      const stepPhase = Math.floor(this.walkAnimTime) % 4;
      if (stepPhase === 0) spritePath = './assets/heroes/warden_walk_1.png';
      else if (stepPhase === 2) spritePath = './assets/heroes/warden_walk_2.png';
      bobY = -Math.abs(Math.sin(this.walkAnimTime * Math.PI * 0.5)) * 3.2;
    }

    const asset = assetLoader.getAsset(spritePath);
    const metrics = assetLoader.getMetrics(spritePath);
    const drawH = HERO_BASE_HEIGHT * depthScale;
    const drawW = drawH * (metrics.width / Math.max(1, metrics.height));

    // Two-Layer AO Contact Shadow anchored firmly at ground footZ (never lifts during stride bob)
    OverworldRenderer.drawTwoLayerContactShadow(
      ctx,
      screenX,
      footZ,
      Math.max(26, drawW * 0.48),
      Math.max(10, drawW * 0.18)
    );

    const sinkPx = GAME_SPEC.overworld.contactShadowSinkPx;
    const topY = footZ + sinkPx + bobY - drawH * metrics.footYRatio;

    ctx.save();
    ctx.translate(screenX, Math.round(topY));
    if (state.player.facing === 'left') {
      ctx.scale(-1, 1);
    }
    ctx.drawImage(asset, Math.round(-drawW * 0.5), 0, Math.round(drawW), Math.round(drawH));
    ctx.restore();

    // Subtle warm lantern-orb glow carried by the River Warden
    const lanternOffsetX = state.player.facing === 'right' ? drawW * 0.34 : -drawW * 0.34;
    const lanternY = topY + drawH * 0.38;
    ctx.save();
    const orb = ctx.createRadialGradient(
      screenX + lanternOffsetX,
      lanternY,
      2,
      screenX + lanternOffsetX,
      lanternY,
      46 * depthScale
    );
    orb.addColorStop(0, 'rgba(255, 228, 138, 0.34)');
    orb.addColorStop(1, 'rgba(245, 165, 58, 0)');
    ctx.fillStyle = orb;
    ctx.beginPath();
    ctx.arc(screenX + lanternOffsetX, lanternY, 46 * depthScale, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private drawAtmosphere(ctx: CanvasRenderingContext2D, zone: ZoneDef, W: number, H: number): void {
    ctx.save();
    if (zone.atmosphere === 'kalo_borsha_storm') {
      // Slanting violet-silver Kalo-Borsha rain & rising shrine embers
      ctx.strokeStyle = 'rgba(196, 178, 255, 0.28)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      for (const p of this.particles) {
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - 9, p.y + 26);
      }
      ctx.stroke();

      // Subtle violet storm vignette along top corners
      const vig = ctx.createLinearGradient(0, 0, 0, 180);
      vig.addColorStop(0, 'rgba(24, 10, 38, 0.36)');
      vig.addColorStop(1, 'rgba(24, 10, 38, 0)');
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, W, 180);
    } else if (zone.atmosphere === 'fireflies_mist') {
      // Drifting river mist band near horizon
      const mist = ctx.createLinearGradient(0, 445, 0, 555);
      mist.addColorStop(0, 'rgba(210, 240, 232, 0)');
      mist.addColorStop(0.5, 'rgba(210, 240, 232, 0.11)');
      mist.addColorStop(1, 'rgba(210, 240, 232, 0)');
      ctx.fillStyle = mist;
      ctx.fillRect(0, 445, W, 110);

      for (const p of this.particles) {
        const glow = 0.4 + 0.6 * Math.abs(Math.sin(p.phase));
        ctx.fillStyle = `rgba(224, 255, 118, ${p.alpha * glow})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      // Warm drifting Taltoli Ghat lantern sparks
      for (const p of this.particles) {
        const glow = 0.45 + 0.55 * Math.abs(Math.sin(p.phase));
        ctx.fillStyle = `rgba(255, 206, 108, ${p.alpha * glow})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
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
    const depthScale = getDepthScaleForZ(prop.z, zoneId);
    const propH = (PROP_BASE_HEIGHT[prop.kind] ?? 140) * depthScale;
    const screenX = Math.round(prop.x - camX);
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

    // Terracotta & brass Alpona pill
    ctx.fillStyle = 'rgba(24, 16, 18, 0.92)';
    ctx.strokeStyle = '#f0be63';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(boxX, boxY, boxW, boxH, 16);
    ctx.fill();
    ctx.stroke();

    // Pointer caret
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
