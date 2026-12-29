// Upgraded Tactical 2.5D Battle HUD for Pranbhoomi: Echoes of the Black Monsoon
// Pre-allocates interactive DOM controls and strictly dirty-checks all HUD fields so unchanged 60 fps
// animation frames perform ZERO DOM writes or style recalculations.

import {
  ELEMENT_TYPES,
  GAME_SPEC,
  MOVES_DATA,
  SPECIES_DATA,
  formatStatusName,
  getMoveEffectivenessPreview,
  hasAnyPp,
  type ActiveStatus,
  type BattleState,
  type EffectivenessPreview,
  type GameState,
  type StatStages,
} from '../sim';
import { soundEngine } from '../audio/soundEngine';

export interface BattleHudCallbacks {
  onSelectMove: (moveIndex: number) => void;
  onToggleSurAwaken: () => void;
  onOpenParty: () => void;
  onOpenBag: () => void;
  onEscape: () => void;
  onToggleSpeed: () => void;
  onTogglePause: () => void;
  onTogglePerf: () => void;
  onToggleMute: () => void;
}

interface MoveCardRefs {
  btn: HTMLButtonElement;
  stripe: HTMLElement;
  nameEl: HTMLElement;
  typePill: HTMLElement;
  catTag: HTMLElement;
  metaEl: HTMLElement;
  effPill: HTMLElement;
  lastSig: string;
  lastDisabled: boolean | null;
}

function hpColorForRatio(ratio: number): string {
  if (ratio > 0.5) return 'var(--hp-high)';
  if (ratio > 0.22) return 'var(--hp-mid)';
  return 'var(--hp-low)';
}

function renderPillsHtml(stages: StatStages, status: ActiveStatus | null): string {
  const parts: string[] = [];
  if (status) {
    const label = formatStatusName(status.type);
    parts.push(`<span class="status-badge status-${status.type}">${label}</span>`);
  }
  const keys: Array<{ key: keyof StatStages; label: string }> = [
    { key: 'atk', label: 'ATK' },
    { key: 'def', label: 'DEF' },
    { key: 'spd', label: 'SPD' },
  ];
  for (const { key, label } of keys) {
    const val = stages[key];
    if (val !== 0) {
      const cls = val < 0 ? 'stage-pill neg' : 'stage-pill';
      const sign = val > 0 ? `+${val}` : `${val}`;
      parts.push(`<span class="${cls}">${label} ${sign}</span>`);
    }
  }
  return parts.join('');
}

export class BattleHud {
  private root: HTMLElement;

  // Player Banner
  private playerLvEl: HTMLElement;
  private playerNameEl: HTMLElement;
  private playerOrbsEl: HTMLElement;
  private playerHpFill: HTMLElement;
  private playerHpNums: HTMLElement;
  private playerExpFill: HTMLElement;
  private surLabelEl: HTMLElement;
  private surFillEl: HTMLElement;
  private surAwakenBtn: HTMLButtonElement;
  private playerPillsEl: HTMLElement;

  // Enemy Banner
  private enemyBannerEl: HTMLElement;
  private enemyLvEl: HTMLElement;
  private enemyNameEl: HTMLElement;
  private enemyBossTagEl: HTMLElement;
  private enemyOrbsEl: HTMLElement;
  private enemyHpFill: HTMLElement;
  private enemyHpNums: HTMLElement;
  private enemyPillsEl: HTMLElement;

  // Utility Bar & Check Record Drawer
  private speedBtn: HTMLButtonElement;
  private pauseBtn: HTMLButtonElement;
  private recordBtn: HTMLButtonElement;
  private perfBtn: HTMLButtonElement;
  private muteBtn: HTMLButtonElement;
  private recordDrawer: HTMLElement;
  private recordListEl: HTMLElement;
  private recordOpen = false;
  private renderedBattleId = '';
  private renderedLogCount = -1;

  // Docks
  private moveCards: MoveCardRefs[] = [];
  private partyBtn: HTMLButtonElement;
  private bagBtn: HTMLButtonElement;
  private escapeBtn: HTMLButtonElement;
  private escapeSubEl: HTMLElement;

  // Dirty-check scalar caches
  private lastFrameSig = '';
  private lastPlayerHeaderSig = '';
  private lastPlayerHpSig = '';
  private lastPlayerExpPct = '';
  private lastPlayerOrbsSig = '';
  private lastSurSig = '';
  private lastPlayerPillsSig = '__init__';

  private lastEnemyHeaderSig = '';
  private lastEnemyHpSig = '';
  private lastEnemyOrbsSig = '';
  private lastEnemyPillsSig = '__init__';
  private lastUtilSig = '';
  private lastDocksSig = '';

  constructor(parent: HTMLElement, callbacks: BattleHudCallbacks) {
    this.root = document.createElement('div');
    this.root.className = 'battle-hud-root hidden';
    this.root.setAttribute('data-testid', 'battle-hud');

    this.root.innerHTML = `
      <!-- Top-Left Player Status Banner -->
      <div class="battle-player-banner alpona-panel" data-testid="player-status-banner">
        <div class="banner-top-row">
          <div class="banner-name-group">
            <span class="lv-diamond" data-role="p-lv">Lv.5</span>
            <span class="banner-name serif-title" data-role="p-name">Agnipakhi</span>
          </div>
          <div class="team-orbs" data-role="p-orbs"></div>
        </div>
        <div class="hp-row">
          <div class="hp-track"><div class="hp-fill" data-role="p-hp-fill"></div></div>
          <span class="hp-numbers" data-role="p-hp-nums">100 / 100</span>
        </div>
        <div class="exp-track"><div class="exp-fill" data-role="p-exp-fill"></div></div>
        <div class="sur-row">
          <span class="sur-label" data-role="sur-label">SUR 0%</span>
          <div class="sur-track"><div class="sur-fill" data-role="sur-fill"></div></div>
          <button type="button" class="sur-awaken-btn hidden" data-testid="sur-awaken-btn">
            ✦ Sur-Awaken (1.35×)
          </button>
        </div>
        <div class="pills-row" data-role="p-pills"></div>
      </div>

      <!-- Top-Right Utility Controls -->
      <div class="battle-utility-bar">
        <button type="button" class="pran-btn slate" data-testid="speed-toggle">⚡ 1× Speed</button>
        <button type="button" class="pran-btn slate" data-testid="pause-btn">⏸ Pause</button>
        <button type="button" class="pran-btn slate" data-testid="check-record-btn">📜 Check Record</button>
        <button type="button" class="pran-btn slate" data-testid="battle-perf-btn" title="Toggle FPS & frame-time counter [F]">⏱ FPS</button>
        <button type="button" class="pran-btn slate" data-testid="battle-mute-btn">🔊</button>
      </div>

      <!-- Upper-Right Enemy Status Banner -->
      <div class="battle-enemy-banner alpona-panel" data-testid="enemy-status-banner">
        <div class="banner-top-row">
          <div class="banner-name-group">
            <span class="lv-diamond" data-role="e-lv">Lv.4</span>
            <span class="banner-name serif-title" data-role="e-name">Jonakipoka</span>
            <span class="boss-crown-tag hidden" data-role="e-boss-tag">☠ Corrupted Guardian</span>
          </div>
          <div class="team-orbs" data-role="e-orbs"></div>
        </div>
        <div class="hp-row">
          <div class="hp-track"><div class="hp-fill" data-role="e-hp-fill"></div></div>
          <span class="hp-numbers" data-role="e-hp-nums">100 / 100</span>
        </div>
        <div class="pills-row" data-role="e-pills"></div>
      </div>

      <!-- Check Record Slide-Over Combat Log -->
      <div class="record-drawer alpona-panel hidden" data-testid="record-drawer">
        <div class="record-header">
          <strong class="serif-title" style="color: var(--brass-bright); font-size: 15px;">
            📜 Sur-Bandhon Combat Record
          </strong>
          <button type="button" class="pran-btn slate" data-testid="close-record-btn" style="padding: 4px 10px; min-height: 32px; font-size: 11.5px;">
            Close ✕
          </button>
        </div>
        <div class="record-list" data-role="record-list"></div>
      </div>

      <!-- Bottom-Left Command Dock (4 Thumb-Friendly Move Cards) -->
      <div class="battle-moves-dock alpona-panel" data-testid="moves-dock"></div>

      <!-- Bottom-Right Tactical Dock (3 Thumb-Friendly Action Cards) -->
      <div class="battle-actions-dock alpona-panel" data-testid="actions-dock">
        <button type="button" class="tactical-card" data-testid="action-party">
          <span class="tactical-icon">🪷</span>
          <span class="tactical-title serif-title">Pranjib</span>
          <span class="tactical-sub">6-Slot Party</span>
        </button>
        <button type="button" class="tactical-card bag-card" data-testid="action-bag">
          <span class="tactical-icon">🏺</span>
          <span class="tactical-title serif-title">Thole / Bag</span>
          <span class="tactical-sub">Herbs & Pran-Kosh</span>
        </button>
        <button type="button" class="tactical-card escape-card" data-testid="action-escape">
          <span class="tactical-icon">🛶</span>
          <span class="tactical-title serif-title">Escape</span>
          <span class="tactical-sub" data-role="escape-sub">Retreat to Trail</span>
        </button>
      </div>
    `;

    parent.appendChild(this.root);

    this.playerLvEl = this.root.querySelector('[data-role="p-lv"]')!;
    this.playerNameEl = this.root.querySelector('[data-role="p-name"]')!;
    this.playerOrbsEl = this.root.querySelector('[data-role="p-orbs"]')!;
    this.playerHpFill = this.root.querySelector('[data-role="p-hp-fill"]')!;
    this.playerHpNums = this.root.querySelector('[data-role="p-hp-nums"]')!;
    this.playerExpFill = this.root.querySelector('[data-role="p-exp-fill"]')!;
    this.surLabelEl = this.root.querySelector('[data-role="sur-label"]')!;
    this.surFillEl = this.root.querySelector('[data-role="sur-fill"]')!;
    this.surAwakenBtn = this.root.querySelector('[data-testid="sur-awaken-btn"]')!;
    this.playerPillsEl = this.root.querySelector('[data-role="p-pills"]')!;

    this.enemyBannerEl = this.root.querySelector('[data-testid="enemy-status-banner"]')!;
    this.enemyLvEl = this.root.querySelector('[data-role="e-lv"]')!;
    this.enemyNameEl = this.root.querySelector('[data-role="e-name"]')!;
    this.enemyBossTagEl = this.root.querySelector('[data-role="e-boss-tag"]')!;
    this.enemyOrbsEl = this.root.querySelector('[data-role="e-orbs"]')!;
    this.enemyHpFill = this.root.querySelector('[data-role="e-hp-fill"]')!;
    this.enemyHpNums = this.root.querySelector('[data-role="e-hp-nums"]')!;
    this.enemyPillsEl = this.root.querySelector('[data-role="e-pills"]')!;

    this.speedBtn = this.root.querySelector('[data-testid="speed-toggle"]')!;
    this.pauseBtn = this.root.querySelector('[data-testid="pause-btn"]')!;
    this.recordBtn = this.root.querySelector('[data-testid="check-record-btn"]')!;
    this.perfBtn = this.root.querySelector('[data-testid="battle-perf-btn"]')!;
    this.muteBtn = this.root.querySelector('[data-testid="battle-mute-btn"]')!;
    this.recordDrawer = this.root.querySelector('[data-testid="record-drawer"]')!;
    this.recordListEl = this.root.querySelector('[data-role="record-list"]')!;

    this.partyBtn = this.root.querySelector('[data-testid="action-party"]')!;
    this.bagBtn = this.root.querySelector('[data-testid="action-bag"]')!;
    this.escapeBtn = this.root.querySelector('[data-testid="action-escape"]')!;
    this.escapeSubEl = this.root.querySelector('[data-role="escape-sub"]')!;

    const movesDock = this.root.querySelector('[data-testid="moves-dock"]')!;
    for (let idx = 0; idx < 4; idx++) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'move-card';
      btn.setAttribute('data-testid', `move-card-${idx}`);
      btn.innerHTML = `
        <span class="move-card-stripe"></span>
        <div class="move-card-top">
          <span class="move-name serif-title"></span>
          <div class="move-badges">
            <span class="type-pill"></span>
            <span class="cat-tag"></span>
          </div>
        </div>
        <div class="move-card-bottom">
          <span class="move-meta"></span>
          <span class="eff-pill"></span>
        </div>
      `;
      btn.addEventListener('pointerenter', (ev) => {
        if (ev.pointerType === 'mouse' && !btn.disabled) soundEngine.playUiHover();
      });
      btn.addEventListener('click', () => {
        if (!btn.disabled) {
          soundEngine.playUiSelect();
          callbacks.onSelectMove(idx);
        }
      });
      movesDock.appendChild(btn);

      this.moveCards.push({
        btn,
        stripe: btn.querySelector('.move-card-stripe')!,
        nameEl: btn.querySelector('.move-name')!,
        typePill: btn.querySelector('.type-pill')!,
        catTag: btn.querySelector('.cat-tag')!,
        metaEl: btn.querySelector('.move-meta')!,
        effPill: btn.querySelector('.eff-pill')!,
        lastSig: '',
        lastDisabled: null,
      });
    }

    this.surAwakenBtn.addEventListener('click', () => {
      soundEngine.playUiSelect();
      callbacks.onToggleSurAwaken();
    });
    this.partyBtn.addEventListener('click', () => {
      if (!this.partyBtn.disabled) {
        soundEngine.playUiSelect();
        callbacks.onOpenParty();
      }
    });
    this.bagBtn.addEventListener('click', () => {
      if (!this.bagBtn.disabled) {
        soundEngine.playUiSelect();
        callbacks.onOpenBag();
      }
    });
    this.escapeBtn.addEventListener('click', () => {
      if (!this.escapeBtn.disabled) {
        soundEngine.playUiSelect();
        callbacks.onEscape();
      }
    });
    this.speedBtn.addEventListener('click', () => {
      soundEngine.playUiSelect();
      callbacks.onToggleSpeed();
    });
    this.pauseBtn.addEventListener('click', () => {
      soundEngine.playUiSelect();
      callbacks.onTogglePause();
    });
    this.recordBtn.addEventListener('click', () => {
      soundEngine.playUiSelect();
      this.toggleRecordDrawer();
    });
    this.root.querySelector('[data-testid="close-record-btn"]')!.addEventListener('click', () => {
      soundEngine.playUiSelect();
      this.setRecordDrawerOpen(false);
    });
    this.perfBtn.addEventListener('click', () => {
      soundEngine.playUiSelect();
      callbacks.onTogglePerf();
    });
    this.muteBtn.addEventListener('click', () => {
      callbacks.onToggleMute();
    });
  }

  public setPerfActive(active: boolean): void {
    this.perfBtn.classList.toggle('active-toggle', active);
  }

  public setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
    if (!visible) {
      this.setRecordDrawerOpen(false);
      this.lastFrameSig = '';
    }
  }

  public isRecordDrawerOpen(): boolean {
    return this.recordOpen;
  }

  public toggleRecordDrawer(): void {
    this.setRecordDrawerOpen(!this.recordOpen);
  }

  public setRecordDrawerOpen(open: boolean): void {
    this.recordOpen = open;
    this.recordDrawer.classList.toggle('hidden', !open);
    this.recordBtn.classList.toggle('active-toggle', open);
  }

  public update(
    battle: BattleState,
    state: GameState,
    displayHp: { playerHp: number; enemyHp: number },
    controlsLocked: boolean,
    speedMultiplier: 1 | 2,
    paused: boolean
  ): void {
    const activePlayer = battle.playerParty[battle.activePlayerIndex];
    if (!activePlayer) return;

    const muted = soundEngine.isMuted();
    const m0 = activePlayer.moves[0]?.currentPp ?? -1;
    const m1 = activePlayer.moves[1]?.currentPp ?? -1;
    const m2 = activePlayer.moves[2]?.currentPp ?? -1;
    const m3 = activePlayer.moves[3]?.currentPp ?? -1;

    // Fast whole-HUD dirty-check: returns in < 0.005 ms with ZERO DOM mutations on idle frames!
    const frameSig =
      `${battle.id}|${battle.turn}|${battle.activePlayerIndex}|${activePlayer.uid}|${activePlayer.level}|${activePlayer.exp}|` +
      `${displayHp.playerHp}|${displayHp.enemyHp}|${battle.surGauge}|${battle.surAwakenArmed ? 1 : 0}|` +
      `${controlsLocked ? 1 : 0}|${speedMultiplier}|${paused ? 1 : 0}|${muted ? 1 : 0}|${battle.outcome}|` +
      `${battle.log.length}|${m0},${m1},${m2},${m3}|` +
      `${battle.playerStages.atk},${battle.playerStages.def},${battle.playerStages.spd}|${activePlayer.status?.type ?? ''}|` +
      `${battle.enemyStages.atk},${battle.enemyStages.def},${battle.enemyStages.spd}|${battle.enemy.status?.type ?? ''}|${state.seenSpecies.length}`;

    if (frameSig === this.lastFrameSig) {
      return;
    }
    this.lastFrameSig = frameSig;

    const playerSp = SPECIES_DATA[activePlayer.speciesId];
    const enemySp = SPECIES_DATA[battle.enemy.speciesId];

    // 1. Player Banner
    const pHeaderSig = `${activePlayer.level}|${activePlayer.nickname ?? playerSp.name}`;
    if (pHeaderSig !== this.lastPlayerHeaderSig) {
      this.lastPlayerHeaderSig = pHeaderSig;
      this.playerLvEl.textContent = `Lv.${activePlayer.level}`;
      this.playerNameEl.textContent = activePlayer.nickname ?? playerSp.name;
    }

    const pHpSig = `${displayHp.playerHp}/${activePlayer.maxHp}`;
    if (pHpSig !== this.lastPlayerHpSig) {
      this.lastPlayerHpSig = pHpSig;
      const pRatio = Math.max(0, Math.min(1, displayHp.playerHp / Math.max(1, activePlayer.maxHp)));
      this.playerHpFill.style.width = `${(pRatio * 100).toFixed(1)}%`;
      this.playerHpFill.style.backgroundColor = hpColorForRatio(pRatio);
      this.playerHpNums.textContent = `${displayHp.playerHp} / ${activePlayer.maxHp}`;
    }

    const expPct = `${(
      Math.max(0, Math.min(1, activePlayer.exp / Math.max(1, activePlayer.nextLevelExp))) * 100
    ).toFixed(1)}%`;
    if (expPct !== this.lastPlayerExpPct) {
      this.lastPlayerExpPct = expPct;
      this.playerExpFill.style.width = expPct;
    }

    let pOrbsSig = '';
    for (let i = 0; i < 6; i++) {
      const m = battle.playerParty[i];
      pOrbsSig += !m ? '0' : m.currentHp <= 0 ? 'F' : 'H';
    }
    if (pOrbsSig !== this.lastPlayerOrbsSig) {
      this.lastPlayerOrbsSig = pOrbsSig;
      let pOrbs = '';
      for (let i = 0; i < 6; i++) {
        const c = pOrbsSig[i];
        if (c === '0') pOrbs += '<span class="team-orb"></span>';
        else if (c === 'F') pOrbs += '<span class="team-orb fainted"></span>';
        else pOrbs += '<span class="team-orb healthy"></span>';
      }
      this.playerOrbsEl.innerHTML = pOrbs;
    }

    const surPct = Math.max(
      0,
      Math.min(100, Math.round((battle.surGauge / GAME_SPEC.battle.surMax) * 100))
    );
    const surLocked = controlsLocked || battle.outcome !== 'ongoing';
    const surSig = `${surPct}|${battle.surAwakenArmed ? 1 : 0}|${surLocked ? 1 : 0}`;
    if (surSig !== this.lastSurSig) {
      this.lastSurSig = surSig;
      this.surLabelEl.textContent = `SUR ${surPct}%`;
      this.surFillEl.style.width = `${surPct}%`;
      const surReady = battle.surGauge >= GAME_SPEC.battle.surMax;
      this.surAwakenBtn.classList.toggle('hidden', !surReady);
      this.surAwakenBtn.classList.toggle('armed', battle.surAwakenArmed);
      this.surAwakenBtn.disabled = surLocked;
      this.surAwakenBtn.textContent = battle.surAwakenArmed
        ? '✦ AWAKENED (1.35×)'
        : '✦ Sur-Awaken';
    }

    const pPillsSig = renderPillsHtml(battle.playerStages, activePlayer.status);
    if (pPillsSig !== this.lastPlayerPillsSig) {
      this.lastPlayerPillsSig = pPillsSig;
      this.playerPillsEl.innerHTML = pPillsSig;
    }

    // 2. Enemy Banner
    const eHeaderSig = `${battle.isBoss ? 1 : 0}|${battle.enemy.level}|${enemySp.name}`;
    if (eHeaderSig !== this.lastEnemyHeaderSig) {
      this.lastEnemyHeaderSig = eHeaderSig;
      this.enemyBannerEl.classList.toggle('is-boss', battle.isBoss);
      this.enemyLvEl.textContent = `Lv.${battle.enemy.level}`;
      this.enemyNameEl.textContent = enemySp.name;
      this.enemyBossTagEl.classList.toggle('hidden', !battle.isBoss);
    }

    const eHpSig = `${displayHp.enemyHp}/${battle.enemy.maxHp}`;
    if (eHpSig !== this.lastEnemyHpSig) {
      this.lastEnemyHpSig = eHpSig;
      const eRatio = Math.max(0, Math.min(1, displayHp.enemyHp / Math.max(1, battle.enemy.maxHp)));
      this.enemyHpFill.style.width = `${(eRatio * 100).toFixed(1)}%`;
      this.enemyHpFill.style.backgroundColor = hpColorForRatio(eRatio);
      this.enemyHpNums.textContent = `${displayHp.enemyHp} / ${battle.enemy.maxHp}`;
    }

    const eOrbsSig = `${battle.enemyTeamCount}|${displayHp.enemyHp <= 0 ? 'F' : 'H'}`;
    if (eOrbsSig !== this.lastEnemyOrbsSig) {
      this.lastEnemyOrbsSig = eOrbsSig;
      let eOrbs = '';
      for (let i = 0; i < 6; i++) {
        if (i >= battle.enemyTeamCount) eOrbs += '<span class="team-orb"></span>';
        else if (i === 0 && displayHp.enemyHp <= 0) eOrbs += '<span class="team-orb fainted"></span>';
        else eOrbs += '<span class="team-orb healthy"></span>';
      }
      this.enemyOrbsEl.innerHTML = eOrbs;
    }

    const ePillsSig = renderPillsHtml(battle.enemyStages, battle.enemy.status);
    if (ePillsSig !== this.lastEnemyPillsSig) {
      this.lastEnemyPillsSig = ePillsSig;
      this.enemyPillsEl.innerHTML = ePillsSig;
    }

    // 3. Utility Bar
    const utilSig = `${speedMultiplier}|${paused ? 1 : 0}|${muted ? 1 : 0}`;
    if (utilSig !== this.lastUtilSig) {
      this.lastUtilSig = utilSig;
      this.speedBtn.textContent = `⚡ ${speedMultiplier}× Speed`;
      this.speedBtn.classList.toggle('active-toggle', speedMultiplier === 2);
      this.pauseBtn.textContent = paused ? '▶ Resume' : '⏸ Pause';
      this.pauseBtn.classList.toggle('active-toggle', paused);
      this.muteBtn.textContent = muted ? '🔇' : '🔊';
    }

    // 4. 4 Move Cards
    const anyPpLeft = hasAnyPp(activePlayer);
    const inputDisabled = controlsLocked || paused || battle.outcome !== 'ongoing';

    for (let idx = 0; idx < 4; idx++) {
      const card = this.moveCards[idx];
      const slot = activePlayer.moves[idx];
      if (!slot) {
        if (card.lastSig !== '__hidden__') {
          card.lastSig = '__hidden__';
          card.btn.classList.add('hidden');
        }
        continue;
      }

      const moveDef = MOVES_DATA[slot.moveId];
      let eff: EffectivenessPreview = 'neutral';
      if (moveDef.power > 0) {
        eff = getMoveEffectivenessPreview(moveDef.id, battle.enemy.speciesId, state);
      }

      const cardSig = `${slot.moveId}|${slot.currentPp}|${slot.maxPp}|${battle.surAwakenArmed ? 1 : 0}|${eff}`;
      if (cardSig !== card.lastSig) {
        card.lastSig = cardSig;
        card.btn.classList.remove('hidden');
        const elemDef = ELEMENT_TYPES[moveDef.type];

        card.stripe.style.backgroundColor = elemDef.color;
        card.nameEl.textContent =
          battle.surAwakenArmed && moveDef.power > 0
            ? `✦ ${moveDef.name}`
            : moveDef.name;
        card.typePill.textContent = `${elemDef.icon} ${elemDef.name}`;
        card.typePill.style.backgroundColor = elemDef.color;
        card.catTag.textContent = moveDef.category;

        const dispPower =
          moveDef.power > 0
            ? `PWR ${
                battle.surAwakenArmed
                  ? Math.round(moveDef.power * GAME_SPEC.battle.surAwakenMultiplier)
                  : moveDef.power
              }`
            : 'STATUS';
        card.metaEl.textContent = `${dispPower} • PP ${slot.currentPp}/${slot.maxPp}`;

        if (moveDef.power === 0) {
          card.effPill.className = 'eff-pill eff-neutral';
          card.effPill.textContent = 'Tactical';
        } else if (eff === 'super') {
          card.effPill.className = 'eff-pill eff-super';
          card.effPill.textContent = 'Super Effective ▲';
        } else if (eff === 'resist') {
          card.effPill.className = 'eff-pill eff-resist';
          card.effPill.textContent = 'Resisted ▼';
        } else if (eff === 'neutral') {
          card.effPill.className = 'eff-pill eff-neutral';
          card.effPill.textContent = 'Neutral';
        } else {
          card.effPill.className = 'eff-pill eff-neutral';
          card.effPill.textContent = 'Unrecorded ?';
        }

        card.btn.style.borderColor = battle.surAwakenArmed
          ? '#ffe885'
          : 'rgba(222, 176, 87, 0.72)';
      }

      const outOfPp = slot.currentPp <= 0 && (anyPpLeft || idx !== 0);
      const nextDisabled = inputDisabled || outOfPp;
      if (nextDisabled !== card.lastDisabled) {
        card.lastDisabled = nextDisabled;
        card.btn.disabled = nextDisabled;
      }
    }

    // 5. Tactical Action Cards
    const docksSig = `${inputDisabled ? 1 : 0}|${battle.canEscape ? 1 : 0}`;
    if (docksSig !== this.lastDocksSig) {
      this.lastDocksSig = docksSig;
      this.partyBtn.disabled = inputDisabled;
      this.bagBtn.disabled = inputDisabled;
      this.escapeBtn.disabled = inputDisabled || !battle.canEscape;
      if (!battle.canEscape) {
        this.escapeSubEl.textContent = 'Blocked by Boss Ward';
        this.escapeBtn.title = 'Cannot escape from a corrupted Shrine Guardian battle!';
      } else {
        this.escapeSubEl.textContent = 'Retreat to Trail';
        this.escapeBtn.title = 'Attempt to retreat from wild encounter';
      }
    }

    // 6. Check Record Combat Log (updated only when log length changes)
    if (this.renderedBattleId !== battle.id || this.renderedLogCount !== battle.log.length) {
      this.renderedBattleId = battle.id;
      this.renderedLogCount = battle.log.length;
      this.renderLogEntries(battle);
    }
  }

  private renderLogEntries(battle: BattleState): void {
    this.recordListEl.innerHTML = battle.log
      .map((entry) => {
        const actorCls =
          entry.actor === 'enemy'
            ? 'actor-enemy'
            : entry.actor === 'system'
              ? 'actor-system'
              : 'actor-player';
        const tags: string[] = [`Turn ${entry.turn}`];
        if (entry.damage !== undefined) tags.push(`-${entry.damage} HP`);
        if (entry.heal !== undefined) tags.push(`+${entry.heal} HP`);
        if (entry.isCrit) tags.push('CRIT');
        if (entry.effectiveness === 'super') tags.push('1.5× Super');
        else if (entry.effectiveness === 'resist') tags.push('0.65× Resisted');
        if (entry.statDelta) {
          const s = entry.statDelta.delta > 0 ? `+${entry.statDelta.delta}` : `${entry.statDelta.delta}`;
          tags.push(`${entry.statDelta.stat.toUpperCase()} ${s}`);
        }
        if (entry.statusTick) {
          tags.push(`${formatStatusName(entry.statusTick.status)} -${entry.statusTick.damage}`);
        }
        return `
          <div class="record-entry ${actorCls}">
            <div>${entry.summary}</div>
            <div class="record-entry-meta">${tags.map((t) => `<span>• ${t}</span>`).join(' ')}</div>
          </div>
        `;
      })
      .join('');
    this.recordListEl.scrollTop = this.recordListEl.scrollHeight;
  }
}
