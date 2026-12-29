import gameSpecJson from '../gameSpec.json';
import typesJson from '../data/types.json';
import movesJson from '../data/moves.json';
import speciesJson from '../data/species.json';
import itemsJson from '../data/items.json';
import zonesJson from '../data/zones.json';
import { createMulberry32, type Prng } from './prng';
import type {
  ActiveStatus,
  BattleActorSide,
  BattleLogEntry,
  BattleOutcome,
  BattlePlayerAction,
  BattleState,
  BattleTurnEvent,
  BattleTurnResult,
  CreatureInstance,
  EffectivenessLabel,
  EffectivenessPreview,
  ElementType,
  ElementTypeDef,
  GameSpec,
  GameState,
  ItemDef,
  ItemId,
  MoveDef,
  MoveSlot,
  SpeciesDef,
  SpeciesId,
  StatKey,
  StatStages,
  StatusCondition,
  ZoneDef,
  ZoneId
} from './types';

export const GAME_SPEC = gameSpecJson as unknown as GameSpec;
export const ELEMENT_TYPES = typesJson.types as unknown as Record<ElementType, ElementTypeDef>;
export const MOVES_DATA = movesJson.moves as unknown as Record<string, MoveDef>;
export const SPECIES_DATA = speciesJson.species as unknown as Record<SpeciesId, SpeciesDef>;
export const ITEMS_DATA = itemsJson.items as unknown as Record<ItemId, ItemDef>;
export const ZONES_DATA = zonesJson.zones as unknown as Record<ZoneId, ZoneDef>;

const STRUGGLE_MOVE: MoveDef = {
  id: 'struggle',
  name: 'Desperate Surge',
  bengaliName: 'মরিয়া আঘাত',
  type: 'Pran',
  category: 'PHY',
  power: 35,
  accuracy: 100,
  pp: 999,
  hitstopMs: GAME_SPEC.battle.hitstopMsDefault,
  critChance: 0,
  vfxId: 'pradip_dive',
  description: 'A last-resort physical lunge when all move PP is exhausted.'
};

export function clampStatStage(stage: number): number {
  return Math.max(-4, Math.min(4, Math.trunc(stage)));
}

export function getStatStageMultiplier(stage: number): number {
  const s = clampStatStage(stage);
  return s >= 0 ? (2 + s) / 2 : 2 / (2 - s);
}

export function createNeutralStages(): StatStages {
  return { atk: 0, def: 0, spd: 0 };
}

export function cloneCreature(creature: CreatureInstance): CreatureInstance {
  return {
    ...creature,
    stats: { ...creature.stats },
    moves: creature.moves.map((m) => ({ ...m })),
    status: creature.status ? { ...creature.status } : null
  };
}

export function computeScaledStats(species: SpeciesDef, level: number): {
  maxHp: number;
  atk: number;
  def: number;
  spd: number;
} {
  const baseLevel = species.isBoss ? 8 : 5;
  const deltaLevels = level - baseLevel;
  const factor = Math.max(0.6, 1 + deltaLevels * 0.06);
  return {
    maxHp: Math.max(10, Math.round(species.baseStats.hp * factor)),
    atk: Math.max(5, Math.round(species.baseStats.atk * factor)),
    def: Math.max(5, Math.round(species.baseStats.def * factor)),
    spd: Math.max(5, Math.round(species.baseStats.spd * factor))
  };
}

export function expForNextLevel(level: number): number {
  return Math.round(40 + level * level * 4);
}

export function createCreatureInstance(
  speciesId: SpeciesId,
  level = 5,
  uidSuffix?: string
): CreatureInstance {
  const species = SPECIES_DATA[speciesId];
  if (!species) {
    throw new Error(`Unknown speciesId: ${speciesId}`);
  }
  const scaled = computeScaledStats(species, level);
  const moves: MoveSlot[] = species.moves.map((moveId) => {
    const move = MOVES_DATA[moveId];
    if (!move) {
      throw new Error(`Unknown moveId "${moveId}" on species "${speciesId}"`);
    }
    return {
      moveId,
      currentPp: move.pp,
      maxPp: move.pp
    };
  });

  return {
    uid: `${speciesId}_L${level}_${uidSuffix ?? '0'}`,
    speciesId,
    level,
    exp: 0,
    nextLevelExp: expForNextLevel(level),
    maxHp: scaled.maxHp,
    currentHp: scaled.maxHp,
    stats: {
      atk: scaled.atk,
      def: scaled.def,
      spd: scaled.spd
    },
    moves,
    status: null
  };
}

export function healCreatureFully(creature: CreatureInstance): CreatureInstance {
  return {
    ...cloneCreature(creature),
    currentHp: creature.maxHp,
    status: null,
    moves: creature.moves.map((slot) => ({
      ...slot,
      currentPp: slot.maxPp
    }))
  };
}

export function healPartyFully(party: readonly CreatureInstance[]): CreatureInstance[] {
  return party.map((c) => healCreatureFully(c));
}

export function getTypeEffectivenessMultiplier(
  attackType: ElementType,
  defenderTypes: readonly ElementType[]
): number {
  const typeDef = ELEMENT_TYPES[attackType];
  if (!typeDef) return GAME_SPEC.battle.typeNeutral;
  let product = 1.0;
  for (const defType of defenderTypes) {
    const mult = typeDef.effectiveness[defType] ?? GAME_SPEC.battle.typeNeutral;
    product *= mult;
  }
  return Number(product.toFixed(4));
}

export function classifyEffectiveness(multiplier: number): EffectivenessLabel {
  if (multiplier > 1.1) return 'super';
  if (multiplier < 0.9) return 'resist';
  return 'neutral';
}

export function getMoveEffectivenessPreview(
  moveId: string,
  targetSpeciesId: SpeciesId,
  state: Pick<GameState, 'seenSpecies' | 'caughtSpecies'>
): EffectivenessPreview {
  const isKnown =
    state.seenSpecies.includes(targetSpeciesId) ||
    state.caughtSpecies.includes(targetSpeciesId);
  if (!isKnown) {
    return 'unknown';
  }
  const move = MOVES_DATA[moveId];
  const targetSpecies = SPECIES_DATA[targetSpeciesId];
  if (!move || !targetSpecies) {
    return 'unknown';
  }
  if (move.category === 'STA' || move.power <= 0) {
    return 'neutral';
  }
  const mult = getTypeEffectivenessMultiplier(move.type, targetSpecies.types);
  return classifyEffectiveness(mult);
}

export function recordSeenSpecies(state: GameState, speciesId: SpeciesId): GameState {
  if (state.seenSpecies.includes(speciesId)) {
    return state;
  }
  return {
    ...state,
    seenSpecies: [...state.seenSpecies, speciesId]
  };
}

export function recordCaughtSpecies(state: GameState, speciesId: SpeciesId): GameState {
  const seen = state.seenSpecies.includes(speciesId)
    ? state.seenSpecies
    : [...state.seenSpecies, speciesId];
  const caught = state.caughtSpecies.includes(speciesId)
    ? state.caughtSpecies
    : [...state.caughtSpecies, speciesId];
  return {
    ...state,
    seenSpecies: seen,
    caughtSpecies: caught
  };
}

export function canExecuteMove(creature: CreatureInstance, moveIndex: number): boolean {
  const slot = creature.moves[moveIndex];
  if (!slot) return false;
  return slot.currentPp > 0;
}

export function hasAnyPp(creature: CreatureInstance): boolean {
  return creature.moves.some((slot) => slot.currentPp > 0);
}

export function computeEffectiveSpeed(
  creature: CreatureInstance,
  stages: StatStages
): number {
  let spd = creature.stats.spd * getStatStageMultiplier(stages.spd);
  if (creature.status?.type === 'Paralyze') {
    spd *= 0.65;
  }
  return spd;
}

export interface DamageCalculationInput {
  attacker: CreatureInstance;
  attackerStages: StatStages;
  defender: CreatureInstance;
  defenderStages: StatStages;
  move: MoveDef;
  surAwakened: boolean;
  isCrit: boolean;
  variance?: number;
}

export interface DamageCalculationOutput {
  damage: number;
  typeMultiplier: number;
  effectiveness: EffectivenessLabel;
  isStab: boolean;
  isCrit: boolean;
  isSurAwakened: boolean;
}

export function calculateMoveDamage(input: DamageCalculationInput): DamageCalculationOutput {
  const attackerSpecies = SPECIES_DATA[input.attacker.speciesId];
  const defenderSpecies = SPECIES_DATA[input.defender.speciesId];
  const typeMultiplier = getTypeEffectivenessMultiplier(input.move.type, defenderSpecies.types);
  const effectiveness = classifyEffectiveness(typeMultiplier);
  const isStab = attackerSpecies.types.includes(input.move.type);

  const atkStage = input.isCrit ? Math.max(0, input.attackerStages.atk) : input.attackerStages.atk;
  const defStage = input.isCrit ? Math.min(0, input.defenderStages.def) : input.defenderStages.def;

  let effAtk = input.attacker.stats.atk * getStatStageMultiplier(atkStage);
  if (input.attacker.status?.type === 'Burn' && input.move.category === 'PHY') {
    effAtk *= 0.8;
  }
  const effDef = Math.max(1, input.defender.stats.def * getStatStageMultiplier(defStage));

  const levelFactor = 1 + (input.attacker.level - 5) * 0.04;
  let raw = (0.42 * input.move.power * (effAtk / effDef) * levelFactor) + 4;

  if (isStab) {
    raw *= GAME_SPEC.battle.stabMultiplier;
  }
  raw *= typeMultiplier;
  if (input.isCrit) {
    raw *= 1.5;
  }
  if (input.surAwakened) {
    raw *= GAME_SPEC.battle.surAwakenMultiplier;
  }

  const variance = input.variance ?? 1.0;
  raw *= variance;

  return {
    damage: Math.max(1, Math.round(raw)),
    typeMultiplier,
    effectiveness,
    isStab,
    isCrit: input.isCrit,
    isSurAwakened: input.surAwakened
  };
}

export function isBossCaptureAllowed(enemy: CreatureInstance, isBoss: boolean): boolean {
  if (!isBoss) return true;
  const hpRatio = enemy.currentHp / Math.max(1, enemy.maxHp);
  return hpRatio < GAME_SPEC.battle.bossCaptureHpThreshold;
}

export function computeCaptureProbability(enemy: CreatureInstance, isBoss: boolean): number {
  const hpRatio = Math.max(0, Math.min(1, enemy.currentHp / Math.max(1, enemy.maxHp)));
  let prob = isBoss
    ? 0.72 + (GAME_SPEC.battle.bossCaptureHpThreshold - hpRatio) * 1.1
    : 0.25 + 0.65 * Math.pow(1 - hpRatio, 1.15);

  if (enemy.status) {
    switch (enemy.status.type) {
      case 'SeverePoison':
        prob += 0.18;
        break;
      case 'Burn':
      case 'Paralyze':
      case 'Poison':
        prob += 0.15;
        break;
      case 'MistDaze':
        prob += 0.1;
        break;
    }
  }

  return Math.max(0.05, Math.min(0.98, Number(prob.toFixed(4))));
}

export interface CreateBattleOptions {
  enemySpeciesId: SpeciesId;
  enemyLevel?: number;
  isBoss?: boolean;
  zoneId?: ZoneId;
  arenaBackdrop?: string;
  seed?: number;
  markEnemySeen?: boolean;
}

export function createBattleState(
  gameState: GameState,
  options: CreateBattleOptions
): { battle: BattleState; state: GameState } {
  const firstHealthyIdx = gameState.party.findIndex((c) => c.currentHp > 0);
  if (firstHealthyIdx === -1) {
    throw new Error('Cannot start a battle without at least one conscious Pranjib in party');
  }

  const enemySpecies = SPECIES_DATA[options.enemySpeciesId];
  const isBoss = options.isBoss ?? enemySpecies.isBoss;
  const enemyLevel = options.enemyLevel ?? (isBoss ? 8 : 5);
  const zoneId = options.zoneId ?? gameState.player.zoneId;
  const zone = ZONES_DATA[zoneId];
  const arenaBackdrop = options.arenaBackdrop ?? zone.arena;
  const seed = (options.seed ?? (gameState.rngSeed ^ 0x9e3779b9)) >>> 0;

  const prng = createMulberry32(seed);
  const uidTag = String(prng.nextInt(1000, 9999));
  const enemy = createCreatureInstance(options.enemySpeciesId, enemyLevel, uidTag);

  const nextGameState =
    options.markEnemySeen === false
      ? { ...gameState, rngSeed: prng.getState() }
      : {
          ...recordSeenSpecies(gameState, options.enemySpeciesId),
          rngSeed: prng.getState()
        };

  const battle: BattleState = {
    id: `battle_${options.enemySpeciesId}_${uidTag}`,
    kind: isBoss ? 'boss' : 'wild',
    isBoss,
    zoneId,
    arenaBackdrop,
    turn: 1,
    rngSeed: prng.getState(),
    playerParty: nextGameState.party.map((c) => cloneCreature(c)),
    activePlayerIndex: firstHealthyIdx,
    playerStages: createNeutralStages(),
    enemy,
    enemyStages: createNeutralStages(),
    enemyTeamCount: 1,
    surGauge: 0,
    surAwakenArmed: false,
    outcome: 'ongoing',
    canEscape: !isBoss,
    log: [
      {
        turn: 1,
        actor: 'system',
        summary: isBoss
          ? `Corrupted Shrine Guardian ${enemySpecies.name} blocks the sanctum!`
          : `A wild ${enemySpecies.name} emerged from the monsoon mist!`
      }
    ],
    lastEvents: [{ type: 'turn_start', turn: 1 }]
  };

  return { battle, state: nextGameState };
}

function addSurGauge(
  battle: BattleState,
  delta: number,
  events: BattleTurnEvent[]
): void {
  if (delta === 0) return;
  const oldVal = battle.surGauge;
  const newVal = Math.max(0, Math.min(GAME_SPEC.battle.surMax, Math.round(oldVal + delta)));
  if (newVal !== oldVal) {
    battle.surGauge = newVal;
    if (newVal < GAME_SPEC.battle.surMax) {
      battle.surAwakenArmed = false;
    }
    events.push({
      type: 'sur_gauge',
      oldValue: oldVal,
      newValue: newVal,
      delta: newVal - oldVal
    });
  }
}

function getCombatant(
  battle: BattleState,
  side: BattleActorSide
): { creature: CreatureInstance; stages: StatStages } {
  if (side === 'player') {
    return {
      creature: battle.playerParty[battle.activePlayerIndex],
      stages: battle.playerStages
    };
  }
  return {
    creature: battle.enemy,
    stages: battle.enemyStages
  };
}

function chooseEnemyMoveIndex(
  enemy: CreatureInstance,
  player: CreatureInstance,
  prng: Prng
): number {
  const usable = enemy.moves
    .map((slot, index) => ({ slot, index, def: MOVES_DATA[slot.moveId] }))
    .filter((entry) => entry.slot.currentPp > 0 && entry.def);

  if (usable.length === 0) return -1;

  const playerSpecies = SPECIES_DATA[player.speciesId];
  let bestScore = -1;
  const weighted: { index: number; score: number }[] = usable.map((entry) => {
    const move = entry.def;
    let score = 10;
    if (move.power > 0) {
      const mult = getTypeEffectivenessMultiplier(move.type, playerSpecies.types);
      score = move.power * mult;
    } else if (move.healFraction && enemy.currentHp < enemy.maxHp * 0.55) {
      score = 65;
    } else if (move.statusEffect && !player.status) {
      score = 55;
    } else {
      score = 25;
    }
    if (score > bestScore) bestScore = score;
    return { index: entry.index, score };
  });

  if (prng.chance(0.65)) {
    const top = weighted.filter((w) => w.score >= bestScore * 0.85);
    return prng.pick(top).index;
  }
  return prng.pick(weighted).index;
}

function executeMoveForSide(
  battle: BattleState,
  actorSide: BattleActorSide,
  moveIndex: number,
  useSurAwaken: boolean,
  prng: Prng,
  events: BattleTurnEvent[],
  newLogs: BattleLogEntry[]
): void {
  const targetSide: BattleActorSide = actorSide === 'player' ? 'enemy' : 'player';
  const actorBundle = getCombatant(battle, actorSide);
  const targetBundle = getCombatant(battle, targetSide);
  const actor = actorBundle.creature;
  const target = targetBundle.creature;
  const actorName = SPECIES_DATA[actor.speciesId].name;
  const targetName = SPECIES_DATA[target.speciesId].name;

  if (actor.currentHp <= 0 || target.currentHp <= 0) return;

  if (actor.status?.type === 'Paralyze' && prng.chance(0.2)) {
    events.push({ type: 'status_blocked', actor: actorSide, status: 'Paralyze' });
    const entry: BattleLogEntry = {
      turn: battle.turn,
      actor: actorSide,
      summary: `${actorName} is paralyzed by storm static and cannot move!`
    };
    battle.log.push(entry);
    newLogs.push(entry);
    decrementMistDazeAfterAction(actor, actorSide, events, battle, newLogs);
    return;
  }

  let moveDef: MoveDef = STRUGGLE_MOVE;
  let isStruggle = false;

  if (moveIndex >= 0 && actor.moves[moveIndex] && actor.moves[moveIndex].currentPp > 0) {
    const slot = actor.moves[moveIndex];
    slot.currentPp = Math.max(0, slot.currentPp - 1);
    moveDef = MOVES_DATA[slot.moveId] ?? STRUGGLE_MOVE;
  } else {
    isStruggle = true;
  }

  let surAwakened = false;
  if (
    actorSide === 'player' &&
    useSurAwaken &&
    battle.surGauge >= GAME_SPEC.battle.surMax
  ) {
    surAwakened = true;
    const prevGauge = battle.surGauge;
    battle.surGauge = 0;
    battle.surAwakenArmed = false;
    events.push({
      type: 'sur_awaken',
      actor: 'player',
      multiplier: GAME_SPEC.battle.surAwakenMultiplier
    });
    events.push({
      type: 'sur_gauge',
      oldValue: prevGauge,
      newValue: 0,
      delta: -prevGauge
    });
    const awakenLog: BattleLogEntry = {
      turn: battle.turn,
      actor: 'player',
      summary: `${actorName} resonates in Sur-Awaken (1.35x power)!`
    };
    battle.log.push(awakenLog);
    newLogs.push(awakenLog);
  }

  events.push({
    type: 'move_used',
    actor: actorSide,
    moveId: moveDef.id,
    moveName: moveDef.name,
    vfxId: moveDef.vfxId,
    category: moveDef.category,
    elementType: moveDef.type,
    hitstopMs: moveDef.hitstopMs,
    isStruggle
  });

  let effectiveAccuracy = moveDef.accuracy;
  if (actor.status?.type === 'MistDaze') {
    effectiveAccuracy = Math.round(effectiveAccuracy * 0.8);
  }

  if (effectiveAccuracy < 100 && !prng.chance(effectiveAccuracy / 100)) {
    events.push({
      type: 'move_missed',
      actor: actorSide,
      target: targetSide,
      moveId: moveDef.id,
      moveName: moveDef.name
    });
    const missLog: BattleLogEntry = {
      turn: battle.turn,
      actor: actorSide,
      moveId: moveDef.id,
      moveName: moveDef.name,
      summary: `${actorName} used ${moveDef.name}, but missed through the mist!`
    };
    battle.log.push(missLog);
    newLogs.push(missLog);
    decrementMistDazeAfterAction(actor, actorSide, events, battle, newLogs);
    return;
  }

  if (moveDef.power > 0) {
    const isCrit = moveDef.critChance > 0 && prng.chance(moveDef.critChance);
    const variance = 0.94 + prng.next() * 0.06;
    const dmgOut = calculateMoveDamage({
      attacker: actor,
      attackerStages: actorBundle.stages,
      defender: target,
      defenderStages: targetBundle.stages,
      move: moveDef,
      surAwakened,
      isCrit,
      variance
    });

    const actualDamage = Math.min(target.currentHp, dmgOut.damage);
    target.currentHp = Math.max(0, target.currentHp - actualDamage);

    events.push({
      type: 'damage',
      actor: actorSide,
      target: targetSide,
      moveId: moveDef.id,
      vfxId: moveDef.vfxId,
      damage: actualDamage,
      remainingHp: target.currentHp,
      maxHp: target.maxHp,
      effectiveness: dmgOut.effectiveness,
      typeMultiplier: dmgOut.typeMultiplier,
      isCrit,
      isStab: dmgOut.isStab,
      isSurAwakened: surAwakened,
      hitstopMs: moveDef.hitstopMs
    });

    const effNote =
      dmgOut.effectiveness === 'super'
        ? ' (Super Effective!)'
        : dmgOut.effectiveness === 'resist'
          ? ' (Resisted)'
          : '';
    const critNote = isCrit ? ' Critical hit!' : '';

    const dmgLog: BattleLogEntry = {
      turn: battle.turn,
      actor: actorSide,
      moveId: moveDef.id,
      moveName: moveDef.name,
      damage: actualDamage,
      effectiveness: dmgOut.effectiveness,
      typeMultiplier: dmgOut.typeMultiplier,
      isCrit,
      summary: `${actorName} used ${moveDef.name} for ${actualDamage} dmg${effNote}!${critNote}`
    };
    battle.log.push(dmgLog);
    newLogs.push(dmgLog);

    if (actorSide === 'player' && !surAwakened) {
      const gain = dmgOut.effectiveness === 'super' ? 34 : 26;
      addSurGauge(battle, gain, events);
    } else if (targetSide === 'player') {
      const ratio = actualDamage / Math.max(1, target.maxHp);
      const gain = Math.max(18, Math.round(22 + ratio * 30));
      addSurGauge(battle, gain, events);
    }

    if (isStruggle && actor.currentHp > 0) {
      const recoil = Math.max(1, Math.round(actualDamage * 0.25));
      actor.currentHp = Math.max(0, actor.currentHp - recoil);
      const recoilLog: BattleLogEntry = {
        turn: battle.turn,
        actor: actorSide,
        damage: recoil,
        summary: `${actorName} took ${recoil} recoil damage from exhaustion!`
      };
      battle.log.push(recoilLog);
      newLogs.push(recoilLog);
    }
  } else {
    const staLog: BattleLogEntry = {
      turn: battle.turn,
      actor: actorSide,
      moveId: moveDef.id,
      moveName: moveDef.name,
      summary: `${actorName} invoked ${moveDef.name}!`
    };
    battle.log.push(staLog);
    newLogs.push(staLog);

    if (actorSide === 'player' && !surAwakened) {
      addSurGauge(battle, 18, events);
    }
  }

  if (moveDef.healFraction && actor.currentHp > 0) {
    const mult = surAwakened ? GAME_SPEC.battle.surAwakenMultiplier : 1.0;
    const rawHeal = Math.max(1, Math.round(actor.maxHp * moveDef.healFraction * mult));
    const actualHeal = Math.min(actor.maxHp - actor.currentHp, rawHeal);
    if (actualHeal > 0) {
      actor.currentHp += actualHeal;
      events.push({
        type: 'heal',
        actor: actorSide,
        target: actorSide,
        amount: actualHeal,
        remainingHp: actor.currentHp,
        maxHp: actor.maxHp,
        source: moveDef.name
      });
      const healLog: BattleLogEntry = {
        turn: battle.turn,
        actor: actorSide,
        moveId: moveDef.id,
        moveName: moveDef.name,
        heal: actualHeal,
        summary: `${actorName} restored ${actualHeal} HP!`
      };
      battle.log.push(healLog);
      newLogs.push(healLog);
    }
  }

  if (moveDef.statChanges) {
    for (const sc of moveDef.statChanges) {
      const recipientSide = sc.target === 'self' ? actorSide : targetSide;
      const recipientBundle = getCombatant(battle, recipientSide);
      if (recipientBundle.creature.currentHp <= 0) continue;
      if (!prng.chance(sc.chance)) continue;

      const oldStage = recipientBundle.stages[sc.stat];
      const nextStage = clampStatStage(oldStage + sc.stages);
      const appliedDelta = nextStage - oldStage;
      recipientBundle.stages[sc.stat] = nextStage;

      events.push({
        type: 'stat_stage',
        target: recipientSide,
        stat: sc.stat,
        delta: appliedDelta,
        newStage: nextStage
      });

      const recipientName = SPECIES_DATA[recipientBundle.creature.speciesId].name;
      const statLabel = sc.stat.toUpperCase();
      const stageLog: BattleLogEntry = {
        turn: battle.turn,
        actor: actorSide,
        statDelta: {
          target: recipientSide,
          stat: sc.stat,
          delta: appliedDelta,
          stage: nextStage
        },
        summary:
          appliedDelta === 0
            ? `${recipientName}'s ${statLabel} cannot go any ${sc.stages > 0 ? 'higher' : 'lower'}!`
            : `${recipientName}'s ${statLabel} ${appliedDelta > 0 ? `rose (+${appliedDelta})` : `fell (${appliedDelta})`} to stage ${nextStage >= 0 ? `+${nextStage}` : nextStage}!`
      };
      battle.log.push(stageLog);
      newLogs.push(stageLog);
    }
  }

  if (moveDef.statusEffect) {
    const se = moveDef.statusEffect;
    const recipientSide = se.target === 'self' ? actorSide : targetSide;
    const recipient = getCombatant(battle, recipientSide).creature;
    if (recipient.currentHp > 0 && !recipient.status && prng.chance(se.chance)) {
      const newStatus: ActiveStatus = {
        type: se.status,
        turnsElapsed: 0,
        ...(se.status === 'MistDaze' ? { remainingTurns: 3 } : {})
      };
      recipient.status = newStatus;
      events.push({
        type: 'status_applied',
        target: recipientSide,
        status: se.status
      });
      const recipientName = SPECIES_DATA[recipient.speciesId].name;
      const statusLog: BattleLogEntry = {
        turn: battle.turn,
        actor: actorSide,
        summary: `${recipientName} was afflicted with ${formatStatusName(se.status)}!`
      };
      battle.log.push(statusLog);
      newLogs.push(statusLog);
    }
  }

  decrementMistDazeAfterAction(actor, actorSide, events, battle, newLogs);

  if (target.currentHp <= 0) {
    events.push({
      type: 'faint',
      target: targetSide,
      speciesId: target.speciesId
    });
    const faintLog: BattleLogEntry = {
      turn: battle.turn,
      actor: 'system',
      summary: `${targetName} fainted!`
    };
    battle.log.push(faintLog);
    newLogs.push(faintLog);
  }
}

function decrementMistDazeAfterAction(
  creature: CreatureInstance,
  side: BattleActorSide,
  events: BattleTurnEvent[],
  battle: BattleState,
  newLogs: BattleLogEntry[]
): void {
  if (creature.status?.type === 'MistDaze' && creature.status.remainingTurns !== undefined) {
    creature.status.turnsElapsed += 1;
    creature.status.remainingTurns -= 1;
    if (creature.status.remainingTurns <= 0) {
      creature.status = null;
      events.push({
        type: 'status_expired',
        target: side,
        status: 'MistDaze'
      });
      const name = SPECIES_DATA[creature.speciesId].name;
      const expLog: BattleLogEntry = {
        turn: battle.turn,
        actor: 'system',
        summary: `${name}'s Mist-Daze cleared!`
      };
      battle.log.push(expLog);
      newLogs.push(expLog);
    }
  }
}

export function formatStatusName(status: StatusCondition): string {
  if (status === 'SeverePoison') return 'Severe Poison';
  if (status === 'MistDaze') return 'Mist-Daze';
  return status;
}

function processEndOfTurnStatusTicks(
  battle: BattleState,
  events: BattleTurnEvent[],
  newLogs: BattleLogEntry[]
): void {
  const sides: BattleActorSide[] = ['player', 'enemy'];
  for (const side of sides) {
    const { creature } = getCombatant(battle, side);
    if (creature.currentHp <= 0 || !creature.status) continue;

    const status = creature.status;
    let tickDamage = 0;

    if (status.type === 'Burn') {
      status.turnsElapsed += 1;
      tickDamage = Math.max(1, Math.floor(creature.maxHp / 12));
    } else if (status.type === 'Poison') {
      status.turnsElapsed += 1;
      tickDamage = Math.max(1, Math.floor(creature.maxHp / 10));
    } else if (status.type === 'SeverePoison') {
      status.turnsElapsed += 1;
      tickDamage = Math.max(1, Math.floor((creature.maxHp * status.turnsElapsed) / 16));
    }

    if (tickDamage > 0) {
      const applied = Math.min(creature.currentHp, tickDamage);
      creature.currentHp = Math.max(0, creature.currentHp - applied);
      events.push({
        type: 'status_tick',
        target: side,
        status: status.type,
        damage: applied,
        remainingHp: creature.currentHp,
        maxHp: creature.maxHp,
        tickCount: status.turnsElapsed
      });

      const name = SPECIES_DATA[creature.speciesId].name;
      const tickLog: BattleLogEntry = {
        turn: battle.turn,
        actor: 'system',
        damage: applied,
        statusTick: {
          target: side,
          status: status.type,
          damage: applied
        },
        summary: `${name} suffered ${applied} damage from ${formatStatusName(status.type)}!`
      };
      battle.log.push(tickLog);
      newLogs.push(tickLog);

      if (creature.currentHp <= 0) {
        events.push({
          type: 'faint',
          target: side,
          speciesId: creature.speciesId
        });
        const faintLog: BattleLogEntry = {
          turn: battle.turn,
          actor: 'system',
          summary: `${name} fainted!`
        };
        battle.log.push(faintLog);
        newLogs.push(faintLog);
      }
    }
  }
}

function awardVictoryExperience(
  battle: BattleState,
  events: BattleTurnEvent[],
  newLogs: BattleLogEntry[]
): void {
  const active = battle.playerParty[battle.activePlayerIndex];
  if (!active || active.currentHp <= 0) return;

  const expGain = Math.round((battle.isBoss ? 110 : 42) + battle.enemy.level * 10);
  active.exp += expGain;
  let leveledUp = false;

  while (active.exp >= active.nextLevelExp) {
    active.exp -= active.nextLevelExp;
    active.level += 1;
    active.nextLevelExp = expForNextLevel(active.level);
    const species = SPECIES_DATA[active.speciesId];
    const newStats = computeScaledStats(species, active.level);
    const hpDiff = Math.max(0, newStats.maxHp - active.maxHp);
    active.maxHp = newStats.maxHp;
    active.currentHp = Math.min(active.maxHp, active.currentHp + hpDiff);
    active.stats = {
      atk: newStats.atk,
      def: newStats.def,
      spd: newStats.spd
    };
    leveledUp = true;
  }

  events.push({
    type: 'exp_gain',
    creatureUid: active.uid,
    speciesId: active.speciesId,
    expGained: expGain,
    leveledUp,
    newLevel: active.level
  });

  const name = SPECIES_DATA[active.speciesId].name;
  const expLog: BattleLogEntry = {
    turn: battle.turn,
    actor: 'system',
    summary: leveledUp
      ? `${name} gained ${expGain} EXP and grew to Lv. ${active.level}!`
      : `${name} gained ${expGain} EXP!`
  };
  battle.log.push(expLog);
  newLogs.push(expLog);
}

function syncBattleToGameState(
  battle: BattleState,
  gameState: GameState,
  prngState: number
): GameState {
  const nextFlags = { ...gameState.storyFlags };
  if (battle.isBoss && (battle.outcome === 'victory' || battle.outcome === 'captured')) {
    nextFlags.lalMatiSealRestored = true;
    if (battle.outcome === 'captured') {
      nextFlags.kalkumbhirPurified = true;
    } else {
      nextFlags.kalkumbhirDefeated = true;
    }
  }

  let nextParty = battle.playerParty.map((c) => cloneCreature(c));
  let nextPlayer = { ...gameState.player };

  if (battle.outcome === 'defeat') {
    nextParty = healPartyFully(nextParty);
    nextPlayer = {
      ...nextPlayer,
      zoneId: 'taltoli_ghat',
      x: 520,
      z: 615,
      cameraX: 0
    };
  }

  return {
    ...gameState,
    rngSeed: prngState,
    updatedAt: gameState.updatedAt + 1,
    player: nextPlayer,
    party: nextParty,
    storyFlags: nextFlags
  };
}

function checkAndResolveBattleOutcome(
  battle: BattleState,
  events: BattleTurnEvent[],
  newLogs: BattleLogEntry[]
): BattleOutcome {
  if (battle.outcome !== 'ongoing') return battle.outcome;

  if (battle.enemy.currentHp <= 0) {
    awardVictoryExperience(battle, events, newLogs);
    battle.outcome = 'victory';
    events.push({ type: 'battle_end', outcome: 'victory' });
    return 'victory';
  }

  const activePlayer = battle.playerParty[battle.activePlayerIndex];
  if (activePlayer.currentHp <= 0) {
    const nextHealthyIdx = battle.playerParty.findIndex((c) => c.currentHp > 0);
    if (nextHealthyIdx === -1) {
      battle.outcome = 'defeat';
      const defeatLog: BattleLogEntry = {
        turn: battle.turn,
        actor: 'system',
        summary: 'All your Pranjib fainted! Retreating to the Taltoli Ghat lantern...'
      };
      battle.log.push(defeatLog);
      newLogs.push(defeatLog);
      events.push({ type: 'battle_end', outcome: 'defeat' });
      return 'defeat';
    }

    battle.activePlayerIndex = nextHealthyIdx;
    battle.playerStages = createNeutralStages();
    const replacement = battle.playerParty[nextHealthyIdx];
    if (replacement.status?.type === 'SeverePoison') {
      replacement.status.turnsElapsed = 0;
    }
    events.push({
      type: 'switch_active',
      side: 'player',
      newIndex: nextHealthyIdx,
      creatureUid: replacement.uid,
      speciesId: replacement.speciesId
    });
    const switchLog: BattleLogEntry = {
      turn: battle.turn,
      actor: 'player',
      summary: `Go, ${SPECIES_DATA[replacement.speciesId].name}!`
    };
    battle.log.push(switchLog);
    newLogs.push(switchLog);
  }

  return battle.outcome;
}

export function executeBattleTurn(
  currentBattle: BattleState,
  currentState: GameState,
  action: BattlePlayerAction
): BattleTurnResult {
  const battle: BattleState = {
    ...currentBattle,
    playerParty: currentBattle.playerParty.map((c) => cloneCreature(c)),
    playerStages: { ...currentBattle.playerStages },
    enemy: cloneCreature(currentBattle.enemy),
    enemyStages: { ...currentBattle.enemyStages },
    log: [...currentBattle.log],
    lastEvents: []
  };

  let state: GameState = {
    ...currentState,
    bag: { ...currentState.bag },
    sanctuaryBox: currentState.sanctuaryBox.map((c) => cloneCreature(c)),
    seenSpecies: [...currentState.seenSpecies],
    caughtSpecies: [...currentState.caughtSpecies],
    storyFlags: { ...currentState.storyFlags }
  };

  const events: BattleTurnEvent[] = [];
  const newLogs: BattleLogEntry[] = [];

  if (battle.outcome !== 'ongoing') {
    return { battle, state, events, newLogEntries: newLogs };
  }

  if (action.type === 'toggle_sur_awaken') {
    if (battle.surGauge >= GAME_SPEC.battle.surMax) {
      battle.surAwakenArmed = action.armed ?? !battle.surAwakenArmed;
    } else {
      battle.surAwakenArmed = false;
    }
    battle.lastEvents = events;
    return { battle, state, events, newLogEntries: newLogs };
  }

  const prng = createMulberry32(battle.rngSeed);
  const activePlayer = battle.playerParty[battle.activePlayerIndex];

  // Guard 0-PP move click when other moves still have PP
  if (action.type === 'move') {
    const slot = activePlayer.moves[action.moveIndex];
    if ((!slot || slot.currentPp <= 0) && hasAnyPp(activePlayer)) {
      const blockedLog: BattleLogEntry = {
        turn: battle.turn,
        actor: 'system',
        summary: 'No PP remaining for that move! Choose another move.'
      };
      battle.log.push(blockedLog);
      newLogs.push(blockedLog);
      battle.lastEvents = events;
      return { battle, state, events, newLogEntries: newLogs };
    }
  }

  let runEnemyTurn = true;

  if (action.type === 'escape') {
    if (!battle.canEscape || battle.isBoss) {
      events.push({ type: 'escape_attempt', succeeded: false, blockedByBoss: true });
      const blockLog: BattleLogEntry = {
        turn: battle.turn,
        actor: 'system',
        summary: 'Cannot escape from the corrupted Shrine Guardian!'
      };
      battle.log.push(blockLog);
      newLogs.push(blockLog);
      battle.lastEvents = events;
      return { battle, state, events, newLogEntries: newLogs };
    }

    events.push({ type: 'escape_attempt', succeeded: true, blockedByBoss: false });
    battle.outcome = 'escaped';
    const escLog: BattleLogEntry = {
      turn: battle.turn,
      actor: 'player',
      summary: 'Retreated safely through the reed mist!'
    };
    battle.log.push(escLog);
    newLogs.push(escLog);
    events.push({ type: 'battle_end', outcome: 'escaped' });
    battle.rngSeed = prng.getState();
    battle.lastEvents = events;
    state = syncBattleToGameState(battle, state, prng.getState());
    return { battle, state, events, newLogEntries: newLogs };
  }

  if (action.type === 'switch') {
    const targetIdx = action.partyIndex;
    const candidate = battle.playerParty[targetIdx];
    if (
      !candidate ||
      targetIdx === battle.activePlayerIndex ||
      candidate.currentHp <= 0
    ) {
      return { battle, state, events, newLogEntries: newLogs };
    }

    if (activePlayer.status?.type === 'SeverePoison') {
      activePlayer.status.turnsElapsed = 0;
    }

    battle.activePlayerIndex = targetIdx;
    battle.playerStages = createNeutralStages();
    events.push({
      type: 'switch_active',
      side: 'player',
      newIndex: targetIdx,
      creatureUid: candidate.uid,
      speciesId: candidate.speciesId
    });
    const swLog: BattleLogEntry = {
      turn: battle.turn,
      actor: 'player',
      summary: `Switched in ${SPECIES_DATA[candidate.speciesId].name}!`
    };
    battle.log.push(swLog);
    newLogs.push(swLog);
  } else if (action.type === 'item') {
    const itemDef = ITEMS_DATA[action.itemId];
    const count = state.bag[action.itemId] ?? 0;
    if (!itemDef || count <= 0 || !itemDef.usableInBattle) {
      return { battle, state, events, newLogEntries: newLogs };
    }

    if (itemDef.isCaptureVessel) {
      if (!isBossCaptureAllowed(battle.enemy, battle.isBoss)) {
        events.push({
          type: 'capture_attempt',
          itemId: action.itemId,
          shakes: 1,
          caught: false,
          blockedByBossGate: true,
          probability: 0,
          sentToSanctuary: false
        });
        const gateLog: BattleLogEntry = {
          turn: battle.turn,
          actor: 'system',
          summary: `${SPECIES_DATA[battle.enemy.speciesId].name}'s Kalo-Borsha corruption deflects the Pran-Kosh! Weaken it below 20% HP first!`
        };
        battle.log.push(gateLog);
        newLogs.push(gateLog);
        battle.lastEvents = events;
        return { battle, state, events, newLogEntries: newLogs };
      }

      state.bag[action.itemId] = count - 1;
      const prob = computeCaptureProbability(battle.enemy, battle.isBoss);
      const roll = prng.next();
      const caught = roll < prob;
      let shakes: 1 | 2 | 3 = 3;
      if (!caught) {
        const missMargin = (roll - prob) / Math.max(0.01, 1 - prob);
        shakes = missMargin < 0.35 ? 3 : missMargin < 0.7 ? 2 : 1;
      }

      let sentToSanctuary = false;
      if (caught) {
        const capturedCopy = cloneCreature(battle.enemy);
        capturedCopy.currentHp = Math.max(1, capturedCopy.currentHp);
        capturedCopy.status = null;

        state = recordCaughtSpecies(state, capturedCopy.speciesId);

        if (battle.playerParty.length < 6) {
          battle.playerParty.push(capturedCopy);
        } else {
          state.sanctuaryBox.push(capturedCopy);
          sentToSanctuary = true;
        }
      }

      events.push({
        type: 'capture_attempt',
        itemId: action.itemId,
        shakes,
        caught,
        blockedByBossGate: false,
        probability: prob,
        sentToSanctuary
      });

      const enemyName = SPECIES_DATA[battle.enemy.speciesId].name;
      if (caught) {
        const catchLog: BattleLogEntry = {
          turn: battle.turn,
          actor: 'player',
          summary: battle.isBoss
            ? `Pran-Kosh harmonized with ${enemyName}, purifying its Kalo-Borsha blight!${sentToSanctuary ? ' Sent to Sanctuary Box.' : ''}`
            : `Captured ${enemyName} inside the Pran-Kosh!${sentToSanctuary ? ' Sent to Sanctuary Box.' : ''}`
        };
        battle.log.push(catchLog);
        newLogs.push(catchLog);
        battle.outcome = 'captured';
        events.push({ type: 'battle_end', outcome: 'captured' });
        runEnemyTurn = false;
      } else {
        const breakLog: BattleLogEntry = {
          turn: battle.turn,
          actor: 'player',
          summary: `${enemyName} broke free from the Pran-Kosh after ${shakes} resonance pulse${shakes > 1 ? 's' : ''}!`
        };
        battle.log.push(breakLog);
        newLogs.push(breakLog);
      }
    } else {
      const targetIdx = action.targetPartyIndex ?? battle.activePlayerIndex;
      const recipient = battle.playerParty[targetIdx];
      if (!recipient || recipient.currentHp <= 0) {
        return { battle, state, events, newLogEntries: newLogs };
      }

      let used = false;
      if (itemDef.healAmount > 0 && recipient.currentHp < recipient.maxHp) {
        const healed = Math.min(recipient.maxHp - recipient.currentHp, itemDef.healAmount);
        recipient.currentHp += healed;
        used = true;
        events.push({
          type: 'heal',
          actor: 'player',
          target: 'player',
          amount: healed,
          remainingHp: recipient.currentHp,
          maxHp: recipient.maxHp,
          source: itemDef.name
        });
        const itemLog: BattleLogEntry = {
          turn: battle.turn,
          actor: 'player',
          heal: healed,
          summary: `Used ${itemDef.name} on ${SPECIES_DATA[recipient.speciesId].name} (+${healed} HP)!`
        };
        battle.log.push(itemLog);
        newLogs.push(itemLog);
      }

      if (itemDef.curesStatus && recipient.status) {
        const prev = recipient.status.type;
        recipient.status = null;
        used = true;
        events.push({
          type: 'status_cured',
          target: 'player',
          previousStatus: prev,
          source: itemDef.name
        });
        const cureLog: BattleLogEntry = {
          turn: battle.turn,
          actor: 'player',
          summary: `Used ${itemDef.name} to cure ${SPECIES_DATA[recipient.speciesId].name}'s ${formatStatusName(prev)}!`
        };
        battle.log.push(cureLog);
        newLogs.push(cureLog);
      }

      if (!used) {
        return { battle, state, events, newLogEntries: newLogs };
      }
      state.bag[action.itemId] = count - 1;
    }
  } else if (action.type === 'move') {
    const enemyMoveIdx = chooseEnemyMoveIndex(battle.enemy, activePlayer, prng);
    const playerSpeed = computeEffectiveSpeed(activePlayer, battle.playerStages);
    const enemySpeed = computeEffectiveSpeed(battle.enemy, battle.enemyStages);
    const playerFirst =
      playerSpeed > enemySpeed || (playerSpeed === enemySpeed && prng.chance(0.5));

    const wantSurAwaken = Boolean(action.surAwaken || battle.surAwakenArmed);

    if (playerFirst) {
      executeMoveForSide(
        battle,
        'player',
        action.moveIndex,
        wantSurAwaken,
        prng,
        events,
        newLogs
      );
      if (checkAndResolveBattleOutcome(battle, events, newLogs) === 'ongoing') {
        executeMoveForSide(battle, 'enemy', enemyMoveIdx, false, prng, events, newLogs);
      }
    } else {
      executeMoveForSide(battle, 'enemy', enemyMoveIdx, false, prng, events, newLogs);
      const midOutcome = checkAndResolveBattleOutcome(battle, events, newLogs);
      if (midOutcome === 'ongoing' && activePlayer.currentHp > 0) {
        executeMoveForSide(
          battle,
          'player',
          action.moveIndex,
          wantSurAwaken,
          prng,
          events,
          newLogs
        );
      }
    }
    runEnemyTurn = false;
  }

  if (runEnemyTurn && battle.outcome === 'ongoing') {
    const currentActive = battle.playerParty[battle.activePlayerIndex];
    const enemyMoveIdx = chooseEnemyMoveIndex(battle.enemy, currentActive, prng);
    executeMoveForSide(battle, 'enemy', enemyMoveIdx, false, prng, events, newLogs);
  }

  if (checkAndResolveBattleOutcome(battle, events, newLogs) === 'ongoing') {
    processEndOfTurnStatusTicks(battle, events, newLogs);
    checkAndResolveBattleOutcome(battle, events, newLogs);
  }

  if (battle.outcome === 'ongoing') {
    battle.turn += 1;
    events.push({ type: 'turn_start', turn: battle.turn });
  }

  battle.rngSeed = prng.getState();
  battle.lastEvents = events;
  state = syncBattleToGameState(battle, state, prng.getState());

  return {
    battle,
    state,
    events,
    newLogEntries: newLogs
  };
}
