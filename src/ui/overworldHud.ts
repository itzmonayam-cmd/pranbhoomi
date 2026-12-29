// Overworld HUD, Mobile Landscape Thumb D-Pad/Interact Controls & Dirty-Checked 3-Zone Minimap
// Strictly dirty-checks all DOM writes and minimap redraws so idle frames perform ZERO DOM/Canvas mutations.

import {
  SPECIES_DATA,
  ZONES_DATA,
  getActiveZoneProps,
  type GameState,
  type NearbyInteractable,
  type ZoneId,
} from '../sim';
import { soundEngine } from '../audio/soundEngine';

export interface OverworldHudCallbacks {
  onOpenParty: () => void;
  onOpenBag: () => void;
  onOpenWorldMap: () => void;
  onOpenSave: () => void;
  onToggleMute: () => void;
  onTogglePerf: () => void;
  onTouchMoveChange: (dx: number, dz: number) => void;
  onTouchInteract: () => void;
}

const ORDERED_ZONES: ZoneId[] = ['taltoli_ghat', 'banshbon_trail', 'lal_mati_shrine'];

function detectDefaultTouchEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
  if (window.matchMedia?.('(pointer: coarse)').matches) return true;
  return navigator.maxTouchPoints > 0;
}

export class OverworldHud {
  private root: HTMLElement;
  private zoneTitleEl: HTMLElement;
  private zoneBnEl: HTMLElement;
  private zoneSubEl: HTMLElement;
  private objectiveEl: HTMLElement;
  private leadSummaryEl: HTMLElement;
  private orbsEl: HTMLElement;
  private minimapLabelEl: HTMLElement;
  private minimapCanvas: HTMLCanvasElement;
  private minimapCtx: CanvasRenderingContext2D;
  private muteBtn: HTMLButtonElement;
  private perfBtn: HTMLButtonElement;
  private touchToggleBtn: HTMLButtonElement;

  private touchLayerEl: HTMLElement;
  private dpadEl: HTMLElement;
  private dpadUpEl: HTMLElement;
  private dpadDownEl: HTMLElement;
  private dpadLeftEl: HTMLElement;
  private dpadRightEl: HTMLElement;
  private touchInteractBtn: HTMLButtonElement;
  private touchInteractLabelEl: HTMLElement;

  private touchControlsVisible: boolean;
  private activeDpadPointerId: number | null = null;
  private lastDpadDx = 0;
  private lastDpadDz = 0;
  private callbacks: OverworldHudCallbacks;

  // Dirty-check caches so unchanged frames write 0 DOM attributes
  private lastZoneId = '';
  private lastObjective = '';
  private lastLeadSummary = '';
  private lastOrbsSig = '';
  private lastMuted: boolean | null = null;
  private lastCoordsText = '';
  private lastInteractReady: boolean | null = null;
  private lastInteractLabel = '';
  private lastMinimapSig = '';

  constructor(parent: HTMLElement, callbacks: OverworldHudCallbacks) {
    this.callbacks = callbacks;
    this.touchControlsVisible = detectDefaultTouchEnabled();

    this.root = document.createElement('div');
    this.root.className = 'ow-hud-root hidden';
    this.root.setAttribute('data-testid', 'overworld-hud');

    this.root.innerHTML = `
      <div class="ow-zone-banner alpona-panel">
        <div class="ow-zone-header">
          <span class="ow-zone-title serif-title"></span>
          <span class="ow-zone-bn"></span>
        </div>
        <div class="ow-zone-sub"></div>
        <div class="ow-objective"></div>
        <div class="ow-party-mini">
          <span class="ow-lead-summary"></span>
          <div class="team-orbs"></div>
        </div>
      </div>

      <div class="ow-top-right">
        <div class="ow-minimap-card alpona-panel">
          <div class="ow-minimap-title">
            <span>Meghbhoomi Delta Trail</span>
            <span class="ow-minimap-coords"></span>
          </div>
          <canvas class="ow-minimap-canvas" width="280" height="68" data-testid="live-minimap"></canvas>
        </div>
        <div class="ow-toolbar">
          <button type="button" class="pran-btn" data-testid="ow-party-btn">🪷 Pranjib</button>
          <button type="button" class="pran-btn slate" data-testid="ow-bag-btn">🏺 Thole</button>
          <button type="button" class="pran-btn slate" data-testid="ow-map-btn">🗺️ Map</button>
          <button type="button" class="pran-btn slate" data-testid="ow-save-btn">📜 Save</button>
          <button type="button" class="pran-btn slate" data-testid="ow-touch-toggle-btn">🎮 D-Pad</button>
          <button type="button" class="pran-btn slate" data-testid="ow-perf-btn" title="Toggle FPS & frame-time counter [F]">⏱ FPS</button>
          <button type="button" class="pran-btn slate" data-testid="ow-mute-btn">🔊</button>
        </div>
      </div>

      <div class="ow-touch-layer" data-testid="ow-touch-controls">
        <div class="touch-dpad" data-testid="touch-dpad">
          <div class="dpad-btn dpad-up" data-role="dpad-up">▲</div>
          <div class="dpad-btn dpad-down" data-role="dpad-down">▼</div>
          <div class="dpad-btn dpad-left" data-role="dpad-left">◀</div>
          <div class="dpad-btn dpad-right" data-role="dpad-right">▶</div>
          <div class="dpad-center"></div>
        </div>

        <div class="touch-action-cluster">
          <button type="button" class="touch-interact-btn" data-testid="touch-interact-btn">
            <span class="touch-interact-icon">🪔</span>
            <span class="touch-interact-label">Action</span>
          </button>
        </div>
      </div>

      <div class="ow-controls-bar">
        D-Pad / Tap / WASD: Walk • Action / E: Interact • Pranjib: Party • Thole: Bag • F: Perf FPS
      </div>
    `;

    parent.appendChild(this.root);

    this.zoneTitleEl = this.root.querySelector('.ow-zone-title')!;
    this.zoneBnEl = this.root.querySelector('.ow-zone-bn')!;
    this.zoneSubEl = this.root.querySelector('.ow-zone-sub')!;
    this.objectiveEl = this.root.querySelector('.ow-objective')!;
    this.leadSummaryEl = this.root.querySelector('.ow-lead-summary')!;
    this.orbsEl = this.root.querySelector('.team-orbs')!;
    this.minimapLabelEl = this.root.querySelector('.ow-minimap-coords')!;
    this.minimapCanvas = this.root.querySelector('.ow-minimap-canvas')!;
    this.minimapCtx = this.minimapCanvas.getContext('2d', { alpha: false })!;
    this.muteBtn = this.root.querySelector('[data-testid="ow-mute-btn"]')!;
    this.perfBtn = this.root.querySelector('[data-testid="ow-perf-btn"]')!;
    this.touchToggleBtn = this.root.querySelector('[data-testid="ow-touch-toggle-btn"]')!;

    this.touchLayerEl = this.root.querySelector('[data-testid="ow-touch-controls"]')!;
    this.dpadEl = this.root.querySelector('[data-testid="touch-dpad"]')!;
    this.dpadUpEl = this.root.querySelector('[data-role="dpad-up"]')!;
    this.dpadDownEl = this.root.querySelector('[data-role="dpad-down"]')!;
    this.dpadLeftEl = this.root.querySelector('[data-role="dpad-left"]')!;
    this.dpadRightEl = this.root.querySelector('[data-role="dpad-right"]')!;
    this.touchInteractBtn = this.root.querySelector('[data-testid="touch-interact-btn"]')!;
    this.touchInteractLabelEl = this.touchInteractBtn.querySelector('.touch-interact-label')!;

    this.syncTouchVisibility();

    this.root.querySelector('[data-testid="ow-party-btn"]')!.addEventListener('click', () => {
      soundEngine.playUiSelect();
      callbacks.onOpenParty();
    });
    this.root.querySelector('[data-testid="ow-bag-btn"]')!.addEventListener('click', () => {
      soundEngine.playUiSelect();
      callbacks.onOpenBag();
    });
    this.root.querySelector('[data-testid="ow-map-btn"]')!.addEventListener('click', () => {
      soundEngine.playUiSelect();
      callbacks.onOpenWorldMap();
    });
    this.root.querySelector('[data-testid="ow-save-btn"]')!.addEventListener('click', () => {
      soundEngine.playUiSelect();
      callbacks.onOpenSave();
    });
    this.touchToggleBtn.addEventListener('click', () => {
      soundEngine.playUiSelect();
      this.touchControlsVisible = !this.touchControlsVisible;
      this.resetDpad();
      this.syncTouchVisibility();
    });
    this.perfBtn.addEventListener('click', () => {
      soundEngine.playUiSelect();
      callbacks.onTogglePerf();
    });
    this.muteBtn.addEventListener('click', () => {
      callbacks.onToggleMute();
    });

    this.bindTouchDpadAndInteract();
  }

  public setPerfActive(active: boolean): void {
    this.perfBtn.classList.toggle('gold', active);
    this.perfBtn.classList.toggle('slate', !active);
  }

  private syncTouchVisibility(): void {
    this.touchLayerEl.classList.toggle('hidden', !this.touchControlsVisible);
    this.touchToggleBtn.classList.toggle('gold', this.touchControlsVisible);
    this.touchToggleBtn.classList.toggle('slate', !this.touchControlsVisible);
  }

  private bindTouchDpadAndInteract(): void {
    const updateFromPointer = (ev: PointerEvent): void => {
      const rect = this.dpadEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      const rx = (ev.clientX - cx) / (rect.width * 0.5);
      const ry = (ev.clientY - cy) / (rect.height * 0.5);
      const mag = Math.hypot(rx, ry);

      if (mag < 0.16) {
        this.applyDpadVector(0, 0);
        return;
      }

      let dx = Math.abs(rx) > 0.28 ? Math.sign(rx) : 0;
      let dz = Math.abs(ry) > 0.28 ? Math.sign(ry) : 0;
      if (dx === 0 && dz === 0) {
        if (Math.abs(rx) >= Math.abs(ry)) dx = Math.sign(rx);
        else dz = Math.sign(ry);
      }
      this.applyDpadVector(dx, dz);
    };

    this.dpadEl.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      soundEngine.unlock();
      if (!this.touchControlsVisible) {
        this.touchControlsVisible = true;
        this.syncTouchVisibility();
      }
      this.activeDpadPointerId = ev.pointerId;
      try {
        this.dpadEl.setPointerCapture(ev.pointerId);
      } catch {
        // Ignore if synthetic pointer
      }
      updateFromPointer(ev);
    });

    this.dpadEl.addEventListener('pointermove', (ev) => {
      if (this.activeDpadPointerId !== ev.pointerId) return;
      ev.preventDefault();
      ev.stopPropagation();
      updateFromPointer(ev);
    });

    const release = (ev: PointerEvent): void => {
      if (this.activeDpadPointerId !== ev.pointerId) return;
      ev.preventDefault();
      ev.stopPropagation();
      this.resetDpad();
    };

    this.dpadEl.addEventListener('pointerup', release);
    this.dpadEl.addEventListener('pointercancel', release);
    this.dpadEl.addEventListener('lostpointercapture', () => {
      this.resetDpad();
    });

    this.touchInteractBtn.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      soundEngine.unlock();
      this.callbacks.onTouchInteract();
    });
  }

  public resetDpad(): void {
    this.activeDpadPointerId = null;
    this.applyDpadVector(0, 0);
  }

  private applyDpadVector(dx: number, dz: number): void {
    if (dx === this.lastDpadDx && dz === this.lastDpadDz) return;
    this.lastDpadDx = dx;
    this.lastDpadDz = dz;
    this.dpadLeftEl.classList.toggle('active', dx < 0);
    this.dpadRightEl.classList.toggle('active', dx > 0);
    this.dpadUpEl.classList.toggle('active', dz < 0);
    this.dpadDownEl.classList.toggle('active', dz > 0);
    this.callbacks.onTouchMoveChange(dx, dz);
  }

  public setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
    if (!visible) {
      this.resetDpad();
    }
  }

  public update(state: GameState, nearbyInteractable: NearbyInteractable | null = null): void {
    const zoneId = state.player.zoneId;
    if (zoneId !== this.lastZoneId) {
      this.lastZoneId = zoneId;
      const zone = ZONES_DATA[zoneId];
      this.zoneTitleEl.textContent = zone.name;
      this.zoneBnEl.textContent = zone.bengaliName;
      this.zoneSubEl.textContent = zone.subtitle;
    }

    let nextObjective: string;
    if (state.party.length === 0) {
      nextObjective = '✦ Read Mentor Letter & Bond at Ghat Lantern';
    } else if (!state.storyFlags.lalMatiSealRestored) {
      nextObjective =
        zoneId === 'lal_mati_shrine'
          ? '✦ Inspect the Cracked Ward-Stone East'
          : '✦ Journey East to Restore Lal-Mati Shrine';
    } else {
      nextObjective = '✦ First Ward-Seal Restored • Free-Roam & Rematch';
    }
    if (nextObjective !== this.lastObjective) {
      this.lastObjective = nextObjective;
      this.objectiveEl.textContent = nextObjective;
    }

    let nextLead: string;
    if (state.party.length === 0) {
      nextLead = 'No Sur-Bandhon Formed';
    } else {
      const lead = state.party[0];
      const sp = SPECIES_DATA[lead.speciesId];
      nextLead = `${sp.name} Lv.${lead.level} (${lead.currentHp}/${lead.maxHp} HP)`;
    }
    if (nextLead !== this.lastLeadSummary) {
      this.lastLeadSummary = nextLead;
      this.leadSummaryEl.textContent = nextLead;
    }

    let orbsSig = '';
    for (let i = 0; i < 6; i++) {
      const m = state.party[i];
      orbsSig += !m ? '0' : m.currentHp <= 0 ? 'F' : 'H';
    }
    if (orbsSig !== this.lastOrbsSig) {
      this.lastOrbsSig = orbsSig;
      let orbsHtml = '';
      for (let i = 0; i < 6; i++) {
        const code = orbsSig[i];
        if (code === '0') orbsHtml += '<span class="team-orb"></span>';
        else if (code === 'F') orbsHtml += '<span class="team-orb fainted"></span>';
        else orbsHtml += '<span class="team-orb healthy"></span>';
      }
      this.orbsEl.innerHTML = orbsHtml;
    }

    const muted = soundEngine.isMuted();
    if (muted !== this.lastMuted) {
      this.lastMuted = muted;
      this.muteBtn.textContent = muted ? '🔇' : '🔊';
    }

    const coordsText = `X:${Math.round(state.player.x)}`;
    if (coordsText !== this.lastCoordsText) {
      this.lastCoordsText = coordsText;
      this.minimapLabelEl.textContent = coordsText;
    }

    const isReady = nearbyInteractable !== null;
    let interactLabel = 'Action';
    if (nearbyInteractable) {
      const kind = nearbyInteractable.prop.kind;
      if (kind === 'mentor_shrine') {
        interactLabel = state.party.length === 0 ? '✦ Bond' : '✦ Heal';
      } else if (kind === 'lantern_heal') {
        interactLabel = '✦ Heal Party';
      } else if (kind === 'clay_pot') {
        interactLabel = '✦ Break Pot';
      } else if (kind === 'ward_stone') {
        interactLabel = '✦ Ward-Stone';
      } else {
        interactLabel = '✦ Interact';
      }
    }
    if (isReady !== this.lastInteractReady) {
      this.lastInteractReady = isReady;
      this.touchInteractBtn.classList.toggle('ready', isReady);
    }
    if (interactLabel !== this.lastInteractLabel) {
      this.lastInteractLabel = interactLabel;
      this.touchInteractLabelEl.textContent = interactLabel;
    }

    // Dirty-check Minimap Canvas redraw: only redraw when quantized player position (4px) or zone/props change!
    const brokenTotal =
      (state.zoneMemory.taltoli_ghat?.brokenPropIds.length ?? 0) +
      (state.zoneMemory.banshbon_trail?.brokenPropIds.length ?? 0) +
      (state.zoneMemory.lal_mati_shrine?.brokenPropIds.length ?? 0);
    const minimapSig = `${zoneId}|${state.player.x >> 2}|${state.player.z >> 2}|${state.party.length}|${brokenTotal}`;
    if (minimapSig !== this.lastMinimapSig) {
      this.lastMinimapSig = minimapSig;
      this.renderMinimap(state);
    }
  }

  private renderMinimap(state: GameState): void {
    const ctx = this.minimapCtx;
    const W = this.minimapCanvas.width;
    const H = this.minimapCanvas.height;

    ctx.fillStyle = '#0e1520';
    ctx.fillRect(0, 0, W, H);

    const pad = 6;
    const gap = 8;
    const segW = (W - pad * 2 - gap * 2) / 3;
    const segY = 17;
    const segH = 44;

    ORDERED_ZONES.forEach((zId, idx) => {
      const zDef = ZONES_DATA[zId];
      const sx = pad + idx * (segW + gap);
      const isCurrent = state.player.zoneId === zId;
      const visited = isCurrent || Boolean(state.zoneMemory[zId]?.visited);

      if (idx < 2) {
        ctx.strokeStyle = state.party.length > 0 ? '#deb057' : 'rgba(222, 176, 87, 0.3)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(sx + segW, segY + segH * 0.5);
        ctx.lineTo(sx + segW + gap, segY + segH * 0.5);
        ctx.stroke();
      }

      ctx.fillStyle = isCurrent
        ? zId === 'taltoli_ghat'
          ? 'rgba(138, 86, 42, 0.48)'
          : zId === 'banshbon_trail'
            ? 'rgba(46, 108, 78, 0.48)'
            : 'rgba(128, 48, 64, 0.52)'
        : visited
          ? 'rgba(42, 52, 68, 0.55)'
          : 'rgba(24, 30, 42, 0.5)';
      ctx.strokeStyle = isCurrent ? '#fae09e' : 'rgba(222, 176, 87, 0.35)';
      ctx.lineWidth = isCurrent ? 1.8 : 1;
      ctx.beginPath();
      ctx.roundRect(sx, segY, segW, segH, 5);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isCurrent ? '#fae09e' : '#9aa4b8';
      ctx.font = '700 9px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(
        idx === 0 ? '1. Taltoli' : idx === 1 ? '2. Banshbon' : '3. Lal-Mati',
        sx + segW * 0.5,
        12
      );

      for (const patch of zDef.encounterPatches) {
        const px0 = sx + (patch.xMin / zDef.worldWidth) * segW;
        const pw = ((patch.xMax - patch.xMin) / zDef.worldWidth) * segW;
        ctx.fillStyle = 'rgba(72, 206, 126, 0.28)';
        ctx.fillRect(px0, segY + 4, pw, segH - 8);
      }

      const props = getActiveZoneProps(state, zId);
      for (const prop of props) {
        if (prop.kind === 'pillar' || prop.kind === 'tall_reeds') continue;
        const px = sx + (prop.x / zDef.worldWidth) * segW;
        const py =
          segY +
          6 +
          ((prop.z - zDef.zMin) / Math.max(1, zDef.zMax - zDef.zMin)) * (segH - 12);
        ctx.fillStyle =
          prop.kind === 'ward_stone'
            ? '#d978ff'
            : prop.kind === 'clay_pot'
              ? '#e5834b'
              : '#ffd66b';
        ctx.beginPath();
        ctx.arc(px, py, prop.kind === 'ward_stone' ? 3.2 : 2.2, 0, Math.PI * 2);
        ctx.fill();
      }

      if (isCurrent) {
        const px = sx + (state.player.x / zDef.worldWidth) * segW;
        const py =
          segY +
          6 +
          ((state.player.z - zDef.zMin) / Math.max(1, zDef.zMax - zDef.zMin)) * (segH - 12);

        ctx.fillStyle = 'rgba(110, 245, 255, 0.35)';
        ctx.beginPath();
        ctx.arc(px, py, 6.5, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#121824';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(px, py, 3.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    });
  }
}
