// Main Application Entry & Zero-Allocation 60 fps Loop for Pranbhoomi: Echoes of the Black Monsoon (v0.1)

import './styles/main.css';

import {
  GAME_SPEC,
  ITEMS_DATA,
  SPECIES_DATA,
  ZONES_DATA,
  chooseStarter,
  createBattleState,
  createFreshGameState,
  executeBattleTurn,
  findNearbyInteractable,
  getActiveZoneProps,
  interactInOverworld,
  stepOverworld,
  swapPartyOrder,
  useBagItemOutOfBattle,
  type BattlePlayerAction,
  type BattleState,
  type GameState,
  type NearbyInteractable,
  type SpeciesId,
  type StarterSpeciesId,
} from './sim';
import {
  clearSave,
  exportSaveJson,
  importSaveJson,
  loadGame,
  saveGame,
} from './storage/saveStore';
import { soundEngine } from './audio/soundEngine';
import { assetLoader } from './render/assetLoader';
import { BattleRenderer } from './render/battleRenderer';
import { OverworldRenderer } from './render/overworldRenderer';
import { BattleHud } from './ui/battleHud';
import { DialogueBox } from './ui/dialogueBox';
import { ModalManager, TitleScreen } from './ui/modals';
import { OverworldHud } from './ui/overworldHud';

export type AppMode = 'title' | 'overworld' | 'battle';

declare global {
  interface Window {
    __PRANBHOOMI__?: {
      getState: () => GameState;
      getMode: () => AppMode;
      getBattle: () => BattleState | null;
      getFps: () => number;
      getFrameTimeMs: () => number;
      getRenderDpr: () => number;
      togglePerfOverlay: (force?: boolean) => boolean;
      getActiveVfx: () => string | null;
      forceSave: () => Promise<void>;
      triggerWildBattle: (speciesId?: SpeciesId, level?: number) => void;
    };
  }
}

const ZERO_AXES = { dx: 0, dz: 0 } as const;
const MAX_MOBILE_DPR = 1.5;

class PranbhoomiApp {
  private mountEl: HTMLElement;
  private shellEl: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private uiLayer: HTMLElement;
  private toastEl: HTMLElement;
  private perfPillEl: HTMLElement;
  private toastTimer: number | null = null;

  private overworldRenderer = new OverworldRenderer();
  private battleRenderer = new BattleRenderer();

  private titleScreen: TitleScreen;
  private overworldHud: OverworldHud;
  private battleHud: BattleHud;
  private dialogueBox: DialogueBox;
  private modals: ModalManager;

  private mode: AppMode = 'title';
  private state: GameState = createFreshGameState();
  private existingSave: GameState | null = null;
  private battle: BattleState | null = null;
  private nearbyInteractable: NearbyInteractable | null = null;

  private heldKeys = new Set<string>();
  private touchAxes: { dx: number; dz: number } = { dx: 0, dz: 0 };
  private readonly moveAxesOut: { dx: number; dz: number } = { dx: 0, dz: 0 };
  private clickWalkTarget: { x: number; z: number; autoInteractPropId?: string } | null = null;
  private blockedExitCooldown = 0;

  // Frame timing & toggleable perf counter state (zero-allocation)
  private readonly boundFrameLoop = (ts: number): void => this.frameLoop(ts);
  private currentDpr = 1;
  private lastFrameMs = 0;
  private fps = 60;
  private frameIntervalMs = 16.7;
  private cpuWorkMs = 0.8;
  private fpsFrames = 0;
  private fpsAccumSec = 0;
  private cpuAccumMs = 0;
  private perfVisible = false;
  private lastPerfText = '';
  private lastPerfWarn: boolean | null = null;

  // Debounced / checkpointed IndexedDB save queue (never mid-walk or mid-animation)
  private saveDebounceTimer: number | null = null;
  private saveDirty = false;
  private saveInFlight = false;

  constructor(mountEl: HTMLElement) {
    this.mountEl = mountEl;
    mountEl.innerHTML = '';

    this.shellEl = document.createElement('div');
    this.shellEl.className = 'pran-stage-shell';
    this.shellEl.setAttribute('data-testid', 'stage-shell');

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'pran-canvas';
    this.canvas.tabIndex = 0;
    this.canvas.style.outline = 'none';
    this.canvas.setAttribute('data-testid', 'game-canvas');

    this.uiLayer = document.createElement('div');
    this.uiLayer.className = 'ui-layer';

    this.toastEl = document.createElement('div');
    this.toastEl.className = 'pran-toast hidden';
    this.toastEl.setAttribute('data-testid', 'toast-banner');

    this.perfPillEl = document.createElement('div');
    this.perfPillEl.className = 'perf-debug-pill hidden';
    this.perfPillEl.setAttribute('data-testid', 'perf-pill');
    this.perfPillEl.title = 'Tap or press [F] to hide Perf Counter';
    this.perfPillEl.addEventListener('click', () => {
      soundEngine.playUiSelect();
      this.togglePerfOverlay(false);
    });

    this.shellEl.appendChild(this.canvas);
    this.shellEl.appendChild(this.uiLayer);
    this.shellEl.appendChild(this.toastEl);
    this.shellEl.appendChild(this.perfPillEl);
    mountEl.appendChild(this.shellEl);

    // Opaque low-latency 2D context where the canvas fills 100% of the stage viewport
    const context =
      this.canvas.getContext('2d', { alpha: false, desynchronized: true }) ||
      this.canvas.getContext('2d');
    if (!context) {
      throw new Error('HTML5 2D Canvas is required to run Pranbhoomi.');
    }
    this.ctx = context;
    this.configureCanvasDpr();
    this.fitStageToViewport();

    // Initialize UI Layers
    this.titleScreen = new TitleScreen(this.uiLayer, {
      onContinue: () => this.handleContinueJourney(),
      onNewGame: () => void this.handleStartNewJourney(),
      onImportJson: (txt) => this.handleImportSaveJson(txt, true),
    });

    this.overworldHud = new OverworldHud(this.uiLayer, {
      onOpenParty: () => this.modals.openPartyModal(this.state, null),
      onOpenBag: () => this.modals.openBagModal(this.state, null),
      onOpenWorldMap: () => this.modals.openWorldMapModal(this.state),
      onOpenSave: () => this.modals.openSaveModal(this.state),
      onToggleMute: () => this.handleToggleMute(),
      onTogglePerf: () => this.togglePerfOverlay(),
      onTouchMoveChange: (dx, dz) => {
        this.touchAxes.dx = dx;
        this.touchAxes.dz = dz;
        if (dx !== 0 || dz !== 0) {
          this.clickWalkTarget = null;
          this.overworldRenderer.clearClickTarget();
        }
      },
      onTouchInteract: () => {
        if (this.dialogueBox.isOpen()) {
          this.dialogueBox.advance();
        } else {
          this.handleOverworldInteract();
        }
      },
    });

    this.battleHud = new BattleHud(this.uiLayer, {
      onSelectMove: (idx) => this.dispatchBattleAction({ type: 'move', moveIndex: idx }),
      onToggleSurAwaken: () => this.dispatchBattleAction({ type: 'toggle_sur_awaken' }),
      onOpenParty: () => {
        if (this.battle) this.modals.openPartyModal(this.state, this.battle);
      },
      onOpenBag: () => {
        if (this.battle) this.modals.openBagModal(this.state, this.battle);
      },
      onEscape: () => this.dispatchBattleAction({ type: 'escape' }),
      onToggleSpeed: () => {
        const next = this.battleRenderer.getSpeed() === 1 ? 2 : 1;
        this.battleRenderer.setSpeed(next);
      },
      onTogglePause: () => {
        this.battleRenderer.setPaused(!this.battleRenderer.isPaused());
      },
      onTogglePerf: () => this.togglePerfOverlay(),
      onToggleMute: () => this.handleToggleMute(),
    });

    this.dialogueBox = new DialogueBox(this.uiLayer);

    this.modals = new ModalManager(this.uiLayer, {
      onPickStarter: (starterId) => this.handleStarterPicked(starterId),
      onSwapPartyInOverworld: (a, b) => {
        this.state = swapPartyOrder(this.state, a, b);
        this.modals.refreshIfOpen(this.state, null);
        this.showToast('Updated Pranjib party order.');
        this.scheduleCheckpointSave(false);
      },
      onSwitchPartyInBattle: (partyIdx) => {
        this.dispatchBattleAction({ type: 'switch', partyIndex: partyIdx });
      },
      onUseItemInOverworld: (itemId, partyIdx) => {
        const res = useBagItemOutOfBattle(this.state, itemId, partyIdx);
        this.state = res.state;
        if (res.used) soundEngine.playHealChime();
        this.showToast(res.message);
        this.modals.refreshIfOpen(this.state, null);
        this.scheduleCheckpointSave(false);
      },
      onUseItemInBattle: (itemId, partyIdx) => {
        this.dispatchBattleAction({
          type: 'item',
          itemId,
          targetPartyIndex: partyIdx,
        });
      },
      onSaveNow: async () => {
        await this.persistSaveImmediate();
        this.showToast('Chronicle saved to IndexedDB (pranbhoomi_db).');
      },
      onExportJson: () => exportSaveJson(this.state),
      onImportJson: (txt) => this.handleImportSaveJson(txt, false),
      onResetSave: async () => {
        if (this.saveDebounceTimer !== null) {
          window.clearTimeout(this.saveDebounceTimer);
          this.saveDebounceTimer = null;
        }
        this.saveDirty = false;
        await clearSave().catch(() => undefined);
        this.existingSave = null;
        this.battle = null;
        this.state = createFreshGameState();
        this.titleScreen.configureSaveState(null);
        this.setMode('title');
        this.showToast('Save cleared from IndexedDB.');
      },
    });

    this.bindInputListeners();
    this.exposeTestHook();
  }

  public async boot(): Promise<void> {
    await Promise.all([
      assetLoader.preloadAll(),
      loadGame()
        .then((saved) => {
          this.existingSave = saved;
        })
        .catch(() => {
          this.existingSave = null;
        }),
    ]);

    this.titleScreen.configureSaveState(this.existingSave);
    this.nearbyInteractable = findNearbyInteractable(this.state);
    this.setMode('title');

    this.lastFrameMs = performance.now();
    requestAnimationFrame(this.boundFrameLoop);
  }

  private configureCanvasDpr(): void {
    // Cap DPR strictly at 1.5x (never render at raw 2.75x–3.5x mobile DPR) and scale cleanly via CSS
    const dpr = Math.min(MAX_MOBILE_DPR, Math.max(1, window.devicePixelRatio || 1));
    this.currentDpr = dpr;
    assetLoader.setRenderDpr(dpr);

    const targetW = Math.round(GAME_SPEC.logicalWidth * dpr);
    const targetH = Math.round(GAME_SPEC.logicalHeight * dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  private fitStageToViewport(): void {
    const cs = window.getComputedStyle(this.mountEl);
    const padLeft = parseFloat(cs.paddingLeft) || 0;
    const padRight = parseFloat(cs.paddingRight) || 0;
    const padTop = parseFloat(cs.paddingTop) || 0;
    const padBottom = parseFloat(cs.paddingBottom) || 0;

    const availW = Math.max(240, window.innerWidth - padLeft - padRight);
    const availH = Math.max(160, window.innerHeight - padTop - padBottom);

    const scale = Math.min(
      availW / GAME_SPEC.logicalWidth,
      availH / GAME_SPEC.logicalHeight
    );
    this.shellEl.style.transform = `scale(${Math.max(0.2, Math.min(1.6, scale)).toFixed(4)})`;
  }

  public togglePerfOverlay(force?: boolean): boolean {
    this.perfVisible = force !== undefined ? force : !this.perfVisible;
    this.perfPillEl.classList.toggle('hidden', !this.perfVisible);
    this.overworldHud.setPerfActive(this.perfVisible);
    this.battleHud.setPerfActive(this.perfVisible);
    if (this.perfVisible) {
      this.renderPerfPill();
    }
    return this.perfVisible;
  }

  private renderPerfPill(): void {
    if (!this.perfVisible) return;
    const text = `${this.fps} FPS • ${this.frameIntervalMs.toFixed(1)} ms (CPU ${this.cpuWorkMs.toFixed(1)} ms) • ${this.currentDpr.toFixed(2)}x DPR`;
    if (text !== this.lastPerfText) {
      this.lastPerfText = text;
      this.perfPillEl.textContent = text;
    }
    const warn = this.fps < 50 || this.frameIntervalMs > 22;
    if (warn !== this.lastPerfWarn) {
      this.lastPerfWarn = warn;
      this.perfPillEl.classList.toggle('warn', warn);
    }
  }

  private setMode(nextMode: AppMode): void {
    this.mode = nextMode;
    this.heldKeys.clear();
    this.touchAxes.dx = 0;
    this.touchAxes.dz = 0;
    this.clickWalkTarget = null;
    this.overworldRenderer.clearClickTarget();

    this.titleScreen.setVisible(nextMode === 'title');
    this.overworldHud.setVisible(nextMode === 'overworld');
    this.battleHud.setVisible(nextMode === 'battle');

    if (nextMode === 'title') {
      soundEngine.setScene('title');
    } else if (nextMode === 'overworld') {
      soundEngine.setScene('overworld');
      this.nearbyInteractable = findNearbyInteractable(this.state);
      this.overworldHud.update(this.state, this.nearbyInteractable);
      this.canvas.focus();
    } else if (nextMode === 'battle') {
      soundEngine.setScene(this.battle?.isBoss ? 'boss' : 'battle');
    }
  }

  private handleContinueJourney(): void {
    if (!this.existingSave) return;
    this.state = this.existingSave;
    this.setMode('overworld');
    const zone = ZONES_DATA[this.state.player.zoneId];
    this.showToast(`Resumed watch at ${zone.name}`);
  }

  private async handleStartNewJourney(): Promise<void> {
    if (this.saveDebounceTimer !== null) {
      window.clearTimeout(this.saveDebounceTimer);
      this.saveDebounceTimer = null;
    }
    this.saveDirty = false;
    await clearSave().catch(() => undefined);
    this.existingSave = null;
    this.state = createFreshGameState();
    this.setMode('overworld');

    if (!this.state.storyFlags.introRead) {
      this.state = {
        ...this.state,
        storyFlags: {
          ...this.state.storyFlags,
          introRead: true,
        },
      };
      this.dialogueBox.openById('intro_arrival', () => {
        this.scheduleCheckpointSave(true);
      });
    }
  }

  private handleImportSaveJson(jsonText: string, fromTitle: boolean): void {
    try {
      const imported = importSaveJson(jsonText);
      this.state = imported;
      this.existingSave = imported;
      this.battle = null;
      this.scheduleCheckpointSave(true);
      if (fromTitle || this.mode === 'title') {
        this.setMode('overworld');
      }
      this.showToast('Save JSON imported and stored in IndexedDB!');
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : 'Invalid Save JSON');
    }
  }

  private handleStarterPicked(starterId: StarterSpeciesId): void {
    this.state = chooseStarter(this.state, starterId);
    this.nearbyInteractable = findNearbyInteractable(this.state);
    const sp = SPECIES_DATA[starterId];
    this.overworldRenderer.spawnLanternHealPulse(this.state.player.x, this.state.player.z);
    this.showToast(`Formed Sur-Bandhon with ${sp.name}!`);
    this.scheduleCheckpointSave(true);
    this.dialogueBox.openById('starter_bonded');
  }

  private handleToggleMute(): void {
    soundEngine.unlock();
    const muted = soundEngine.toggleMute();
    this.showToast(muted ? 'Audio Muted' : 'Bengali Folk Synth Audio Active');
  }

  private handleOverworldInteract(): void {
    if (this.mode !== 'overworld' || this.dialogueBox.isOpen() || this.modals.isOpen()) return;
    soundEngine.unlock();

    const result = interactInOverworld(this.state);
    this.state = result.state;
    this.nearbyInteractable = findNearbyInteractable(this.state);

    const act = result.action;
    if (act.type === 'none') return;

    if (act.type === 'open_starter_modal') {
      soundEngine.playUiSelect();
      this.dialogueBox.openById(act.dialogueId, () => {
        this.modals.openStarterSelection();
      });
    } else if (act.type === 'lantern_healed') {
      soundEngine.playHealChime();
      this.overworldRenderer.spawnLanternHealPulse(this.state.player.x, this.state.player.z);
      this.scheduleCheckpointSave(false);
      this.dialogueBox.openById(act.dialogueId);
    } else if (act.type === 'pot_broken') {
      soundEngine.playPotBreak();
      const zoneProps = ZONES_DATA[this.state.player.zoneId].props;
      const brokenProp = zoneProps.find((p) => p.id === act.propId);
      if (brokenProp) {
        this.overworldRenderer.spawnPotBreakBurst(brokenProp.x, brokenProp.z);
      }
      const itemName = ITEMS_DATA[act.itemId].name;
      this.showToast(`Shattered clay pot — Found ${act.quantity}× ${itemName}!`);
      this.scheduleCheckpointSave(false);
    } else if (act.type === 'start_boss_battle') {
      soundEngine.playUiSelect();
      this.dialogueBox.openById(act.dialogueId, () => {
        this.beginBattle({
          enemySpeciesId: act.speciesId,
          enemyLevel: act.level,
          isBoss: true,
          arenaBackdrop: act.arenaBackdrop,
        });
      });
    }
  }

  private beginBattle(opts: {
    enemySpeciesId: SpeciesId;
    enemyLevel: number;
    isBoss: boolean;
    arenaBackdrop?: string;
  }): void {
    const created = createBattleState(this.state, {
      enemySpeciesId: opts.enemySpeciesId,
      enemyLevel: opts.enemyLevel,
      isBoss: opts.isBoss,
      zoneId: this.state.player.zoneId,
      arenaBackdrop: opts.arenaBackdrop,
    });
    this.battle = created.battle;
    this.state = created.state;
    this.battleRenderer.setPaused(false);
    this.battleRenderer.syncBattle(this.battle);
    this.setMode('battle');
    soundEngine.playBattleStart(opts.isBoss);

    const enemyName = SPECIES_DATA[opts.enemySpeciesId].name;
    this.showToast(
      opts.isBoss
        ? `☠ Shrine Guardian ${enemyName} (Lv.${opts.enemyLevel}) blocks the Ward-Stone!`
        : `Wild ${enemyName} (Lv.${opts.enemyLevel}) emerged from the monsoon reeds!`
    );
  }

  private dispatchBattleAction(action: BattlePlayerAction): void {
    if (this.mode !== 'battle' || !this.battle) return;
    if (this.battleRenderer.isAnimating() || this.battleRenderer.isPaused()) return;
    if (this.battle.outcome !== 'ongoing') return;

    soundEngine.unlock();

    if (action.type === 'toggle_sur_awaken') {
      const res = executeBattleTurn(this.battle, this.state, action);
      this.battle = res.battle;
      this.state = res.state;
      if (this.battle.surAwakenArmed) {
        soundEngine.playSurAwaken();
        this.showToast('✦ Sur-Awaken Armed! Next move deals 1.35× Harmonic Damage.');
      }
      return;
    }

    const prevPlayer = this.battle.playerParty[this.battle.activePlayerIndex];
    const prevPlayerHp = prevPlayer ? prevPlayer.currentHp : 0;
    const prevEnemyHp = this.battle.enemy.currentHp;
    const wasBossBattle = this.battle.isBoss;

    const result = executeBattleTurn(this.battle, this.state, action);
    this.battle = result.battle;
    this.state = result.state;

    this.battleRenderer.enqueueTurnEvents(
      result.events,
      prevPlayerHp,
      prevEnemyHp,
      () => {
        if (!this.battle || this.battle.outcome === 'ongoing') return;
        this.resolveBattleConclusion(this.battle, wasBossBattle);
      }
    );
  }

  private resolveBattleConclusion(finishedBattle: BattleState, wasBossBattle: boolean): void {
    const outcome = finishedBattle.outcome;
    const enemyName = SPECIES_DATA[finishedBattle.enemy.speciesId].name;

    // Brief dramatic beat before transitioning back to overworld & saving post-combat
    window.setTimeout(() => {
      if (this.mode !== 'battle') return;
      this.battle = null;
      this.setMode('overworld');
      this.scheduleCheckpointSave(true);

      if (wasBossBattle && (outcome === 'victory' || outcome === 'captured')) {
        soundEngine.playHealChime();
        this.dialogueBox.openById('boss_purified_ending');
      } else if (outcome === 'captured') {
        this.showToast(`✦ Formed Sur-Bandhon with ${enemyName}!`);
      } else if (outcome === 'victory') {
        this.showToast(`Calmed frenzied ${enemyName} in battle!`);
      } else if (outcome === 'escaped') {
        this.showToast('Safely retreated along the river trail.');
      } else if (outcome === 'defeat') {
        this.showToast('Retreated to Acharya Rudra’s Lantern at Taltoli Ghat (Party Restored).');
      }
    }, 620);
  }

  /**
   * Batches/debounces IndexedDB writes so saves only fire on zone transitions, post-combat,
   * or explicit checkpoints—never mid-movement or mid-combat animation.
   */
  private scheduleCheckpointSave(immediate: boolean): void {
    this.saveDirty = true;
    if (this.saveDebounceTimer !== null) {
      window.clearTimeout(this.saveDebounceTimer);
      this.saveDebounceTimer = null;
    }

    if (immediate) {
      void this.flushScheduledSave(true);
      return;
    }

    this.saveDebounceTimer = window.setTimeout(() => {
      this.saveDebounceTimer = null;
      void this.flushScheduledSave(false);
    }, 450);
  }

  private async flushScheduledSave(forceEvenIfMoving: boolean): Promise<void> {
    if (!this.saveDirty) return;
    if (!forceEvenIfMoving) {
      const busyMoving = this.mode === 'overworld' && this.state.player.moving;
      const busyAnimating = this.mode === 'battle' && this.battleRenderer.isAnimating();
      if (busyMoving || busyAnimating || this.saveInFlight) {
        if (this.saveDebounceTimer === null) {
          this.saveDebounceTimer = window.setTimeout(() => {
            this.saveDebounceTimer = null;
            void this.flushScheduledSave(false);
          }, 400);
        }
        return;
      }
    }
    await this.persistSaveImmediate();
  }

  private async persistSaveImmediate(): Promise<void> {
    if (this.saveDebounceTimer !== null) {
      window.clearTimeout(this.saveDebounceTimer);
      this.saveDebounceTimer = null;
    }
    this.saveDirty = false;
    this.saveInFlight = true;
    try {
      await saveGame(this.state);
      this.existingSave = this.state;
      this.titleScreen.configureSaveState(this.state);
    } catch {
      // Ignore if private browsing blocks IDB
    } finally {
      this.saveInFlight = false;
    }
  }

  private showToast(message: string): void {
    if (this.toastEl.textContent !== message) {
      this.toastEl.textContent = message;
    }
    this.toastEl.classList.remove('hidden');
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
    }
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.add('hidden');
      this.toastTimer = null;
    }, 2800);
  }

  private bindInputListeners(): void {
    let resizeRaf = 0;
    const handleViewportChange = (): void => {
      if (resizeRaf !== 0) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        this.configureCanvasDpr();
        this.fitStageToViewport();
      });
    };

    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('orientationchange', handleViewportChange);
    window.addEventListener('pranbhoomi:safe-insets', handleViewportChange);
    window.visualViewport?.addEventListener('resize', handleViewportChange);

    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.saveDirty) {
        void this.persistSaveImmediate();
      }
    });

    window.addEventListener('keydown', (ev) => {
      // Allow typing inside Save JSON textarea without triggering hotkeys
      const tag = (ev.target as HTMLElement | null)?.tagName;
      if (tag === 'TEXTAREA' || tag === 'INPUT') return;

      const code = ev.code;
      soundEngine.unlock();

      if (code === 'KeyM') {
        ev.preventDefault();
        this.handleToggleMute();
        return;
      }

      if (code === 'KeyF') {
        ev.preventDefault();
        this.togglePerfOverlay();
        return;
      }

      if (code === 'Escape') {
        if (this.dialogueBox.isOpen()) {
          this.dialogueBox.advance();
          return;
        }
        if (this.modals.isOpen() && this.modals.getActiveKind() !== 'starter') {
          this.modals.close();
          return;
        }
        if (this.mode === 'battle' && this.battleHud.isRecordDrawerOpen()) {
          this.battleHud.setRecordDrawerOpen(false);
          return;
        }
      }

      if (this.dialogueBox.isOpen()) {
        if (code === 'KeyE' || code === 'Space' || code === 'Enter') {
          ev.preventDefault();
          this.dialogueBox.advance();
        }
        return;
      }

      if (this.modals.isOpen()) {
        if (code === 'KeyP' && this.modals.getActiveKind() === 'party') {
          ev.preventDefault();
          this.modals.close();
        } else if (code === 'KeyB' && this.modals.getActiveKind() === 'bag') {
          ev.preventDefault();
          this.modals.close();
        }
        return;
      }

      if (this.mode === 'overworld') {
        if (code === 'KeyE' || code === 'Space' || code === 'Enter') {
          ev.preventDefault();
          this.handleOverworldInteract();
          return;
        }
        if (code === 'KeyP') {
          ev.preventDefault();
          this.modals.openPartyModal(this.state, null);
          return;
        }
        if (code === 'KeyB') {
          ev.preventDefault();
          this.modals.openBagModal(this.state, null);
          return;
        }
        this.heldKeys.add(code);
        this.clickWalkTarget = null;
        this.overworldRenderer.clearClickTarget();
      } else if (this.mode === 'battle' && this.battle) {
        if (code === 'Digit1') this.dispatchBattleAction({ type: 'move', moveIndex: 0 });
        else if (code === 'Digit2') this.dispatchBattleAction({ type: 'move', moveIndex: 1 });
        else if (code === 'Digit3') this.dispatchBattleAction({ type: 'move', moveIndex: 2 });
        else if (code === 'Digit4') this.dispatchBattleAction({ type: 'move', moveIndex: 3 });
        else if (code === 'KeyQ') this.dispatchBattleAction({ type: 'toggle_sur_awaken' });
        else if (code === 'KeyP') this.modals.openPartyModal(this.state, this.battle);
        else if (code === 'KeyB') this.modals.openBagModal(this.state, this.battle);
      }
    });

    window.addEventListener('keyup', (ev) => {
      this.heldKeys.delete(ev.code);
    });

    window.addEventListener('blur', () => {
      this.heldKeys.clear();
      this.overworldHud.resetDpad();
    });

    // Click / Tap-to-Walk & Tap-to-Interact in 2.5D Overworld
    this.canvas.addEventListener('pointerdown', (ev) => {
      soundEngine.unlock();
      if (this.mode !== 'overworld') return;
      if (this.dialogueBox.isOpen() || this.modals.isOpen()) return;

      const rect = this.canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const logicalX = ((ev.clientX - rect.left) / rect.width) * GAME_SPEC.logicalWidth;
      const logicalY = ((ev.clientY - rect.top) / rect.height) * GAME_SPEC.logicalHeight;

      const zone = ZONES_DATA[this.state.player.zoneId];
      const worldX = Math.max(36, Math.min(zone.worldWidth - 36, logicalX + this.state.player.cameraX));
      const worldZ = Math.max(zone.zMin, Math.min(zone.zMax, logicalY));

      // Check if user tapped directly on an interactable prop
      const activeProps = getActiveZoneProps(this.state, zone.id);
      let tappedPropId: string | undefined;
      let targetX = worldX;
      let targetZ = worldZ;

      for (let i = 0; i < activeProps.length; i++) {
        const prop = activeProps[i];
        if (prop.interactRadius <= 0) continue;
        const dx = Math.abs(worldX - prop.x);
        const dyTop = prop.z - logicalY;
        if (dx <= 54 && dyTop >= -18 && dyTop <= 190) {
          tappedPropId = prop.id;
          const distNow = Math.hypot(this.state.player.x - prop.x, this.state.player.z - prop.z);
          if (distNow <= prop.interactRadius) {
            this.handleOverworldInteract();
            return;
          }
          const sideSign = this.state.player.x <= prop.x ? -1 : 1;
          targetX = prop.x + sideSign * Math.min(48, prop.interactRadius * 0.55);
          targetZ = Math.max(zone.zMin, Math.min(zone.zMax, prop.z + 10));
          break;
        }
      }

      this.clickWalkTarget = {
        x: targetX,
        z: targetZ,
        autoInteractPropId: tappedPropId,
      };
      this.overworldRenderer.setClickTarget(targetX, targetZ);
    });
  }

  private readMovementAxes(): { dx: number; dz: number } {
    let dx = 0;
    let dz = 0;
    if (this.heldKeys.has('KeyA') || this.heldKeys.has('ArrowLeft')) dx -= 1;
    if (this.heldKeys.has('KeyD') || this.heldKeys.has('ArrowRight')) dx += 1;
    if (this.heldKeys.has('KeyW') || this.heldKeys.has('ArrowUp')) dz -= 1;
    if (this.heldKeys.has('KeyS') || this.heldKeys.has('ArrowDown')) dz += 1;

    if (dx === 0 && dz === 0 && (this.touchAxes.dx !== 0 || this.touchAxes.dz !== 0)) {
      dx = this.touchAxes.dx;
      dz = this.touchAxes.dz;
    }

    if (dx === 0 && dz === 0 && this.clickWalkTarget) {
      const diffX = this.clickWalkTarget.x - this.state.player.x;
      const diffZ = this.clickWalkTarget.z - this.state.player.z;
      const dist = Math.hypot(diffX, diffZ);
      if (dist <= 14) {
        const autoProp = this.clickWalkTarget.autoInteractPropId;
        this.clickWalkTarget = null;
        this.overworldRenderer.clearClickTarget();
        if (autoProp) {
          this.nearbyInteractable = findNearbyInteractable(this.state);
          if (this.nearbyInteractable) {
            this.handleOverworldInteract();
          }
        }
      } else {
        dx = diffX / dist;
        dz = diffZ / dist;
      }
    }

    this.moveAxesOut.dx = dx;
    this.moveAxesOut.dz = dz;
    return this.moveAxesOut;
  }

  private frameLoop(nowMs: number): void {
    const frameStartMs = performance.now();
    const rawDt = Math.max(0, (nowMs - this.lastFrameMs) / 1000);
    this.lastFrameMs = nowMs;
    // Clamp deltaTime strictly to maxDt (0.05s) to prevent spiral-of-death physics/particle spikes
    const dt = Math.min(GAME_SPEC.maxDt, rawDt);

    if (this.blockedExitCooldown > 0) {
      this.blockedExitCooldown = Math.max(0, this.blockedExitCooldown - dt);
    }

    if (this.mode === 'title') {
      this.overworldRenderer.update(dt, this.state);
      this.overworldRenderer.render(this.ctx, this.state, null);
    } else if (this.mode === 'overworld') {
      const uiBlocking = this.dialogueBox.isOpen() || this.modals.isOpen();
      const moveAxes = uiBlocking ? ZERO_AXES : this.readMovementAxes();

      const stepRes = stepOverworld(this.state, moveAxes, dt);
      this.state = stepRes.state;
      this.nearbyInteractable = stepRes.nearbyInteractable;

      if (stepRes.zoneChanged) {
        const newZone = ZONES_DATA[stepRes.zoneChanged.to];
        this.clickWalkTarget = null;
        this.overworldRenderer.clearClickTarget();
        this.showToast(`Entered ${newZone.name} (${newZone.bengaliName})`);
        this.scheduleCheckpointSave(true);
      } else if (stepRes.blockedExitMessageId && this.blockedExitCooldown <= 0) {
        this.blockedExitCooldown = 1.6;
        this.heldKeys.clear();
        this.overworldHud.resetDpad();
        this.clickWalkTarget = null;
        this.dialogueBox.openById(stepRes.blockedExitMessageId);
      } else if (stepRes.triggeredEncounter) {
        this.heldKeys.clear();
        this.overworldHud.resetDpad();
        this.clickWalkTarget = null;
        this.beginBattle({
          enemySpeciesId: stepRes.triggeredEncounter.speciesId,
          enemyLevel: stepRes.triggeredEncounter.level,
          isBoss: false,
          arenaBackdrop: stepRes.triggeredEncounter.arenaBackdrop,
        });
      }

      if (this.mode === 'overworld') {
        this.overworldRenderer.update(dt, this.state);
        this.overworldRenderer.render(this.ctx, this.state, this.nearbyInteractable);
        this.overworldHud.update(this.state, this.nearbyInteractable);
      }
    } else if (this.mode === 'battle' && this.battle) {
      this.battleRenderer.update(dt, this.battle);
      this.battleRenderer.render(this.ctx, this.battle);
      const dispHp = this.battleRenderer.getDisplayHp(this.battle);
      this.battleHud.update(
        this.battle,
        this.state,
        dispHp,
        this.battleRenderer.isAnimating() || this.modals.isOpen(),
        this.battleRenderer.getSpeed(),
        this.battleRenderer.isPaused()
      );
    }

    const workDoneMs = performance.now() - frameStartMs;
    this.fpsFrames += 1;
    this.fpsAccumSec += rawDt;
    this.cpuAccumMs += workDoneMs;

    // Update FPS & frame-time pill every 250 ms (dirty-checked)
    if (this.fpsAccumSec >= 0.25) {
      this.fps = Math.round(this.fpsFrames / this.fpsAccumSec);
      this.frameIntervalMs = (this.fpsAccumSec * 1000) / Math.max(1, this.fpsFrames);
      this.cpuWorkMs = this.cpuAccumMs / Math.max(1, this.fpsFrames);
      this.fpsFrames = 0;
      this.fpsAccumSec = 0;
      this.cpuAccumMs = 0;
      if (this.perfVisible) {
        this.renderPerfPill();
      }
    }

    requestAnimationFrame(this.boundFrameLoop);
  }

  private exposeTestHook(): void {
    window.__PRANBHOOMI__ = {
      getState: () => this.state,
      getMode: () => this.mode,
      getBattle: () => this.battle,
      getFps: () => this.fps,
      getFrameTimeMs: () => Number(this.frameIntervalMs.toFixed(2)),
      getRenderDpr: () => this.currentDpr,
      togglePerfOverlay: (force?: boolean) => this.togglePerfOverlay(force),
      getActiveVfx: () => this.battleRenderer.getActiveVfxId(),
      forceSave: () => this.persistSaveImmediate(),
      triggerWildBattle: (speciesId = 'jonakipoka', level = 4) => {
        if (this.state.party.length === 0) return;
        this.beginBattle({
          enemySpeciesId: speciesId,
          enemyLevel: level,
          isBoss: false,
        });
      },
    };
  }
}

const mountRoot = document.getElementById('app');
if (!mountRoot) {
  throw new Error('Missing #app root container');
}

const app = new PranbhoomiApp(mountRoot);
void app.boot();
