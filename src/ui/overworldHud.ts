// Overworld HUD & Live 3-Zone Connected Minimap for Pranbhoomi: Echoes of the Black Monsoon

import {
  SPECIES_DATA,
  ZONES_DATA,
  getActiveZoneProps,
  type GameState,
  type ZoneId,
} from '../sim';
import { soundEngine } from '../audio/soundEngine';

export interface OverworldHudCallbacks {
  onOpenParty: () => void;
  onOpenBag: () => void;
  onOpenWorldMap: () => void;
  onOpenSave: () => void;
  onToggleMute: () => void;
}

const ORDERED_ZONES: ZoneId[] = ['taltoli_ghat', 'banshbon_trail', 'lal_mati_shrine'];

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

  constructor(parent: HTMLElement, callbacks: OverworldHudCallbacks) {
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
          <button type="button" class="pran-btn" data-testid="ow-party-btn">🪷 Pranjib [P]</button>
          <button type="button" class="pran-btn slate" data-testid="ow-bag-btn">🏺 Thole [B]</button>
          <button type="button" class="pran-btn slate" data-testid="ow-map-btn">🗺️ Map</button>
          <button type="button" class="pran-btn slate" data-testid="ow-save-btn">📜 Save</button>
          <button type="button" class="pran-btn slate" data-testid="ow-mute-btn">🔊 [M]</button>
        </div>
      </div>

      <div class="ow-controls-bar">
        WASD / Arrows / Click: Walk • E / Space: Interact • P: Pranjib Party • B: Thole Bag • M: Audio Mute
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
    this.minimapCtx = this.minimapCanvas.getContext('2d')!;
    this.muteBtn = this.root.querySelector('[data-testid="ow-mute-btn"]')!;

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
    this.muteBtn.addEventListener('click', () => {
      callbacks.onToggleMute();
    });
  }

  public setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
  }

  public update(state: GameState): void {
    const zone = ZONES_DATA[state.player.zoneId];
    this.zoneTitleEl.textContent = zone.name;
    this.zoneBnEl.textContent = zone.bengaliName;
    this.zoneSubEl.textContent = zone.subtitle;

    // Story Objective Tracker
    if (state.party.length === 0) {
      this.objectiveEl.textContent = '✦ Read Mentor Letter & Bond at Ghat Lantern';
    } else if (!state.storyFlags.lalMatiSealRestored) {
      this.objectiveEl.textContent =
        state.player.zoneId === 'lal_mati_shrine'
          ? '✦ Inspect the Cracked Ward-Stone East'
          : '✦ Journey East to Restore Lal-Mati Shrine';
    } else {
      this.objectiveEl.textContent = '✦ First Ward-Seal Restored • Free-Roam & Rematch';
    }

    // Lead Pranjib & 6 Team Orbs
    if (state.party.length === 0) {
      this.leadSummaryEl.textContent = 'No Sur-Bandhon Formed';
    } else {
      const lead = state.party[0];
      const sp = SPECIES_DATA[lead.speciesId];
      this.leadSummaryEl.textContent = `${sp.name} Lv.${lead.level} (${lead.currentHp}/${lead.maxHp} HP)`;
    }

    let orbsHtml = '';
    for (let i = 0; i < 6; i++) {
      const member = state.party[i];
      if (!member) {
        orbsHtml += '<span class="team-orb"></span>';
      } else if (member.currentHp <= 0) {
        orbsHtml += '<span class="team-orb fainted"></span>';
      } else {
        orbsHtml += '<span class="team-orb healthy"></span>';
      }
    }
    this.orbsEl.innerHTML = orbsHtml;

    this.muteBtn.textContent = soundEngine.isMuted() ? '🔇 [M]' : '🔊 [M]';
    this.minimapLabelEl.textContent = `X:${Math.round(state.player.x)}`;

    this.renderMinimap(state);
  }

  private renderMinimap(state: GameState): void {
    const ctx = this.minimapCtx;
    const W = this.minimapCanvas.width; // 280
    const H = this.minimapCanvas.height; // 68
    ctx.clearRect(0, 0, W, H);

    // Background river-delta slate
    ctx.fillStyle = '#0e1520';
    ctx.fillRect(0, 0, W, H);

    // Render 3 connected zone boxes left-to-right: Taltoli Ghat -> Banshbon Trail -> Lal-Mati Shrine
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

      // Connecting golden bridge line to next zone
      if (idx < 2) {
        ctx.strokeStyle = state.party.length > 0 ? '#deb057' : 'rgba(222, 176, 87, 0.3)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(sx + segW, segY + segH * 0.5);
        ctx.lineTo(sx + segW + gap, segY + segH * 0.5);
        ctx.stroke();
      }

      // Zone floor fill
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

      // Zone tiny label above
      ctx.fillStyle = isCurrent ? '#fae09e' : '#9aa4b8';
      ctx.font = '700 9px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(
        idx === 0 ? '1. Taltoli' : idx === 1 ? '2. Banshbon' : '3. Lal-Mati',
        sx + segW * 0.5,
        12
      );

      // Encounter reed patches inside zone
      for (const patch of zDef.encounterPatches) {
        const px0 = sx + (patch.xMin / zDef.worldWidth) * segW;
        const pw = ((patch.xMax - patch.xMin) / zDef.worldWidth) * segW;
        ctx.fillStyle = 'rgba(72, 206, 126, 0.28)';
        ctx.fillRect(px0, segY + 4, pw, segH - 8);
      }

      // Active props (lanterns, intact pots, ward-stone)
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

      // Live Player Dot in active zone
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
