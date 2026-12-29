// Angled 2.5D Battle Stage & Sequenced Turn-Event Animator
// Optimizations:
// - Pre-renders static 16:9 arena backdrop + Alpona fighting pads onto an opaque offscreen stage canvas.
// - Uses pre-scaled sprite surfaces & pre-baked hit-flash silhouettes (100% eliminates software ctx.filter!).
// - Uses pre-baked radial glow stamps (zero per-frame createRadialGradient calls).
// - Fixed-size object pool for floating combat popups and batched single-path weather particles.

import {
  GAME_SPEC,
  SPECIES_DATA,
  type BattleActorSide,
  type BattleState,
  type BattleTurnEvent,
  type SpeciesId,
} from '../sim';
import { soundEngine } from '../audio/soundEngine';
import { assetLoader, type DrawableAsset } from './assetLoader';
import { OverworldRenderer } from './overworldRenderer';
import {
  drawPranKoshCapture,
  drawSurAwakenFloorAura,
  drawSurAwakenInkFlash,
  renderMoveVfx,
  type VfxPoint,
} from './vfxRecipes';

type PoseName = 'idle' | 'attack' | 'hit' | 'faint';

interface FloatingPopup {
  active: boolean;
  x: number;
  y: number;
  vy: number;
  text: string;
  subtext?: string;
  color: string;
  scale: number;
  life: number;
  maxLife: number;
}

interface ActiveAnimStep {
  kind: 'sur_awaken' | 'move_vfx' | 'capture' | 'pause';
  actor: BattleActorSide;
  moveId?: string;
  vfxId?: string;
  shakes?: number;
  caught?: boolean;
  blockedByBossGate?: boolean;
  elapsed: number;
  duration: number;
  impactFired?: boolean;
  pendingDamageEvent?: Extract<BattleTurnEvent, { type: 'damage' }>;
  lastShakeSoundIdx?: number;
}

const PLAYER_ANCHOR: VfxPoint = { x: 356, y: 472 };
const ENEMY_ANCHOR: VfxPoint = { x: 924, y: 344 };
const MAX_POPUP_POOL = 12;
const STAGE_OVERSCAN_PX = 8;

export class BattleRenderer {
  private totalTime = 0;
  private speedMultiplier: 1 | 2 = 1;
  private paused = false;

  private playerPose: PoseName = 'idle';
  private enemyPose: PoseName = 'idle';
  private playerPoseTimer = 0;
  private enemyPoseTimer = 0;

  private playerLunge = 0;
  private enemyLunge = 0;
  private playerHitFlash = 0;
  private enemyHitFlash = 0;
  private playerFainted = false;
  private enemyFainted = false;
  private enemyCaptureHide = 0;

  private displayPlayerHp = 0;
  private displayEnemyHp = 0;
  private trackedBattleId = '';

  private hitstopRemainingSec = 0;
  private shakeTimer = 0;
  private shakeDuration = 0.22;
  private shakeDirX = 1;
  private shakeDirY = 0.4;
  private shakeMagnitude = 0;

  private queue: ActiveAnimStep[] = [];
  private activeStep: ActiveAnimStep | null = null;
  private readonly popupPool: FloatingPopup[];
  private popupCursor = 0;
  private onQueueComplete: (() => void) | null = null;

  // Offscreen static arena + stage-pad cache (overscanned by +8px on each edge for screen shake)
  private stageCacheCanvas: HTMLCanvasElement | null = null;
  private stageCacheCtx: CanvasRenderingContext2D | null = null;
  private cachedArenaKey = '';
  private cachedArenaAsset: DrawableAsset | null = null;

  private readonly playerCenterOut: VfxPoint = { x: PLAYER_ANCHOR.x, y: PLAYER_ANCHOR.y - 80 };
  private readonly enemyCenterOut: VfxPoint = { x: ENEMY_ANCHOR.x, y: ENEMY_ANCHOR.y - 80 };
  private readonly displayHpOut = { playerHp: 0, enemyHp: 0 };

  constructor() {
    this.popupPool = Array.from({ length: MAX_POPUP_POOL }, () => ({
      active: false,
      x: 0,
      y: 0,
      vy: -44,
      text: '',
      subtext: undefined,
      color: '#fff2d2',
      scale: 1,
      life: 0,
      maxLife: 1.05,
    }));
  }

  public setSpeed(mult: 1 | 2): void {
    this.speedMultiplier = mult;
  }

  public getSpeed(): 1 | 2 {
    return this.speedMultiplier;
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public isAnimating(): boolean {
    return this.activeStep !== null || this.queue.length > 0;
  }

  public getActiveVfxId(): string | null {
    if (this.activeStep?.kind === 'move_vfx') return this.activeStep.vfxId ?? null;
    if (this.activeStep?.kind === 'capture') return 'pran_kosh_capture';
    if (this.activeStep?.kind === 'sur_awaken') return 'sur_awaken';
    return null;
  }

  public syncBattle(battle: BattleState): void {
    const activePlayer = battle.playerParty[battle.activePlayerIndex];
    if (this.trackedBattleId !== battle.id) {
      this.trackedBattleId = battle.id;
      this.displayPlayerHp = activePlayer ? activePlayer.currentHp : 0;
      this.displayEnemyHp = battle.enemy.currentHp;
      this.playerPose = 'idle';
      this.enemyPose = 'idle';
      this.playerFainted = activePlayer ? activePlayer.currentHp <= 0 : false;
      this.enemyFainted = battle.enemy.currentHp <= 0;
      this.enemyCaptureHide = 0;
      this.queue.length = 0;
      this.activeStep = null;
      for (let i = 0; i < MAX_POPUP_POOL; i++) {
        this.popupPool[i].active = false;
      }
    }
  }

  public getDisplayHp(battle: BattleState): { playerHp: number; enemyHp: number } {
    this.syncBattle(battle);
    if (!this.isAnimating()) {
      const p = battle.playerParty[battle.activePlayerIndex];
      this.displayPlayerHp = p ? p.currentHp : 0;
      this.displayEnemyHp = battle.enemy.currentHp;
    }
    this.displayHpOut.playerHp = Math.max(0, Math.round(this.displayPlayerHp));
    this.displayHpOut.enemyHp = Math.max(0, Math.round(this.displayEnemyHp));
    return this.displayHpOut;
  }

  public enqueueTurnEvents(
    events: BattleTurnEvent[],
    prevPlayerHp: number,
    prevEnemyHp: number,
    onComplete?: () => void
  ): void {
    this.displayPlayerHp = prevPlayerHp;
    this.displayEnemyHp = prevEnemyHp;
    this.onQueueComplete = onComplete ?? null;

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.type === 'sur_awaken') {
        this.queue.push({
          kind: 'sur_awaken',
          actor: ev.actor,
          elapsed: 0,
          duration: 0.58,
        });
      } else if (ev.type === 'move_used') {
        let pairedDamage: Extract<BattleTurnEvent, { type: 'damage' }> | undefined;
        if (i + 1 < events.length && events[i + 1].type === 'damage') {
          pairedDamage = events[i + 1] as Extract<BattleTurnEvent, { type: 'damage' }>;
          i += 1;
        }
        this.queue.push({
          kind: 'move_vfx',
          actor: ev.actor,
          moveId: ev.moveId,
          vfxId: ev.vfxId,
          elapsed: 0,
          duration: 0.72,
          pendingDamageEvent: pairedDamage,
        });
        soundEngine.playMoveSynth(
          ev.elementType,
          pairedDamage ? pairedDamage.effectiveness : 'neutral'
        );
      } else if (ev.type === 'damage') {
        this.applyDamageVisuals(ev);
      } else if (ev.type === 'move_missed') {
        const pt = ev.target === 'player' ? PLAYER_ANCHOR : ENEMY_ANCHOR;
        this.spawnPopup(pt.x, pt.y - 115, 'MISSED!', undefined, '#d8dce8', 1.0);
      } else if (ev.type === 'status_blocked') {
        const pt = ev.actor === 'player' ? PLAYER_ANCHOR : ENEMY_ANCHOR;
        this.spawnPopup(pt.x, pt.y - 110, `${ev.status.toUpperCase()}!`, 'Cannot Move', '#f5c748', 1.0);
      } else if (ev.type === 'heal') {
        const pt = ev.target === 'player' ? PLAYER_ANCHOR : ENEMY_ANCHOR;
        if (ev.target === 'player') this.displayPlayerHp = ev.remainingHp;
        else this.displayEnemyHp = ev.remainingHp;
        this.spawnPopup(pt.x, pt.y - 120, `+${ev.amount} HP`, ev.source, '#6ef7a8', 1.1);
        soundEngine.playHealChime();
      } else if (ev.type === 'stat_stage') {
        const pt = ev.target === 'player' ? PLAYER_ANCHOR : ENEMY_ANCHOR;
        const sign = ev.delta > 0 ? `+${ev.delta}` : `${ev.delta}`;
        this.spawnPopup(
          pt.x,
          pt.y - 135,
          `${ev.stat.toUpperCase()} ${sign}`,
          undefined,
          ev.delta > 0 ? '#7de8ff' : '#ff9b7a',
          0.96
        );
      } else if (ev.type === 'status_applied') {
        const pt = ev.target === 'player' ? PLAYER_ANCHOR : ENEMY_ANCHOR;
        this.spawnPopup(pt.x, pt.y - 140, `${ev.status}!`, 'Status Inflicted', '#df8aff', 1.05);
      } else if (ev.type === 'status_cured') {
        const pt = ev.target === 'player' ? PLAYER_ANCHOR : ENEMY_ANCHOR;
        this.spawnPopup(pt.x, pt.y - 125, 'CLEANSED!', ev.previousStatus, '#88ffd4', 1.0);
        soundEngine.playHealChime();
      } else if (ev.type === 'status_tick') {
        const pt = ev.target === 'player' ? PLAYER_ANCHOR : ENEMY_ANCHOR;
        if (ev.target === 'player') this.displayPlayerHp = ev.remainingHp;
        else this.displayEnemyHp = ev.remainingHp;
        this.spawnPopup(pt.x, pt.y - 115, `-${ev.damage}`, ev.status, '#d77bff', 1.02);
      } else if (ev.type === 'capture_attempt') {
        if (ev.blockedByBossGate) {
          this.spawnPopup(
            ENEMY_ANCHOR.x,
            ENEMY_ANCHOR.y - 135,
            'WARD BARRIER!',
            'Weaken Boss below 20% HP first!',
            '#ff7c98',
            1.12
          );
        } else {
          this.queue.push({
            kind: 'capture',
            actor: 'player',
            shakes: Math.max(1, ev.shakes),
            caught: ev.caught,
            elapsed: 0,
            duration: 1.45,
            lastShakeSoundIdx: -1,
          });
        }
      } else if (ev.type === 'switch_active') {
        if (ev.side === 'player') {
          this.playerFainted = false;
          this.playerPose = 'idle';
        }
      } else if (ev.type === 'faint') {
        if (ev.target === 'player') {
          this.playerFainted = true;
          this.playerPose = 'faint';
        } else {
          this.enemyFainted = true;
          this.enemyPose = 'faint';
        }
      }
    }

    if (!this.activeStep && this.queue.length > 0) {
      this.advanceQueue();
    } else if (!this.activeStep && this.queue.length === 0 && this.onQueueComplete) {
      const cb = this.onQueueComplete;
      this.onQueueComplete = null;
      cb();
    }
  }

  private advanceQueue(): void {
    const next = this.queue.shift() ?? null;
    this.activeStep = next;
    if (!next) {
      if (this.onQueueComplete) {
        const cb = this.onQueueComplete;
        this.onQueueComplete = null;
        cb();
      }
      return;
    }
    if (next.kind === 'sur_awaken') {
      soundEngine.playSurAwaken();
    } else if (next.kind === 'move_vfx') {
      if (next.actor === 'player') {
        this.playerPose = 'attack';
        this.playerPoseTimer = 0.45;
      } else {
        this.enemyPose = 'attack';
        this.enemyPoseTimer = 0.45;
      }
    } else if (next.kind === 'capture') {
      soundEngine.playPranKoshThrow();
    }
  }

  private applyDamageVisuals(ev: Extract<BattleTurnEvent, { type: 'damage' }>): void {
    const pt = ev.target === 'player' ? PLAYER_ANCHOR : ENEMY_ANCHOR;
    if (ev.target === 'player') {
      this.displayPlayerHp = ev.remainingHp;
      this.playerPose = ev.remainingHp <= 0 ? 'faint' : 'hit';
      this.playerPoseTimer = 0.36;
      this.playerHitFlash = 1.0;
      this.shakeDirX = -1;
      this.shakeDirY = 0.45;
      if (ev.remainingHp <= 0) this.playerFainted = true;
    } else {
      this.displayEnemyHp = ev.remainingHp;
      this.enemyPose = ev.remainingHp <= 0 ? 'faint' : 'hit';
      this.enemyPoseTimer = 0.36;
      this.enemyHitFlash = 1.0;
      this.shakeDirX = 1;
      this.shakeDirY = -0.45;
      if (ev.remainingHp <= 0) this.enemyFainted = true;
    }

    const hitstopMs = Math.max(60, Math.min(95, ev.hitstopMs || GAME_SPEC.battle.hitstopMsDefault));
    this.hitstopRemainingSec = hitstopMs / 1000;

    const rawMag = ev.isCrit || ev.effectiveness === 'super' ? 6 : 4.5;
    this.shakeMagnitude = Math.min(GAME_SPEC.battle.shakeCapPx, rawMag);
    this.shakeTimer = this.shakeDuration;

    let sub: string | undefined;
    let color = '#fff2d2';
    let scale = 1.08;
    if (ev.effectiveness === 'super') {
      sub = ev.isCrit ? 'CRIT • SUPER EFFECTIVE!' : 'SUPER EFFECTIVE!';
      color = '#ffd24d';
      scale = 1.26;
    } else if (ev.effectiveness === 'resist') {
      sub = ev.isCrit ? 'CRIT • RESISTED' : 'RESISTED';
      color = '#a8c0d8';
      scale = 0.98;
    } else if (ev.isCrit) {
      sub = 'CRITICAL HIT!';
      color = '#ff9852';
      scale = 1.2;
    }
    this.spawnPopup(pt.x, pt.y - 125, `-${ev.damage}`, sub, color, scale);
  }

  private spawnPopup(
    x: number,
    y: number,
    text: string,
    subtext: string | undefined,
    color: string,
    scale: number
  ): void {
    const slot = this.popupPool[this.popupCursor];
    this.popupCursor = (this.popupCursor + 1) % MAX_POPUP_POOL;
    slot.active = true;
    slot.x = x;
    slot.y = y;
    slot.vy = -44;
    slot.text = text;
    slot.subtext = subtext;
    slot.color = color;
    slot.scale = scale;
    slot.life = 0;
    slot.maxLife = 1.05;
  }

  public update(dt: number, battle: BattleState): void {
    this.syncBattle(battle);
    if (this.paused) return;

    const clampedDt = Math.min(GAME_SPEC.maxDt, Math.max(0, dt)) * this.speedMultiplier;

    if (this.hitstopRemainingSec > 0) {
      this.hitstopRemainingSec = Math.max(0, this.hitstopRemainingSec - clampedDt);
      return;
    }

    this.totalTime += clampedDt;

    if (this.shakeTimer > 0) {
      this.shakeTimer = Math.max(0, this.shakeTimer - clampedDt);
    }

    this.playerHitFlash = Math.max(0, this.playerHitFlash - clampedDt * 3.4);
    this.enemyHitFlash = Math.max(0, this.enemyHitFlash - clampedDt * 3.4);

    if (this.playerPoseTimer > 0) {
      this.playerPoseTimer -= clampedDt;
      if (this.playerPoseTimer <= 0 && !this.playerFainted) {
        this.playerPose = 'idle';
      }
    }
    if (this.enemyPoseTimer > 0) {
      this.enemyPoseTimer -= clampedDt;
      if (this.enemyPoseTimer <= 0 && !this.enemyFainted) {
        this.enemyPose = 'idle';
      }
    }

    if (this.activeStep) {
      this.activeStep.elapsed += clampedDt;
      const progress = Math.min(1, this.activeStep.elapsed / this.activeStep.duration);

      if (this.activeStep.kind === 'move_vfx') {
        const lungeCurve = Math.sin(Math.min(1, progress * 1.8) * Math.PI);
        if (this.activeStep.actor === 'player') {
          this.playerLunge = lungeCurve * 34;
          this.enemyLunge = 0;
        } else {
          this.enemyLunge = lungeCurve * 34;
          this.playerLunge = 0;
        }

        if (!this.activeStep.impactFired && progress >= 0.48) {
          this.activeStep.impactFired = true;
          if (this.activeStep.pendingDamageEvent) {
            this.applyDamageVisuals(this.activeStep.pendingDamageEvent);
          }
        }
      } else if (this.activeStep.kind === 'capture') {
        const shakes = this.activeStep.shakes ?? 1;
        if (progress >= 0.38 && progress < 0.84) {
          const slot = Math.floor(((progress - 0.38) / 0.46) * 3);
          if (slot < shakes && slot !== this.activeStep.lastShakeSoundIdx) {
            this.activeStep.lastShakeSoundIdx = slot;
            soundEngine.playPranKoshShake(slot);
          }
        }
        if (!this.activeStep.impactFired && progress >= 0.85) {
          this.activeStep.impactFired = true;
          const caught = Boolean(this.activeStep.caught);
          soundEngine.playPranKoshResult(caught);
          this.spawnPopup(
            ENEMY_ANCHOR.x,
            ENEMY_ANCHOR.y - 120,
            caught ? 'SUR-BANDHON SEALED!' : 'BROKE FREE!',
            undefined,
            caught ? '#7dffcb' : '#ff8a9e',
            1.2
          );
        }
      }

      if (this.activeStep.elapsed >= this.activeStep.duration) {
        this.playerLunge = 0;
        this.enemyLunge = 0;
        if (this.activeStep.kind === 'capture' && !this.activeStep.caught) {
          this.enemyCaptureHide = 0;
        }
        this.advanceQueue();
      }
    }

    for (let i = 0; i < MAX_POPUP_POOL; i++) {
      const p = this.popupPool[i];
      if (!p.active) continue;
      p.life += clampedDt;
      if (p.life >= p.maxLife) {
        p.active = false;
        continue;
      }
      p.y += p.vy * clampedDt;
      p.vy *= 0.94;
    }
  }

  private ensureStageCache(battle: BattleState, W: number, H: number): void {
    const arenaImg = assetLoader.getAsset(battle.arenaBackdrop);
    const key = `${battle.arenaBackdrop}|${battle.isBoss ? 'boss' : 'wild'}`;
    if (this.stageCacheCanvas && this.cachedArenaKey === key && this.cachedArenaAsset === arenaImg) {
      return;
    }

    const pad = STAGE_OVERSCAN_PX;
    if (!this.stageCacheCanvas) {
      this.stageCacheCanvas = document.createElement('canvas');
      this.stageCacheCanvas.width = W + pad * 2;
      this.stageCacheCanvas.height = H + pad * 2;
      this.stageCacheCtx = this.stageCacheCanvas.getContext('2d', { alpha: false });
    }
    if (!this.stageCacheCtx) return;

    this.cachedArenaKey = key;
    this.cachedArenaAsset = arenaImg;

    const sCtx = this.stageCacheCtx;
    sCtx.drawImage(arenaImg, 0, 0, W + pad * 2, H + pad * 2);

    this.drawStagePad(sCtx, PLAYER_ANCHOR.x + pad, PLAYER_ANCHOR.y + pad, 128, 44, false);
    this.drawStagePad(
      sCtx,
      ENEMY_ANCHOR.x + pad,
      ENEMY_ANCHOR.y + pad,
      battle.isBoss ? 152 : 116,
      battle.isBoss ? 52 : 40,
      battle.isBoss
    );
  }

  public render(ctx: CanvasRenderingContext2D, battle: BattleState): void {
    this.syncBattle(battle);
    const W = GAME_SPEC.logicalWidth;
    const H = GAME_SPEC.logicalHeight;

    let shakeX = 0;
    let shakeY = 0;
    if (this.shakeTimer > 0) {
      const decay = this.shakeTimer / this.shakeDuration;
      const osc = Math.sin(this.shakeTimer * 68);
      const cap = GAME_SPEC.battle.shakeCapPx;
      shakeX = Math.max(-cap, Math.min(cap, Math.round(this.shakeDirX * this.shakeMagnitude * decay * osc)));
      shakeY = Math.max(-cap, Math.min(cap, Math.round(this.shakeDirY * this.shakeMagnitude * decay * osc)));
    }

    this.ensureStageCache(battle, W, H);

    ctx.save();
    ctx.translate(shakeX, shakeY);

    // 1. Single opaque blit of pre-rendered Arena Backdrop + Grounded Alpona Stage Pads
    if (this.stageCacheCanvas) {
      ctx.drawImage(this.stageCacheCanvas, -STAGE_OVERSCAN_PX, -STAGE_OVERSCAN_PX);
    }

    // 2. Golden Sur-Awaken Alpona Aura beneath player Pranjib when Sur = 100% or armed
    if (battle.surGauge >= GAME_SPEC.battle.surMax || battle.surAwakenArmed) {
      drawSurAwakenFloorAura(
        ctx,
        PLAYER_ANCHOR.x,
        PLAYER_ANCHOR.y,
        this.totalTime,
        battle.surAwakenArmed
      );
    }

    // 3. Enemy Pranjib (upper-right midground, facing lower-left)
    let captureHide = this.enemyCaptureHide;
    if (this.activeStep?.kind === 'capture') {
      const p = Math.min(1, this.activeStep.elapsed / this.activeStep.duration);
      if (p >= 0.24 && p < 0.84) captureHide = Math.min(1, (p - 0.24) / 0.14);
      else if (p >= 0.84) captureHide = this.activeStep.caught ? 1 : 0;
    } else if (battle.outcome === 'captured') {
      captureHide = 1;
    }

    this.drawCombatant(
      ctx,
      battle.enemy.speciesId,
      'enemy',
      ENEMY_ANCHOR,
      this.enemyPose,
      this.enemyLunge,
      this.enemyHitFlash,
      this.enemyFainted || battle.enemy.currentHp <= 0,
      1 - captureHide,
      battle.isBoss,
      this.enemyCenterOut
    );

    // 4. Player Pranjib (bottom-left foreground, facing upper-right)
    const activePlayer = battle.playerParty[battle.activePlayerIndex];
    if (activePlayer) {
      this.drawCombatant(
        ctx,
        activePlayer.speciesId,
        'player',
        PLAYER_ANCHOR,
        this.playerPose,
        this.playerLunge,
        this.playerHitFlash,
        this.playerFainted || activePlayer.currentHp <= 0,
        1,
        false,
        this.playerCenterOut
      );
    } else {
      this.playerCenterOut.x = PLAYER_ANCHOR.x;
      this.playerCenterOut.y = PLAYER_ANCHOR.y - 80;
    }

    // 5. Active Move VFX / Pran-Kosh Capture / Sur-Awaken Ink-Flash Overlay
    if (this.activeStep) {
      const progress = Math.min(1, this.activeStep.elapsed / this.activeStep.duration);
      if (this.activeStep.kind === 'move_vfx' && this.activeStep.vfxId) {
        const isPlayerAttacker = this.activeStep.actor === 'player';
        renderMoveVfx(this.activeStep.vfxId, {
          ctx,
          width: W,
          height: H,
          attacker: isPlayerAttacker ? this.playerCenterOut : this.enemyCenterOut,
          attackerFoot: isPlayerAttacker ? PLAYER_ANCHOR : ENEMY_ANCHOR,
          target: isPlayerAttacker ? this.enemyCenterOut : this.playerCenterOut,
          targetFoot: isPlayerAttacker ? ENEMY_ANCHOR : PLAYER_ANCHOR,
          progress,
          timeSec: this.totalTime,
        });
      } else if (this.activeStep.kind === 'capture') {
        const res = drawPranKoshCapture(
          ctx,
          { x: PLAYER_ANCHOR.x + 30, y: PLAYER_ANCHOR.y - 85 },
          ENEMY_ANCHOR,
          progress,
          this.activeStep.shakes ?? 1,
          Boolean(this.activeStep.caught)
        );
        this.enemyCaptureHide = res.hideTargetFactor;
      } else if (this.activeStep.kind === 'sur_awaken') {
        drawSurAwakenInkFlash(ctx, W, H, progress);
      }
    }

    // 6. Batched Arena Atmospheric Particles
    this.drawArenaAtmosphere(ctx, battle.isBoss, W, H);

    // 7. Pooled Floating Damage / Heal / Crit / Effectiveness Numbers
    this.drawPopups(ctx);

    ctx.restore();
  }

  private drawStagePad(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    rx: number,
    ry: number,
    isBoss: boolean
  ): void {
    ctx.save();
    ctx.strokeStyle = isBoss ? 'rgba(210, 96, 255, 0.36)' : 'rgba(245, 212, 146, 0.28)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = isBoss ? 'rgba(235, 84, 128, 0.24)' : 'rgba(245, 212, 146, 0.16)';
    ctx.beginPath();
    ctx.ellipse(x, y, rx * 0.72, ry * 0.72, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  private drawCombatant(
    ctx: CanvasRenderingContext2D,
    speciesId: SpeciesId,
    side: BattleActorSide,
    anchor: VfxPoint,
    pose: PoseName,
    lungePx: number,
    hitFlash: number,
    fainted: boolean,
    alphaScale: number,
    isBoss: boolean,
    outCenter: VfxPoint
  ): void {
    const species = SPECIES_DATA[speciesId];
    const spritePath = species.sprites[fainted ? 'faint' : pose];
    const metrics = assetLoader.getMetrics(spritePath);

    const maxW = isBoss ? 315 : side === 'player' ? 245 : 225;
    const maxH = isBoss ? 255 : side === 'player' ? 228 : 208;
    const fitScale = Math.min(maxW / Math.max(1, metrics.width), maxH / Math.max(1, metrics.height));
    const drawW = metrics.width * fitScale;
    const drawH = metrics.height * fitScale;

    const sprite = assetLoader.getPrescaledSprite(spritePath, drawW, drawH);

    const desiredFacing = side === 'player' ? 'right' : 'left';
    const shouldFlipX = species.canonicalFacing !== desiredFacing;

    const dirToOpponentX = side === 'player' ? 0.86 : -0.86;
    const dirToOpponentY = side === 'player' ? -0.32 : 0.32;
    const recoil = hitFlash * 14;
    const offsetX = lungePx * dirToOpponentX - recoil * dirToOpponentX;
    const offsetY = lungePx * dirToOpponentY - recoil * dirToOpponentY;

    const breathFreq = side === 'player' ? 2.6 : 2.9;
    const breathScaleY = fainted ? 0.84 : 1 + Math.sin(this.totalTime * breathFreq) * 0.018;
    const breathBobY = fainted ? 12 : Math.sin(this.totalTime * breathFreq) * 2.5;

    const footX = Math.round(anchor.x + offsetX);
    const footY = Math.round(anchor.y + offsetY);

    if (alphaScale > 0.03) {
      OverworldRenderer.drawTwoLayerContactShadow(
        ctx,
        footX,
        footY,
        Math.max(48, drawW * 0.44) * alphaScale,
        Math.max(17, drawW * 0.16) * alphaScale
      );

      if (isBoss && !fainted) {
        const pulse = 0.7 + 0.3 * Math.sin(this.totalTime * 4.2);
        ctx.save();
        ctx.globalAlpha = 0.36 * pulse;
        ctx.drawImage(
          assetLoader.getGlowStamp('violet'),
          footX - 165,
          footY - drawH * 0.4 - 165,
          330,
          330
        );
        ctx.restore();
      }

      const sinkPx = GAME_SPEC.overworld.contactShadowSinkPx;
      const scaledH = drawH * breathScaleY;
      const topOffsetFromFoot = Math.round(-scaledH * metrics.footYRatio);
      const halfW = Math.round(-drawW * 0.5);
      const rW = Math.round(drawW);
      const rH = Math.round(scaledH);
      const baseAlpha = Math.max(0, Math.min(1, alphaScale * (fainted ? 0.48 : 1)));

      ctx.save();
      ctx.globalAlpha = baseAlpha;
      ctx.translate(footX, footY + sinkPx + breathBobY);
      if (shouldFlipX) {
        ctx.scale(-1, 1);
      }
      if (fainted) {
        ctx.rotate(0.28);
      } else if (pose === 'attack') {
        ctx.rotate(0.08);
      } else if (pose === 'hit') {
        ctx.rotate(-0.1);
      }

      ctx.drawImage(sprite, halfW, topOffsetFromFoot, rW, rH);

      // Hardware-fast pre-baked hit-flash silhouette overlay (replaces expensive software ctx.filter!)
      if (hitFlash > 0.08) {
        const flashMask = assetLoader.getHitFlashMask(spritePath, drawW, drawH);
        ctx.globalAlpha = baseAlpha * Math.min(0.75, hitFlash * 0.72);
        ctx.drawImage(flashMask, halfW, topOffsetFromFoot, rW, rH);
      }
      ctx.restore();
    }

    outCenter.x = footX;
    outCenter.y = footY - drawH * 0.48;
  }

  private drawArenaAtmosphere(ctx: CanvasRenderingContext2D, isBoss: boolean, W: number, H: number): void {
    ctx.save();
    if (isBoss) {
      // Single batched path stroke for all Boss monsoon rain streaks
      ctx.strokeStyle = 'rgba(208, 152, 255, 0.34)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < 20; i++) {
        const px = ((i * 173 + this.totalTime * -55) % (W + 40) + (W + 40)) % (W + 40) - 20;
        const py = ((i * 97 + this.totalTime * 140) % (H - 180) + (H - 180)) % (H - 180) + 40;
        ctx.moveTo(px, py);
        ctx.lineTo(px - 7, py + 20);
      }
      ctx.stroke();
    } else {
      ctx.fillStyle = '#ebff8a';
      for (let i = 0; i < 14; i++) {
        const px = ((i * 173 + this.totalTime * 22) % (W + 40) + (W + 40)) % (W + 40) - 20;
        const py = ((i * 97 + this.totalTime * -18) % (H - 180) + (H - 180)) % (H - 180) + 40;
        const glow = 0.45 + 0.55 * Math.abs(Math.sin(this.totalTime * 2.5 + i));
        const sz = 2.4 + (i % 2);
        ctx.globalAlpha = 0.58 * glow;
        ctx.fillRect(px - sz, py - sz, sz * 2, sz * 2);
      }
    }
    ctx.restore();
  }

  private drawPopups(ctx: CanvasRenderingContext2D): void {
    for (let i = 0; i < MAX_POPUP_POOL; i++) {
      const p = this.popupPool[i];
      if (!p.active) continue;
      const alpha = p.life < 0.72 ? 1 : Math.max(0, (p.maxLife - p.life) / (p.maxLife - 0.72));
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      const fontSize = Math.round(25 * p.scale);
      ctx.font = `800 ${fontSize}px "Georgia", serif`;
      ctx.lineWidth = 5;
      ctx.strokeStyle = '#140c12';
      ctx.strokeText(p.text, p.x, p.y);
      ctx.fillStyle = p.color;
      ctx.fillText(p.text, p.x, p.y);

      if (p.subtext) {
        ctx.font = '700 13px system-ui, sans-serif';
        ctx.lineWidth = 3.5;
        ctx.strokeText(p.subtext, p.x, p.y - 22);
        ctx.fillStyle = '#fff5df';
        ctx.fillText(p.subtext, p.x, p.y - 22);
      }
      ctx.restore();
    }
  }
}
