// Modals & Screens for Pranbhoomi: Echoes of the Black Monsoon
// Includes: Title Screen, 3-Starter Sur-Bandhon Showcase, 6-Slot Pranjib Party & Sanctuary Box,
// Thole / Bag Modal (Overworld & Battle), Meghbhoomi World Map Board, and IndexedDB Save / JSON Backup Modal.

import {
  ELEMENT_TYPES,
  GAME_SPEC,
  ITEMS_DATA,
  MOVES_DATA,
  SPECIES_DATA,
  STARTER_SPECIES_IDS,
  STORY_DATA,
  ZONES_DATA,
  computeCaptureProbability,
  formatStatusName,
  isBossCaptureAllowed,
  type BattleState,
  type CreatureInstance,
  type GameState,
  type ItemId,
  type StarterSpeciesId,
} from '../sim';
import { soundEngine } from '../audio/soundEngine';
import { assetLoader } from '../render/assetLoader';

export interface TitleScreenCallbacks {
  onContinue: () => void;
  onNewGame: () => void;
  onImportJson: (jsonText: string) => void;
}

export class TitleScreen {
  private el: HTMLElement;
  private continueBtn: HTMLButtonElement;
  private saveSummaryEl: HTMLElement;

  constructor(parent: HTMLElement, callbacks: TitleScreenCallbacks) {
    this.el = document.createElement('div');
    this.el.className = 'title-screen';
    this.el.setAttribute('data-testid', 'title-screen');
    this.el.style.backgroundImage = `url('./assets/world/ow_taltoli_ghat.png')`;

    const t = STORY_DATA.title;
    this.el.innerHTML = `
      <div class="title-hero-card alpona-panel">
        <div class="title-bengali">${t.bengaliTitle}</div>
        <h1 class="title-main serif-title">${t.gameTitle}</h1>
        <span class="title-version">${t.version}</span>
        <p class="title-tagline">${t.tagline}</p>
        <div class="title-save-note" style="margin-top: 8px; font-size: 12px; color: var(--brass-bright);"></div>
      </div>

      <div class="title-actions-dock alpona-panel">
        <button type="button" class="pran-btn gold title-cta-btn hidden" data-testid="btn-continue-game">
          ▶ Continue Journey
        </button>
        <button type="button" class="pran-btn title-cta-btn" data-testid="btn-new-game">
          ✦ Begin New Journey
        </button>
        <label class="pran-btn slate" style="cursor: pointer;" data-testid="btn-title-import">
          📂 Import Save JSON
          <input type="file" accept="application/json,.json" style="display: none;" data-role="import-input" />
        </label>
      </div>
    `;

    parent.appendChild(this.el);

    this.continueBtn = this.el.querySelector('[data-testid="btn-continue-game"]')!;
    this.saveSummaryEl = this.el.querySelector('.title-save-note')!;

    this.continueBtn.addEventListener('click', () => {
      soundEngine.unlock();
      soundEngine.playUiSelect();
      callbacks.onContinue();
    });

    this.el.querySelector('[data-testid="btn-new-game"]')!.addEventListener('click', () => {
      soundEngine.unlock();
      soundEngine.playUiSelect();
      callbacks.onNewGame();
    });

    const fileInput = this.el.querySelector('[data-role="import-input"]') as HTMLInputElement;
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          callbacks.onImportJson(reader.result);
        }
        fileInput.value = '';
      };
      reader.readAsText(file);
    });
  }

  public setVisible(visible: boolean): void {
    this.el.classList.toggle('hidden', !visible);
  }

  public configureSaveState(existingSave: GameState | null): void {
    if (existingSave) {
      const zone = ZONES_DATA[existingSave.player.zoneId];
      const lead = existingSave.party[0];
      const leadLabel = lead
        ? `${SPECIES_DATA[lead.speciesId].name} Lv.${lead.level} • Party ${existingSave.party.length}/6`
        : 'At Taltoli Ghat (Unbonded)';
      this.continueBtn.classList.remove('hidden');
      this.saveSummaryEl.textContent = `Saved Chronicle found in IndexedDB: ${zone.name} (${leadLabel})`;
    } else {
      this.continueBtn.classList.add('hidden');
      this.saveSummaryEl.textContent = 'IndexedDB Ready • 60 fps Grounded 2.5D Bengali Monster-Taming Vertical Slice';
    }
  }
}

export interface ModalCallbacks {
  onPickStarter: (starterId: StarterSpeciesId) => void;
  onSwapPartyInOverworld: (idxA: number, idxB: number) => void;
  onSwitchPartyInBattle: (partyIdx: number) => void;
  onUseItemInOverworld: (itemId: ItemId, partyIdx: number) => void;
  onUseItemInBattle: (itemId: ItemId, partyIdx?: number) => void;
  onSaveNow: () => Promise<void>;
  onExportJson: () => string;
  onImportJson: (jsonText: string) => void;
  onResetSave: () => Promise<void>;
}

export type ActiveModalKind = 'none' | 'starter' | 'party' | 'bag' | 'map' | 'save';

export class ModalManager {
  private backdrop: HTMLElement;
  private titleEl: HTMLElement;
  private closeBtn: HTMLButtonElement;
  private bodyEl: HTMLElement;
  private callbacks: ModalCallbacks;

  private activeKind: ActiveModalKind = 'none';
  private inBattleContext = false;
  private selectedSwapIdx: number | null = null;
  private selectedItemForTarget: ItemId | null = null;

  constructor(parent: HTMLElement, callbacks: ModalCallbacks) {
    this.callbacks = callbacks;
    this.backdrop = document.createElement('div');
    this.backdrop.className = 'modal-backdrop hidden';
    this.backdrop.setAttribute('data-testid', 'modal-backdrop');

    this.backdrop.innerHTML = `
      <div class="modal-window alpona-panel" data-testid="modal-window">
        <div class="modal-header">
          <h2 class="modal-title serif-title"></h2>
          <button type="button" class="pran-btn slate" data-testid="modal-close-btn">Close ✕</button>
        </div>
        <div class="modal-body"></div>
      </div>
    `;

    parent.appendChild(this.backdrop);

    this.titleEl = this.backdrop.querySelector('.modal-title')!;
    this.closeBtn = this.backdrop.querySelector('[data-testid="modal-close-btn"]')!;
    this.bodyEl = this.backdrop.querySelector('.modal-body')!;

    this.closeBtn.addEventListener('click', () => {
      if (this.activeKind === 'starter') return;
      soundEngine.playUiSelect();
      this.close();
    });

    this.backdrop.addEventListener('click', (ev) => {
      if (ev.target === this.backdrop && this.activeKind !== 'starter') {
        soundEngine.playUiSelect();
        this.close();
      }
    });
  }

  public isOpen(): boolean {
    return this.activeKind !== 'none';
  }

  public getActiveKind(): ActiveModalKind {
    return this.activeKind;
  }

  public close(): void {
    this.activeKind = 'none';
    this.selectedSwapIdx = null;
    this.selectedItemForTarget = null;
    this.backdrop.classList.add('hidden');
    this.bodyEl.innerHTML = '';
  }

  // 1. 3-Starter Sur-Bandhon Bonding Showcase
  public openStarterSelection(): void {
    this.activeKind = 'starter';
    this.titleEl.textContent = '✦ Form Your First Sur-Bandhon at Taltoli Ghat';
    this.closeBtn.classList.add('hidden');
    this.backdrop.classList.remove('hidden');

    const cardsHtml = STARTER_SPECIES_IDS.map((id) => {
      const sp = SPECIES_DATA[id];
      const portrait = assetLoader.getPortraitUrl(sp.sprites.idle);
      const typeBadges = sp.types
        .map((t) => {
          const td = ELEMENT_TYPES[t];
          return `<span class="type-pill" style="background:${td.color};">${td.icon} ${td.name}</span>`;
        })
        .join(' ');
      const moveNames = sp.moves
        .slice(0, 3)
        .map((mId) => MOVES_DATA[mId]?.name ?? mId)
        .join(' • ');

      return `
        <div class="starter-card" data-testid="starter-card-${id}">
          <div>
            <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
              <div>
                <div class="serif-title" style="font-size:18px; font-weight:800; color:#fff5e0;">${sp.name}</div>
                <div style="font-size:12px; color:var(--brass-bright);">${sp.bengaliName} • ${sp.title}</div>
              </div>
              <div style="display:flex; gap:4px; flex-wrap:wrap; justify-content:flex-end;">${typeBadges}</div>
            </div>
            <div class="starter-portrait-wrap">
              <img class="starter-portrait" src="${portrait}" alt="${sp.name}" />
            </div>
            <div class="starter-stats-grid">
              <div><strong style="color:var(--hp-high);">HP</strong><br/>${sp.baseStats.hp}</div>
              <div><strong style="color:#ff9e7d;">ATK</strong><br/>${sp.baseStats.atk}</div>
              <div><strong style="color:#85d7ff;">DEF</strong><br/>${sp.baseStats.def}</div>
              <div><strong style="color:#ffe27a;">SPD</strong><br/>${sp.baseStats.spd}</div>
            </div>
            <p style="font-size:12px; line-height:1.4; color:var(--text-muted); margin:6px 0;">
              ${sp.lore}
            </p>
            <div style="font-size:11px; color:var(--brass-bright); margin-bottom:10px;">
              <strong>Moves:</strong> ${moveNames}
            </div>
          </div>
          <button type="button" class="pran-btn gold" style="width:100%; padding:10px;" data-testid="pick-starter-${id}">
            ✦ Bond with ${sp.name}
          </button>
        </div>
      `;
    }).join('');

    this.bodyEl.innerHTML = `
      <p style="margin:0 0 12px; font-size:13.5px; color:var(--alpona-cream);">
        Choose one companion Pranjib left beside Acharya Rudra's brass lantern to begin your watch over Meghbhoomi:
      </p>
      <div class="starter-grid">${cardsHtml}</div>
    `;

    for (const id of STARTER_SPECIES_IDS) {
      this.bodyEl.querySelector(`[data-testid="pick-starter-${id}"]`)!.addEventListener('click', () => {
        soundEngine.playHealChime();
        this.closeBtn.classList.remove('hidden');
        this.close();
        this.callbacks.onPickStarter(id);
      });
    }
  }

  // 2. 6-Slot Party Switcher & Sanctuary Box Modal
  public openPartyModal(state: GameState, battle: BattleState | null): void {
    this.activeKind = 'party';
    this.inBattleContext = battle !== null;
    this.selectedSwapIdx = null;
    this.closeBtn.classList.remove('hidden');
    this.titleEl.textContent = battle
      ? '🪷 Switch Active Pranjib'
      : `🪷 Pranjib Party (${state.party.length}/6) & Sanctuary Box`;
    this.backdrop.classList.remove('hidden');
    this.renderPartyContent(state, battle);
  }

  private renderPartyContent(state: GameState, battle: BattleState | null): void {
    const party = battle ? battle.playerParty : state.party;
    if (party.length === 0) {
      this.bodyEl.innerHTML = `<p style="color:var(--text-muted);">You have not formed a Sur-Bandhon with any Pranjib yet. Inspect Acharya Rudra's lantern at Taltoli Ghat!</p>`;
      return;
    }

    const renderSlot = (c: CreatureInstance, idx: number): string => {
      const sp = SPECIES_DATA[c.speciesId];
      const portrait = assetLoader.getPortraitUrl(sp.sprites.idle);
      const isActiveInBattle = battle ? idx === battle.activePlayerIndex : idx === 0;
      const isSelectedForSwap = !battle && this.selectedSwapIdx === idx;
      const statusHtml = c.status
        ? `<span class="status-badge status-${c.status.type}">${formatStatusName(c.status.type)}</span>`
        : '';
      const typesHtml = sp.types
        .map((t) => `<span class="type-pill" style="background:${ELEMENT_TYPES[t].color};">${ELEMENT_TYPES[t].name}</span>`)
        .join(' ');
      const movesSummary = c.moves
        .map((m) => `${MOVES_DATA[m.moveId]?.name ?? m.moveId} (${m.currentPp}/${m.maxPp})`)
        .join(' • ');

      let actionBtnHtml = '';
      if (battle) {
        const disabled = isActiveInBattle || c.currentHp <= 0;
        const label = isActiveInBattle ? 'In Combat' : c.currentHp <= 0 ? 'Fainted' : 'Send Out';
        actionBtnHtml = `<button type="button" class="pran-btn ${disabled ? 'slate' : 'gold'}" data-testid="switch-party-${idx}" ${disabled ? 'disabled' : ''}>${label}</button>`;
      } else if (party.length > 1) {
        const label =
          this.selectedSwapIdx === null
            ? idx === 0
              ? 'Lead • Swap'
              : 'Swap Order'
            : isSelectedForSwap
              ? 'Cancel'
              : 'Swap Here';
        actionBtnHtml = `<button type="button" class="pran-btn ${isSelectedForSwap ? 'gold' : 'slate'}" data-testid="swap-party-${idx}">${label}</button>`;
      }

      return `
        <div class="party-slot-card" style="${isSelectedForSwap || isActiveInBattle ? 'border-color: var(--brass-bright);' : ''}" data-testid="party-slot-${idx}">
          <img class="party-slot-portrait" src="${portrait}" alt="${sp.name}" />
          <div style="flex:1; min-width:0;">
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
              <span class="lv-diamond">Lv.${c.level}</span>
              <strong class="serif-title" style="font-size:15px;">${c.nickname ?? sp.name}</strong>
              ${typesHtml}
              ${statusHtml}
            </div>
            <div style="margin-top:5px; font-size:12px; font-weight:700; color:var(--alpona-cream);">
              HP ${c.currentHp} / ${c.maxHp} • ATK ${c.stats.atk} • DEF ${c.stats.def} • SPD ${c.stats.spd}
            </div>
            <div style="margin-top:3px; font-size:10.5px; color:var(--text-muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
              ${movesSummary}
            </div>
          </div>
          <div>${actionBtnHtml}</div>
        </div>
      `;
    };

    const sanctuaryHtml =
      !battle && state.sanctuaryBox.length > 0
        ? `
          <div style="margin-top:16px; padding-top:12px; border-top:1px solid rgba(222,176,87,0.3);">
            <h3 class="serif-title" style="margin:0 0 8px; font-size:15px; color:var(--brass-bright);">
              🏞️ Sanctuary Reserve (${state.sanctuaryBox.length})
            </h3>
            <div class="party-grid">
              ${state.sanctuaryBox
                .map((c) => {
                  const sp = SPECIES_DATA[c.speciesId];
                  return `
                    <div class="party-slot-card">
                      <img class="party-slot-portrait" src="${assetLoader.getPortraitUrl(sp.sprites.idle)}" alt="${sp.name}" />
                      <div>
                        <strong class="serif-title">${sp.name}</strong> <span class="lv-diamond">Lv.${c.level}</span>
                        <div style="font-size:11.5px; color:var(--text-muted); margin-top:4px;">Resting at Ghat Sanctuary (${c.maxHp} HP)</div>
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>
          </div>
        `
        : '';

    this.bodyEl.innerHTML = `
      <div style="margin-bottom:10px; font-size:12.5px; color:var(--text-muted);">
        ${
          battle
            ? 'Select a healthy companion Pranjib to take the field:'
            : 'Discovered Species: ' +
              state.seenSpecies.length +
              '/7 • Bonded Species: ' +
              state.caughtSpecies.length +
              '/7. Click Swap Order to change your lead Pranjib.'
        }
      </div>
      <div class="party-grid">${party.map((c, idx) => renderSlot(c, idx)).join('')}</div>
      ${sanctuaryHtml}
    `;

    if (battle) {
      party.forEach((_, idx) => {
        const btn = this.bodyEl.querySelector(`[data-testid="switch-party-${idx}"]`);
        btn?.addEventListener('click', () => {
          soundEngine.playUiSelect();
          this.close();
          this.callbacks.onSwitchPartyInBattle(idx);
        });
      });
    } else if (party.length > 1) {
      party.forEach((_, idx) => {
        const btn = this.bodyEl.querySelector(`[data-testid="swap-party-${idx}"]`);
        btn?.addEventListener('click', () => {
          soundEngine.playUiSelect();
          if (this.selectedSwapIdx === null) {
            this.selectedSwapIdx = idx;
            this.renderPartyContent(state, null);
          } else if (this.selectedSwapIdx === idx) {
            this.selectedSwapIdx = null;
            this.renderPartyContent(state, null);
          } else {
            const first = this.selectedSwapIdx;
            this.selectedSwapIdx = null;
            this.callbacks.onSwapPartyInOverworld(first, idx);
          }
        });
      });
    }
  }

  // 3. Thole / Bag Modal (Herbs & Pran-Kosh Resonance Vessel)
  public openBagModal(state: GameState, battle: BattleState | null): void {
    this.activeKind = 'bag';
    this.inBattleContext = battle !== null;
    this.selectedItemForTarget = null;
    this.closeBtn.classList.remove('hidden');
    this.titleEl.textContent = '🏺 Warden’s Thole (Satchel & Pran-Kosh)';
    this.backdrop.classList.remove('hidden');
    this.renderBagContent(state, battle);
  }

  public refreshIfOpen(state: GameState, battle: BattleState | null): void {
    if (this.activeKind === 'party') {
      this.renderPartyContent(state, battle);
    } else if (this.activeKind === 'bag') {
      this.renderBagContent(state, battle);
    }
  }

  private renderBagContent(state: GameState, battle: BattleState | null): void {
    const party = battle ? battle.playerParty : state.party;

    // Step B: Choosing a party member recipient for Tulsi Balm or Nirmal Leaf
    if (this.selectedItemForTarget) {
      const itemDef = ITEMS_DATA[this.selectedItemForTarget];
      this.bodyEl.innerHTML = `
        <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:10px;">
          <span style="font-size:13.5px; color:var(--brass-bright);">
            Select a Pranjib to receive <strong>${itemDef.name}</strong>:
          </span>
          <button type="button" class="pran-btn slate" data-testid="bag-back-btn">← Back to Items</button>
        </div>
        <div class="party-grid">
          ${party
            .map((c, idx) => {
              const sp = SPECIES_DATA[c.speciesId];
              const canHeal = itemDef.healAmount > 0 && c.currentHp > 0 && c.currentHp < c.maxHp;
              const canCure = itemDef.curesStatus && c.currentHp > 0 && c.status !== null;
              // Allow healing fainted out-of-battle only if currentHp > 0 or fullHP check
              const eligible = battle
                ? canHeal || canCure
                : (itemDef.healAmount > 0 && c.currentHp < c.maxHp) ||
                  (itemDef.curesStatus && c.status !== null);
              return `
                <div class="party-slot-card">
                  <img class="party-slot-portrait" src="${assetLoader.getPortraitUrl(sp.sprites.idle)}" alt="${sp.name}" />
                  <div style="flex:1;">
                    <strong class="serif-title">${sp.name}</strong> <span class="lv-diamond">Lv.${c.level}</span>
                    <div style="font-size:12px; margin-top:4px;">
                      HP ${c.currentHp}/${c.maxHp} ${c.status ? '• ' + formatStatusName(c.status.type) : ''}
                    </div>
                  </div>
                  <button type="button" class="pran-btn ${eligible ? 'gold' : 'slate'}" data-testid="apply-item-target-${idx}" ${eligible ? '' : 'disabled'}>
                    Apply
                  </button>
                </div>
              `;
            })
            .join('')}
        </div>
      `;

      this.bodyEl.querySelector('[data-testid="bag-back-btn"]')!.addEventListener('click', () => {
        soundEngine.playUiSelect();
        this.selectedItemForTarget = null;
        this.renderBagContent(state, battle);
      });

      const chosenItem = this.selectedItemForTarget;
      party.forEach((_, idx) => {
        this.bodyEl
          .querySelector(`[data-testid="apply-item-target-${idx}"]`)
          ?.addEventListener('click', () => {
            soundEngine.playUiSelect();
            if (battle) {
              this.close();
              this.callbacks.onUseItemInBattle(chosenItem, idx);
            } else {
              this.selectedItemForTarget = null;
              this.callbacks.onUseItemInOverworld(chosenItem, idx);
            }
          });
      });
      return;
    }

    // Step A: List all 3 Bengali satchel items
    const itemIds: ItemId[] = ['pran_kosh', 'tulsi_balm', 'nirmal_leaf'];
    const icons: Record<ItemId, string> = {
      pran_kosh: '🪔',
      tulsi_balm: '🌿',
      nirmal_leaf: '🍃',
    };

    const rowsHtml = itemIds
      .map((id) => {
        const def = ITEMS_DATA[id];
        const qty = state.bag[id] ?? 0;
        let extraHint = '';
        let usable = qty > 0 && party.length > 0;

        if (def.isCaptureVessel) {
          if (!battle) {
            usable = false;
            extraHint = 'Use during wild Pranjib or weakened Shrine Guardian battles.';
          } else if (battle.isBoss && !isBossCaptureAllowed(battle.enemy, battle.isBoss)) {
            const pct = Math.round((battle.enemy.currentHp / Math.max(1, battle.enemy.maxHp)) * 100);
            usable = qty > 0; // Can throw to see Ward barrier feedback or wait till <20%
            extraHint = `Corrupted Boss at ${pct}% HP — weaken below ${Math.round(
              GAME_SPEC.battle.bossCaptureHpThreshold * 100
            )}% HP to purify!`;
          } else {
            const prob = Math.round(computeCaptureProbability(battle.enemy, battle.isBoss) * 100);
            extraHint = `Estimated Sur-Bandhon Resonance Chance: ~${prob}%`;
          }
        } else if (!battle && !def.usableInOverworld) {
          usable = false;
        }

        const btnText = def.isCaptureVessel ? 'Throw Pran-Kosh' : 'Use Item';

        return `
          <div class="bag-item-card" data-testid="bag-row-${id}">
            <div style="display:flex; align-items:center; gap:14px;">
              <span style="font-size:28px;">${icons[id]}</span>
              <div>
                <div style="display:flex; align-items:center; gap:8px;">
                  <strong class="serif-title" style="font-size:16px; color:#fff5e0;">${def.name}</strong>
                  <span style="font-size:12px; color:var(--brass-bright);">${def.bengaliName}</span>
                  <span class="lv-diamond">×${qty}</span>
                </div>
                <div style="font-size:12.5px; color:var(--text-muted); margin-top:3px;">${def.description}</div>
                ${extraHint ? `<div style="font-size:11.5px; color:#7de8ff; margin-top:3px;">${extraHint}</div>` : ''}
              </div>
            </div>
            <button type="button" class="pran-btn ${usable ? 'gold' : 'slate'}" data-testid="use-item-${id}" ${usable ? '' : 'disabled'}>
              ${btnText}
            </button>
          </div>
        `;
      })
      .join('');

    this.bodyEl.innerHTML = `<div class="bag-list">${rowsHtml}</div>`;

    for (const id of itemIds) {
      this.bodyEl.querySelector(`[data-testid="use-item-${id}"]`)?.addEventListener('click', () => {
        soundEngine.playUiSelect();
        const def = ITEMS_DATA[id];
        if (def.isCaptureVessel && battle) {
          this.close();
          this.callbacks.onUseItemInBattle(id);
        } else {
          this.selectedItemForTarget = id;
          this.renderBagContent(state, battle);
        }
      });
    }
  }

  // 4. Meghbhoomi 16:9 World Map Board Modal
  public openWorldMapModal(state: GameState): void {
    this.activeKind = 'map';
    this.closeBtn.classList.remove('hidden');
    const curZone = ZONES_DATA[state.player.zoneId];
    this.titleEl.textContent = `🗺️ Meghbhoomi Region — Current Zone: ${curZone.name}`;
    this.backdrop.classList.remove('hidden');

    this.bodyEl.innerHTML = `
      <div style="text-align:center;">
        <img
          src="./assets/world/world_map_board.jpg"
          alt="Meghbhoomi Test Region Map"
          style="max-width:100%; max-height:520px; border-radius:10px; border:2px solid var(--brass-gold); box-shadow:0 10px 28px rgba(0,0,0,0.65);"
        />
        <div style="margin-top:8px; font-size:12.5px; color:var(--alpona-cream);">
          <strong>1. Taltoli Ghat</strong> (Starter Shrine & Heal) ➔
          <strong>2. Banshbon Mist Trail</strong> (Wild Pranjib & Herb Pots) ➔
          <strong>3. Lal-Mati Terracotta Shrine</strong> (Guardian Kal-Kumbhir)
        </div>
      </div>
    `;
  }

  // 5. IndexedDB Save & JSON Export/Import Modal
  public openSaveModal(state: GameState): void {
    this.activeKind = 'save';
    this.closeBtn.classList.remove('hidden');
    this.titleEl.textContent = '📜 Chronicle Save & JSON Backup (IndexedDB v1)';
    this.backdrop.classList.remove('hidden');

    const jsonText = this.callbacks.onExportJson();
    const zone = ZONES_DATA[state.player.zoneId];

    this.bodyEl.innerHTML = `
      <div style="display:flex; flex-direction:column; gap:12px;">
        <div style="padding:10px 14px; border-radius:8px; background:rgba(15,18,28,0.85); border:1px solid rgba(222,176,87,0.4); font-size:13px;">
          <strong>Primary Storage:</strong> IndexedDB (<code>pranbhoomi_db</code> • <code>saveVersion: 1</code>)<br/>
          <strong>Location:</strong> ${zone.name} • <strong>Party:</strong> ${state.party.length}/6 •
          <strong>Seen Dex:</strong> ${state.seenSpecies.length}/7 •
          <strong>Lal-Mati Seal:</strong> ${state.storyFlags.lalMatiSealRestored ? 'Restored ✦' : 'Fractured'}
        </div>

        <div style="display:flex; gap:10px; flex-wrap:wrap;">
          <button type="button" class="pran-btn gold" data-testid="btn-save-idb">
            💾 Save to IndexedDB Now
          </button>
          <button type="button" class="pran-btn" data-testid="btn-download-json">
            ⬇ Download Backup JSON
          </button>
          <button type="button" class="pran-btn slate" data-testid="btn-apply-import">
            📂 Load Pasted JSON Below
          </button>
          <button type="button" class="pran-btn slate" style="margin-left:auto; border-color:#e06c60;" data-testid="btn-reset-save">
            🗑 Clear Save & Restart
          </button>
        </div>

        <textarea
          data-testid="save-json-textarea"
          spellcheck="false"
          style="width:100%; height:260px; border-radius:8px; padding:10px; background:#0b0e16; color:#e6decb; border:1px solid rgba(222,176,87,0.45); font-family:monospace; font-size:11.5px; resize:none;"
        >${jsonText}</textarea>
      </div>
    `;

    const textarea = this.bodyEl.querySelector('[data-testid="save-json-textarea"]') as HTMLTextAreaElement;

    this.bodyEl.querySelector('[data-testid="btn-save-idb"]')!.addEventListener('click', async () => {
      soundEngine.playHealChime();
      await this.callbacks.onSaveNow();
    });

    this.bodyEl.querySelector('[data-testid="btn-download-json"]')!.addEventListener('click', () => {
      soundEngine.playUiSelect();
      const blob = new Blob([textarea.value], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `pranbhoomi_save_v1_${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });

    this.bodyEl.querySelector('[data-testid="btn-apply-import"]')!.addEventListener('click', () => {
      soundEngine.playUiSelect();
      this.callbacks.onImportJson(textarea.value);
      this.close();
    });

    this.bodyEl.querySelector('[data-testid="btn-reset-save"]')!.addEventListener('click', async () => {
      soundEngine.playUiSelect();
      this.close();
      await this.callbacks.onResetSave();
    });
  }
}
