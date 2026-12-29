export type ElementType =
  | 'Agni'
  | 'Nodi'
  | 'Briksho'
  | 'Bidyut'
  | 'Chhaya'
  | 'Mati'
  | 'Batash'
  | 'Pran';

export type MoveCategory = 'PHY' | 'SPC' | 'STA';

export type StatusCondition =
  | 'Burn'
  | 'Poison'
  | 'SeverePoison'
  | 'Paralyze'
  | 'MistDaze';

export type StatKey = 'atk' | 'def' | 'spd';

export type StarterSpeciesId = 'agnipakhi' | 'jalshishu' | 'baghshabok';

export type SpeciesId =
  | 'agnipakhi'
  | 'jalshishu'
  | 'baghshabok'
  | 'jonakipoka'
  | 'pankakachhop'
  | 'nishichhaya'
  | 'kalkumbhir';

export type ZoneId = 'taltoli_ghat' | 'banshbon_trail' | 'lal_mati_shrine';

export type ItemId = 'tulsi_balm' | 'nirmal_leaf' | 'pran_kosh';

export type EffectivenessLabel = 'super' | 'resist' | 'neutral';
export type EffectivenessPreview = EffectivenessLabel | 'unknown';

export interface DepthPlaneSpec {
  worldWidth: number;
  horizonY: number;
  zMin: number;
  zMax: number;
}

export interface GameSpec {
  logicalWidth: number;
  logicalHeight: number;
  maxDt: number;
  cameraDeadzoneX: number;
  battle: {
    hitstopMsDefault: number;
    shakeCapPx: number;
    surMax: number;
    surAwakenMultiplier: number;
    stabMultiplier: number;
    typeSuper: number;
    typeNeutral: number;
    typeResist: number;
    bossCaptureHpThreshold: number;
  };
  overworld: {
    playerSpeed: number;
    solidRadiusDefault: number;
    farParallax: number;
    horizonFeatherPx: number;
    depthScaleMin: number;
    depthScaleMax: number;
    contactShadowSinkPx: number;
  };
  depthPlaneByZone: Record<ZoneId, DepthPlaneSpec>;
}

export interface ElementTypeDef {
  id: ElementType;
  name: string;
  bengaliName: string;
  englishMeaning: string;
  color: string;
  icon: string;
  effectiveness: Record<ElementType, number>;
}

export interface MoveStatChangeDef {
  target: 'self' | 'enemy';
  stat: StatKey;
  stages: number;
  chance: number;
}

export interface MoveStatusEffectDef {
  status: StatusCondition;
  chance: number;
  target: 'self' | 'enemy';
}

export interface MoveDef {
  id: string;
  name: string;
  bengaliName: string;
  type: ElementType;
  category: MoveCategory;
  power: number;
  accuracy: number;
  pp: number;
  hitstopMs: number;
  critChance: number;
  healFraction?: number;
  statusEffect?: MoveStatusEffectDef;
  statChanges?: MoveStatChangeDef[];
  vfxId: string;
  description: string;
}

export interface SpeciesBaseStats {
  hp: number;
  atk: number;
  def: number;
  spd: number;
}

export interface SpeciesSprites {
  idle: string;
  attack: string;
  hit: string;
  faint: string;
}

export interface SpeciesDef {
  id: SpeciesId;
  name: string;
  bengaliName: string;
  title: string;
  role: 'starter' | 'wild' | 'boss';
  isBoss: boolean;
  types: ElementType[];
  baseStats: SpeciesBaseStats;
  canonicalFacing: 'left' | 'right';
  moves: string[];
  sprites: SpeciesSprites;
  lore: string;
}

export interface ItemDef {
  id: ItemId;
  name: string;
  bengaliName: string;
  category: 'medicine' | 'remedy' | 'vessel';
  healAmount: number;
  curesStatus: boolean;
  isCaptureVessel: boolean;
  usableInOverworld: boolean;
  usableInBattle: boolean;
  description: string;
}

export interface ZoneExitDef {
  id: string;
  direction: 'east' | 'west';
  triggerXMin: number;
  triggerXMax: number;
  targetZoneId: ZoneId;
  targetX: number;
  targetZ: number;
  requiresStarter: boolean;
  blockedMessageId?: string;
}

export type ZonePropKind =
  | 'mentor_shrine'
  | 'lantern_heal'
  | 'pillar'
  | 'clay_pot'
  | 'tall_reeds'
  | 'ward_stone';

export interface ZonePropLootDef {
  itemId: ItemId;
  quantity: number;
}

export interface ZonePropDef {
  id: string;
  kind: ZonePropKind;
  sprite: string;
  x: number;
  z: number;
  solid: boolean;
  solidRadius: number;
  interactRadius: number;
  breakable?: boolean;
  promptText?: string;
  afterStarterPromptText?: string;
  rematchPromptText?: string;
  loot?: ZonePropLootDef;
  storyDialogueId?: string;
  rematchDialogueId?: string;
  bossSpeciesId?: SpeciesId;
  bossLevel?: number;
}

export interface EncounterEntryDef {
  speciesId: SpeciesId;
  weight: number;
  minLevel: number;
  maxLevel: number;
}

export interface EncounterPatchDef {
  id: string;
  xMin: number;
  xMax: number;
  zMin: number;
  zMax: number;
  stepDistance: number;
  encounterChance: number;
  table: EncounterEntryDef[];
}

export interface ZoneDef {
  id: ZoneId;
  name: string;
  bengaliName: string;
  subtitle: string;
  backdrop: string;
  arena: string;
  atmosphere: 'lantern_sparks' | 'fireflies_mist' | 'kalo_borsha_storm';
  worldWidth: number;
  horizonY: number;
  zMin: number;
  zMax: number;
  exits: ZoneExitDef[];
  props: ZonePropDef[];
  encounterPatches: EncounterPatchDef[];
}

export interface StoryDialogueDef {
  id: string;
  speaker: string;
  lines: string[];
}

export interface StoryPack {
  title: {
    gameTitle: string;
    bengaliTitle: string;
    version: string;
    tagline: string;
  };
  dialogues: Record<string, StoryDialogueDef>;
}

export interface MoveSlot {
  moveId: string;
  currentPp: number;
  maxPp: number;
}

export interface StatStages {
  atk: number;
  def: number;
  spd: number;
}

export interface ActiveStatus {
  type: StatusCondition;
  turnsElapsed: number;
  remainingTurns?: number;
}

export interface CreatureInstance {
  uid: string;
  speciesId: SpeciesId;
  nickname?: string;
  level: number;
  exp: number;
  nextLevelExp: number;
  maxHp: number;
  currentHp: number;
  stats: {
    atk: number;
    def: number;
    spd: number;
  };
  moves: MoveSlot[];
  status: ActiveStatus | null;
}

export interface ZoneMemoryState {
  brokenPropIds: string[];
  visited: boolean;
}

export type BagState = Record<ItemId, number>;

export interface StoryFlags {
  introRead?: boolean;
  mentorLetterRead?: boolean;
  starterChosen?: StarterSpeciesId;
  lalMatiSealRestored?: boolean;
  kalkumbhirPurified?: boolean;
  kalkumbhirDefeated?: boolean;
  [key: string]: boolean | string | undefined;
}

export interface OverworldPlayerState {
  zoneId: ZoneId;
  x: number;
  z: number;
  facing: 'left' | 'right';
  moving: boolean;
  stepAccumulator: number;
  cameraX: number;
}

export interface GameState {
  saveVersion: 1;
  rngSeed: number;
  createdAt: number;
  updatedAt: number;
  player: OverworldPlayerState;
  party: CreatureInstance[];
  sanctuaryBox: CreatureInstance[];
  bag: BagState;
  seenSpecies: SpeciesId[];
  caughtSpecies: SpeciesId[];
  storyFlags: StoryFlags;
  zoneMemory: Partial<Record<ZoneId, ZoneMemoryState>>;
}

export type BattleActorSide = 'player' | 'enemy';

export type BattleOutcome = 'ongoing' | 'victory' | 'captured' | 'defeat' | 'escaped';

export type BattleTurnEvent =
  | { type: 'turn_start'; turn: number }
  | { type: 'sur_awaken'; actor: BattleActorSide; multiplier: number }
  | {
      type: 'move_used';
      actor: BattleActorSide;
      moveId: string;
      moveName: string;
      vfxId: string;
      category: MoveCategory;
      elementType: ElementType;
      hitstopMs: number;
      isStruggle?: boolean;
    }
  | {
      type: 'move_missed';
      actor: BattleActorSide;
      target: BattleActorSide;
      moveId: string;
      moveName: string;
    }
  | {
      type: 'status_blocked';
      actor: BattleActorSide;
      status: StatusCondition;
    }
  | {
      type: 'damage';
      actor: BattleActorSide;
      target: BattleActorSide;
      moveId: string;
      vfxId: string;
      damage: number;
      remainingHp: number;
      maxHp: number;
      effectiveness: EffectivenessLabel;
      typeMultiplier: number;
      isCrit: boolean;
      isStab: boolean;
      isSurAwakened: boolean;
      hitstopMs: number;
    }
  | {
      type: 'heal';
      actor: BattleActorSide;
      target: BattleActorSide;
      amount: number;
      remainingHp: number;
      maxHp: number;
      source: string;
    }
  | {
      type: 'stat_stage';
      target: BattleActorSide;
      stat: StatKey;
      delta: number;
      newStage: number;
    }
  | {
      type: 'status_applied';
      target: BattleActorSide;
      status: StatusCondition;
    }
  | {
      type: 'status_cured';
      target: BattleActorSide;
      previousStatus: StatusCondition;
      source: string;
    }
  | {
      type: 'status_tick';
      target: BattleActorSide;
      status: StatusCondition;
      damage: number;
      remainingHp: number;
      maxHp: number;
      tickCount: number;
    }
  | {
      type: 'status_expired';
      target: BattleActorSide;
      status: StatusCondition;
    }
  | {
      type: 'sur_gauge';
      oldValue: number;
      newValue: number;
      delta: number;
    }
  | {
      type: 'capture_attempt';
      itemId: ItemId;
      shakes: 1 | 2 | 3;
      caught: boolean;
      blockedByBossGate: boolean;
      probability: number;
      sentToSanctuary: boolean;
    }
  | {
      type: 'switch_active';
      side: BattleActorSide;
      newIndex: number;
      creatureUid: string;
      speciesId: SpeciesId;
    }
  | {
      type: 'faint';
      target: BattleActorSide;
      speciesId: SpeciesId;
    }
  | {
      type: 'exp_gain';
      creatureUid: string;
      speciesId: SpeciesId;
      expGained: number;
      leveledUp: boolean;
      newLevel: number;
    }
  | {
      type: 'escape_attempt';
      succeeded: boolean;
      blockedByBoss: boolean;
    }
  | {
      type: 'battle_end';
      outcome: BattleOutcome;
    };

export interface BattleLogEntry {
  turn: number;
  actor: BattleActorSide | 'system';
  summary: string;
  moveId?: string;
  moveName?: string;
  damage?: number;
  heal?: number;
  effectiveness?: EffectivenessLabel;
  typeMultiplier?: number;
  isCrit?: boolean;
  statDelta?: {
    target: BattleActorSide;
    stat: StatKey;
    delta: number;
    stage: number;
  };
  statusTick?: {
    target: BattleActorSide;
    status: StatusCondition;
    damage: number;
  };
}

export interface BattleState {
  id: string;
  kind: 'wild' | 'boss';
  isBoss: boolean;
  zoneId: ZoneId;
  arenaBackdrop: string;
  turn: number;
  rngSeed: number;
  playerParty: CreatureInstance[];
  activePlayerIndex: number;
  playerStages: StatStages;
  enemy: CreatureInstance;
  enemyStages: StatStages;
  enemyTeamCount: number;
  surGauge: number;
  surAwakenArmed: boolean;
  outcome: BattleOutcome;
  canEscape: boolean;
  log: BattleLogEntry[];
  lastEvents: BattleTurnEvent[];
}

export type BattlePlayerAction =
  | { type: 'move'; moveIndex: number; surAwaken?: boolean }
  | { type: 'item'; itemId: ItemId; targetPartyIndex?: number }
  | { type: 'switch'; partyIndex: number }
  | { type: 'escape' }
  | { type: 'toggle_sur_awaken'; armed?: boolean };

export interface BattleTurnResult {
  battle: BattleState;
  state: GameState;
  events: BattleTurnEvent[];
  newLogEntries: BattleLogEntry[];
}

export interface OverworldMoveInput {
  dx: number;
  dz: number;
}

export interface NearbyInteractable {
  prop: ZonePropDef;
  promptText: string;
  distance: number;
}

export interface OverworldStepResult {
  state: GameState;
  zoneChanged?: { from: ZoneId; to: ZoneId };
  blockedExitMessageId?: string;
  triggeredEncounter?: {
    speciesId: SpeciesId;
    level: number;
    isBoss: false;
    arenaBackdrop: string;
  };
  nearbyInteractable: NearbyInteractable | null;
}

export type OverworldInteractAction =
  | { type: 'none' }
  | {
      type: 'open_starter_modal';
      dialogueId: string;
      starters: StarterSpeciesId[];
    }
  | {
      type: 'lantern_healed';
      dialogueId: string;
    }
  | {
      type: 'pot_broken';
      propId: string;
      itemId: ItemId;
      quantity: number;
    }
  | {
      type: 'start_boss_battle';
      dialogueId: string;
      speciesId: SpeciesId;
      level: number;
      isRematch: boolean;
      arenaBackdrop: string;
    };

export interface OverworldInteractResult {
  state: GameState;
  action: OverworldInteractAction;
}
