import {
  GAME_SPEC,
  ITEMS_DATA,
  MOVES_DATA,
  SPECIES_DATA,
  ZONES_DATA
} from '../sim/battleSim';
import { computeCameraX } from '../sim/overworldSim';
import type {
  ActiveStatus,
  BagState,
  CreatureInstance,
  ElementType,
  GameState,
  ItemId,
  MoveSlot,
  SpeciesId,
  StatusCondition,
  ZoneId,
  ZoneMemoryState
} from '../sim/types';

export const ELEMENTS_CHECK_LIST: readonly ElementType[] = [
  'Agni',
  'Nodi',
  'Briksho',
  'Bidyut',
  'Chhaya',
  'Mati',
  'Batash',
  'Pran'
];

const VALID_STATUSES: readonly StatusCondition[] = [
  'Burn',
  'Poison',
  'SeverePoison',
  'Paralyze',
  'MistDaze'
];

function isObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function validateCreatureInstance(raw: unknown, indexLabel: string): CreatureInstance {
  if (!isObject(raw)) {
    throw new Error(`Invalid creature object at ${indexLabel}`);
  }
  const speciesId = raw.speciesId as SpeciesId;
  if (typeof speciesId !== 'string' || !SPECIES_DATA[speciesId]) {
    throw new Error(`Unknown speciesId "${String(speciesId)}" at ${indexLabel}`);
  }

  const level = Number(raw.level);
  if (!Number.isInteger(level) || level < 1 || level > 100) {
    throw new Error(`Invalid creature level at ${indexLabel}`);
  }

  const maxHp = Number(raw.maxHp);
  const currentHp = Number(raw.currentHp);
  if (!Number.isFinite(maxHp) || maxHp < 1 || !Number.isFinite(currentHp) || currentHp < 0) {
    throw new Error(`Invalid HP values at ${indexLabel}`);
  }

  if (!isObject(raw.stats)) {
    throw new Error(`Missing creature stats at ${indexLabel}`);
  }
  const atk = Number(raw.stats.atk);
  const def = Number(raw.stats.def);
  const spd = Number(raw.stats.spd);
  if (!Number.isFinite(atk) || !Number.isFinite(def) || !Number.isFinite(spd)) {
    throw new Error(`Invalid creature stat numbers at ${indexLabel}`);
  }

  if (!Array.isArray(raw.moves) || raw.moves.length === 0 || raw.moves.length > 4) {
    throw new Error(`Invalid creature moves list at ${indexLabel}`);
  }

  const moves: MoveSlot[] = raw.moves.map((slot, idx) => {
    if (!isObject(slot) || typeof slot.moveId !== 'string' || !MOVES_DATA[slot.moveId]) {
      throw new Error(`Unknown moveId in ${indexLabel}.moves[${idx}]`);
    }
    const maxPp = Number(slot.maxPp ?? MOVES_DATA[slot.moveId].pp);
    const currentPp = Math.max(0, Math.min(maxPp, Math.trunc(Number(slot.currentPp ?? maxPp))));
    return {
      moveId: slot.moveId,
      currentPp,
      maxPp
    };
  });

  let status: ActiveStatus | null = null;
  if (raw.status !== null && raw.status !== undefined) {
    if (!isObject(raw.status) || !VALID_STATUSES.includes(raw.status.type as StatusCondition)) {
      throw new Error(`Invalid status condition at ${indexLabel}`);
    }
    status = {
      type: raw.status.type as StatusCondition,
      turnsElapsed: Math.max(0, Math.trunc(Number(raw.status.turnsElapsed ?? 0))),
      ...(raw.status.remainingTurns !== undefined
        ? { remainingTurns: Math.max(0, Math.trunc(Number(raw.status.remainingTurns))) }
        : {})
    };
  }

  return {
    uid: typeof raw.uid === 'string' && raw.uid.length > 0 ? raw.uid : `${speciesId}_${indexLabel}`,
    speciesId,
    ...(typeof raw.nickname === 'string' ? { nickname: raw.nickname } : {}),
    level,
    exp: Math.max(0, Math.trunc(Number(raw.exp ?? 0))),
    nextLevelExp: Math.max(10, Math.trunc(Number(raw.nextLevelExp ?? 100))),
    maxHp: Math.trunc(maxHp),
    currentHp: Math.min(Math.trunc(maxHp), Math.trunc(currentHp)),
    stats: {
      atk: Math.trunc(atk),
      def: Math.trunc(def),
      spd: Math.trunc(spd)
    },
    moves,
    status
  };
}

export function validateAndNormalizeGameState(raw: unknown): GameState {
  if (!isObject(raw)) {
    throw new Error('Save data must be a JSON object');
  }

  if (raw.saveVersion !== 1) {
    throw new Error(`Unsupported saveVersion: ${String(raw.saveVersion)}`);
  }

  if (!isObject(raw.player)) {
    throw new Error('Save data missing player state');
  }

  const zoneId = raw.player.zoneId as ZoneId;
  if (typeof zoneId !== 'string' || !ZONES_DATA[zoneId]) {
    throw new Error(`Invalid player zoneId: ${String(zoneId)}`);
  }

  const plane = GAME_SPEC.depthPlaneByZone[zoneId];
  const rawX = Number(raw.player.x);
  const rawZ = Number(raw.player.z);
  if (!Number.isFinite(rawX) || !Number.isFinite(rawZ)) {
    throw new Error('Invalid player coordinates in save');
  }

  const clampedX = Math.max(0, Math.min(plane.worldWidth, rawX));
  const clampedZ = Math.max(plane.zMin, Math.min(plane.zMax, rawZ));

  if (!Array.isArray(raw.party) || raw.party.length > 6) {
    throw new Error('Save party must be an array of 0..6 creatures');
  }

  const party = raw.party.map((c, idx) => validateCreatureInstance(c, `party[${idx}]`));

  if (!Array.isArray(raw.sanctuaryBox)) {
    throw new Error('Save sanctuaryBox must be an array');
  }
  const sanctuaryBox = raw.sanctuaryBox.map((c, idx) =>
    validateCreatureInstance(c, `sanctuaryBox[${idx}]`)
  );

  if (!isObject(raw.bag)) {
    throw new Error('Save bag must be an object');
  }
  const bag: BagState = {
    tulsi_balm: 0,
    nirmal_leaf: 0,
    pran_kosh: 0
  };
  for (const key of Object.keys(ITEMS_DATA) as ItemId[]) {
    const val = Number(raw.bag[key] ?? 0);
    if (!Number.isFinite(val) || val < 0) {
      throw new Error(`Invalid bag count for ${key}`);
    }
    bag[key] = Math.trunc(val);
  }

  if (!Array.isArray(raw.seenSpecies) || !Array.isArray(raw.caughtSpecies)) {
    throw new Error('Save seenSpecies and caughtSpecies must be arrays');
  }

  const seenSpecies: SpeciesId[] = [];
  for (const id of raw.seenSpecies) {
    if (typeof id !== 'string' || !SPECIES_DATA[id as SpeciesId]) {
      throw new Error(`Invalid speciesId "${String(id)}" in seenSpecies`);
    }
    if (!seenSpecies.includes(id as SpeciesId)) {
      seenSpecies.push(id as SpeciesId);
    }
  }

  const caughtSpecies: SpeciesId[] = [];
  for (const id of raw.caughtSpecies) {
    if (typeof id !== 'string' || !SPECIES_DATA[id as SpeciesId]) {
      throw new Error(`Invalid speciesId "${String(id)}" in caughtSpecies`);
    }
    if (!caughtSpecies.includes(id as SpeciesId)) {
      caughtSpecies.push(id as SpeciesId);
    }
  }

  if (!isObject(raw.storyFlags)) {
    throw new Error('Save storyFlags must be an object');
  }

  if (!isObject(raw.zoneMemory)) {
    throw new Error('Save zoneMemory must be an object');
  }

  const zoneMemory: Partial<Record<ZoneId, ZoneMemoryState>> = {};
  for (const [zKey, zVal] of Object.entries(raw.zoneMemory)) {
    if (!ZONES_DATA[zKey as ZoneId]) {
      throw new Error(`Unknown zoneId "${zKey}" in zoneMemory`);
    }
    if (!isObject(zVal) || !Array.isArray(zVal.brokenPropIds)) {
      throw new Error(`Invalid zoneMemory entry for "${zKey}"`);
    }
    zoneMemory[zKey as ZoneId] = {
      visited: Boolean(zVal.visited),
      brokenPropIds: zVal.brokenPropIds.filter((p): p is string => typeof p === 'string')
    };
  }

  return {
    saveVersion: 1,
    rngSeed: (Number(raw.rngSeed) || 0x5052414e) >>> 0,
    createdAt: Number(raw.createdAt) || Date.now(),
    updatedAt: Number(raw.updatedAt) || Date.now(),
    player: {
      zoneId,
      x: clampedX,
      z: clampedZ,
      facing: raw.player.facing === 'left' ? 'left' : 'right',
      moving: false,
      stepAccumulator: Math.max(0, Number(raw.player.stepAccumulator) || 0),
      cameraX: computeCameraX(Number(raw.player.cameraX) || 0, clampedX, zoneId)
    },
    party,
    sanctuaryBox,
    bag,
    seenSpecies,
    caughtSpecies,
    storyFlags: { ...(raw.storyFlags as GameState['storyFlags']) },
    zoneMemory
  };
}
