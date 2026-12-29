import zonesPackJson from '../data/zones.json';
import storyPackJson from '../data/story.json';
import { createMulberry32 } from './prng';
import {
  cloneCreature,
  createCreatureInstance,
   formatStatusName,
  GAME_SPEC,
  healPartyFully,
  ITEMS_DATA,
  recordCaughtSpecies,
  SPECIES_DATA,
  ZONES_DATA
} from './battleSim';
import type {
  EncounterEntryDef,
  GameState,
  ItemId,
  NearbyInteractable,
  OverworldInteractResult,
  OverworldMoveInput,
  OverworldStepResult,
  StarterSpeciesId,
  StoryPack,
  ZoneDef,
  ZoneId,
  ZoneMemoryState,
  ZonePropDef
} from './types';

export const STORY_DATA = storyPackJson as unknown as StoryPack;

export const STARTER_SPECIES_IDS: readonly StarterSpeciesId[] = [
  'agnipakhi',
  'jalshishu',
  'baghshabok'
];

export function computeCameraX(
  currentCameraX: number,
  playerX: number,
  zoneId: ZoneId
): number {
  const plane = GAME_SPEC.depthPlaneByZone[zoneId];
  const halfW = GAME_SPEC.logicalWidth / 2;
  const deadzone = GAME_SPEC.cameraDeadzoneX;
  const maxCam = Math.max(0, plane.worldWidth - GAME_SPEC.logicalWidth);

  let nextCam = currentCameraX;
  const center = nextCam + halfW;
  if (playerX > center + deadzone) {
    nextCam = playerX - (halfW + deadzone);
  } else if (playerX < center - deadzone) {
    nextCam = playerX - (halfW - deadzone);
  }

  return Math.max(0, Math.min(maxCam, nextCam));
}

export function getDepthScaleForZ(z: number, zoneId: ZoneId): number {
  const plane = GAME_SPEC.depthPlaneByZone[zoneId];
  const span = Math.max(1, plane.zMax - plane.zMin);
  const t = Math.max(0, Math.min(1, (z - plane.zMin) / span));
  const minS = GAME_SPEC.overworld.depthScaleMin;
  const maxS = GAME_SPEC.overworld.depthScaleMax;
  return minS + t * (maxS - minS);
}

export function getPropCollisionRadii(solidRadius?: number): {
  rx: number;
  rz: number;
} {
  const r = solidRadius && solidRadius > 0 ? solidRadius : GAME_SPEC.overworld.solidRadiusDefault;
  return {
    rx: Math.max(10, r - 14),
    rz: Math.round(r * 0.45) + 4
  };
}

export function createFreshGameState(
  seed = 0x5052414e,
  timestamp = 1735440000000
): GameState {
  const startZone = (zonesPackJson.startingZoneId as ZoneId) ?? 'taltoli_ghat';
  const startPos = zonesPackJson.startingPosition ?? { x: 260, z: 605 };
  const initialCam = computeCameraX(0, startPos.x, startZone);

  return {
    saveVersion: 1,
    rngSeed: seed >>> 0,
    createdAt: timestamp,
    updatedAt: timestamp,
    player: {
      zoneId: startZone,
      x: startPos.x,
      z: startPos.z,
      facing: 'right',
      moving: false,
      stepAccumulator: 0,
      cameraX: initialCam
    },
    party: [],
    sanctuaryBox: [],
    bag: {
      tulsi_balm: 0,
      nirmal_leaf: 0,
      pran_kosh: 0
    },
    seenSpecies: [],
    caughtSpecies: [],
    storyFlags: {},
    zoneMemory: {}
  };
}

export function isPropBroken(
  state: Pick<GameState, 'zoneMemory'>,
  zoneId: ZoneId,
  propId: string
): boolean {
  const mem = state.zoneMemory[zoneId];
  if (!mem) return false;
  return mem.brokenPropIds.includes(propId);
}

export function getActiveZoneProps(
  state: Pick<GameState, 'zoneMemory'>,
  zoneId: ZoneId
): ZonePropDef[] {
  const zone: ZoneDef = ZONES_DATA[zoneId];
  if (!zone) return [];
  return zone.props.filter((prop) => !(prop.breakable && isPropBroken(state, zoneId, prop.id)));
}

export function findNearbyInteractable(state: GameState): NearbyInteractable | null {
  const zoneId = state.player.zoneId;
  const props = getActiveZoneProps(state, zoneId);
  let best: NearbyInteractable | null = null;

  for (const prop of props) {
    if (!prop.interactRadius || prop.interactRadius <= 0) continue;
    const dist = Math.hypot(state.player.x - prop.x, state.player.z - prop.z);
    if (dist <= prop.interactRadius) {
      let promptText = prop.promptText ?? '[E] Interact';
      if (prop.kind === 'mentor_shrine' && state.storyFlags.starterChosen) {
        promptText = prop.afterStarterPromptText ?? '[E] Lantern Shrine Heal';
      } else if (prop.kind === 'ward_stone' && state.storyFlags.lalMatiSealRestored) {
        promptText =
          prop.rematchPromptText ?? '[E] Resonate with Purified Ward-Stone (Rematch)';
      }

      if (!best || dist < best.distance) {
        best = {
          prop,
          promptText,
          distance: dist
        };
      }
    }
  }

  return best;
}

function ensureZoneMemory(
  zoneMemory: Partial<Record<ZoneId, ZoneMemoryState>>,
  zoneId: ZoneId
): Partial<Record<ZoneId, ZoneMemoryState>> {
  const existing = zoneMemory[zoneId];
  if (existing) {
    return {
      ...zoneMemory,
      [zoneId]: {
        visited: true,
        brokenPropIds: [...existing.brokenPropIds]
      }
    };
  }
  return {
    ...zoneMemory,
    [zoneId]: {
      visited: true,
      brokenPropIds: []
    }
  };
}

function pickWeightedEncounter(
  table: readonly EncounterEntryDef[],
  roll01: number
): EncounterEntryDef {
  const totalWeight = table.reduce((acc, item) => acc + item.weight, 0);
  let threshold = roll01 * totalWeight;
  for (const entry of table) {
    threshold -= entry.weight;
    if (threshold <= 0) {
      return entry;
    }
  }
  return table[table.length - 1];
}

export function stepOverworld(
  currentState: GameState,
  input: OverworldMoveInput,
  rawDt: number
): OverworldStepResult {
  const dt = Math.max(0, Math.min(rawDt, GAME_SPEC.maxDt));
  const zoneId = currentState.player.zoneId;
  const zone = ZONES_DATA[zoneId];
  const plane = GAME_SPEC.depthPlaneByZone[zoneId];

  let dx = input.dx;
  let dz = input.dz;
  const mag = Math.hypot(dx, dz);
  if (mag > 1) {
    dx /= mag;
    dz /= mag;
  }

  const isMoving = mag > 0.001 && dt > 0;
  const speed = GAME_SPEC.overworld.playerSpeed;
  const vx = dx * speed;
  const vz = dz * speed;

  let nextX = currentState.player.x + vx * dt;
  let nextZ = currentState.player.z + vz * dt;

  nextZ = Math.max(plane.zMin, Math.min(plane.zMax, nextZ));

  // Elliptical solid prop collision + smooth Z-glide shoulder bevel
  const activeProps = getActiveZoneProps(currentState, zoneId);
  for (const prop of activeProps) {
    if (!prop.solid) continue;
    const { rx, rz } = getPropCollisionRadii(prop.solidRadius);
    let relX = nextX - prop.x;
    let relZ = nextZ - prop.z;
    const ellipseVal = (relX * relX) / (rx * rx) + (relZ * relZ) / (rz * rz);

    if (ellipseVal < 1) {
      // Smooth Z-glide shoulder bevel when moving horizontally against upper/lower shoulder
      if (Math.abs(vx) > 1 && Math.abs(relZ) > 1.0 && Math.abs(relZ) < rz) {
        const glideSign = relZ >= 0 ? 1 : -1;
        const glideStep = glideSign * speed * 0.65 * dt;
        nextZ = Math.max(plane.zMin, Math.min(plane.zMax, nextZ + glideStep));
        relZ = nextZ - prop.z;
      }

      const ux = relX / rx;
      const uz = relZ / rz;
      const norm = Math.hypot(ux, uz);
      if (norm < 1) {
        if (norm < 1e-6) {
          const pushSign = vx >= 0 ? -1 : 1;
          nextX = prop.x + pushSign * rx;
        } else {
          nextX = prop.x + (ux / norm) * rx;
          nextZ = prop.z + (uz / norm) * rz;
        }
      }
    }
  }

  nextX = Math.max(0, Math.min(plane.worldWidth, nextX));
  nextZ = Math.max(plane.zMin, Math.min(plane.zMax, nextZ));

  let nextFacing = currentState.player.facing;
  if (dx > 0.01) nextFacing = 'right';
  else if (dx < -0.01) nextFacing = 'left';

  // Check zone exits
  let blockedExitMessageId: string | undefined;
  for (const exit of zone.exits) {
    const insideTrigger = nextX >= exit.triggerXMin && nextX <= exit.triggerXMax;
    const headingTowardExit =
      (exit.direction === 'east' && dx > 0) || (exit.direction === 'west' && dx < 0);

    if (insideTrigger && headingTowardExit) {
      if (exit.requiresStarter && !currentState.storyFlags.starterChosen) {
        blockedExitMessageId = exit.blockedMessageId ?? 'need_starter_before_trail';
        nextX =
          exit.direction === 'east'
            ? Math.min(nextX, exit.triggerXMin - 4)
            : Math.max(nextX, exit.triggerXMax + 4);
      } else {
        const destZoneId = exit.targetZoneId;
        const destPlane = GAME_SPEC.depthPlaneByZone[destZoneId];
        const destZ = Math.max(destPlane.zMin, Math.min(destPlane.zMax, exit.targetZ));
        const destCamX = computeCameraX(0, exit.targetX, destZoneId);
        let nextZoneMemory = ensureZoneMemory(currentState.zoneMemory, zoneId);
        nextZoneMemory = ensureZoneMemory(nextZoneMemory, destZoneId);

        const transitionedState: GameState = {
          ...currentState,
          updatedAt: currentState.updatedAt + 1,
          zoneMemory: nextZoneMemory,
          player: {
            zoneId: destZoneId,
            x: exit.targetX,
            z: destZ,
            facing: nextFacing,
            moving: isMoving,
            stepAccumulator: 0,
            cameraX: destCamX
          }
        };

        return {
          state: transitionedState,
          zoneChanged: { from: zoneId, to: destZoneId },
          nearbyInteractable: findNearbyInteractable(transitionedState)
        };
      }
    }
  }

  const distMoved = Math.hypot(
    nextX - currentState.player.x,
    nextZ - currentState.player.z
  );
  let nextStepAcc = currentState.player.stepAccumulator;
  let nextSeed = currentState.rngSeed;
  let triggeredEncounter: OverworldStepResult['triggeredEncounter'];

  const hasConsciousParty = currentState.party.some((c) => c.currentHp > 0);
  if (isMoving && distMoved > 0 && hasConsciousParty && zone.encounterPatches.length > 0) {
    const patch = zone.encounterPatches.find(
      (p) =>
        nextX >= p.xMin &&
        nextX <= p.xMax &&
        nextZ >= p.zMin &&
        nextZ <= p.zMax
    );

    if (patch) {
      nextStepAcc += distMoved;
      if (nextStepAcc >= patch.stepDistance) {
        nextStepAcc -= patch.stepDistance;
        const prng = createMulberry32(nextSeed);
        if (prng.chance(patch.encounterChance)) {
          const picked = pickWeightedEncounter(patch.table, prng.next());
          const level = prng.nextInt(picked.minLevel, picked.maxLevel);
          triggeredEncounter = {
            speciesId: picked.speciesId,
            level,
            isBoss: false,
            arenaBackdrop: zone.arena
          };
        }
        nextSeed = prng.getState();
      }
    }
  }

  const nextCamX = computeCameraX(currentState.player.cameraX, nextX, zoneId);
  const nextState: GameState = {
    ...currentState,
    rngSeed: nextSeed,
    player: {
      zoneId,
      x: nextX,
      z: nextZ,
      facing: nextFacing,
      moving: isMoving,
      stepAccumulator: nextStepAcc,
      cameraX: nextCamX
    }
  };

  return {
    state: nextState,
    blockedExitMessageId,
    triggeredEncounter,
    nearbyInteractable: findNearbyInteractable(nextState)
  };
}

export function chooseStarter(
  currentState: GameState,
  starterId: StarterSpeciesId
): GameState {
  if (!STARTER_SPECIES_IDS.includes(starterId)) {
    throw new Error(`Invalid starter species: ${starterId}`);
  }
  if (currentState.storyFlags.starterChosen) {
    return currentState;
  }

  const starter = createCreatureInstance(starterId, 5, 'starter');
  let nextState: GameState = {
    ...currentState,
    updatedAt: currentState.updatedAt + 1,
    party: [...currentState.party, starter],
    bag: {
      tulsi_balm: currentState.bag.tulsi_balm + 3,
      nirmal_leaf: currentState.bag.nirmal_leaf + 2,
      pran_kosh: currentState.bag.pran_kosh + 5
    },
    storyFlags: {
      ...currentState.storyFlags,
      mentorLetterRead: true,
      starterChosen: starterId
    }
  };

  nextState = recordCaughtSpecies(nextState, starterId);
  return nextState;
}

export function interactInOverworld(currentState: GameState): OverworldInteractResult {
  const nearby = findNearbyInteractable(currentState);
  if (!nearby) {
    return {
      state: currentState,
      action: { type: 'none' }
    };
  }

  const { prop } = nearby;
  const zoneId = currentState.player.zoneId;
  const zone = ZONES_DATA[zoneId];

  if (prop.kind === 'mentor_shrine') {
    if (!currentState.storyFlags.starterChosen) {
      const nextState: GameState = {
        ...currentState,
        updatedAt: currentState.updatedAt + 1,
        storyFlags: {
          ...currentState.storyFlags,
          mentorLetterRead: true
        }
      };
      return {
        state: nextState,
        action: {
          type: 'open_starter_modal',
          dialogueId: prop.storyDialogueId ?? 'mentor_letter',
          starters: [...STARTER_SPECIES_IDS]
        }
      };
    }

    const healedState: GameState = {
      ...currentState,
      updatedAt: currentState.updatedAt + 1,
      party: healPartyFully(currentState.party)
    };
    return {
      state: healedState,
      action: {
        type: 'lantern_healed',
        dialogueId: 'lantern_healed'
      }
    };
  }

  if (prop.kind === 'lantern_heal') {
    const healedState: GameState = {
      ...currentState,
      updatedAt: currentState.updatedAt + 1,
      party: healPartyFully(currentState.party)
    };
    return {
      state: healedState,
      action: {
        type: 'lantern_healed',
        dialogueId: 'lantern_healed'
      }
    };
  }

  if (prop.kind === 'clay_pot' && prop.breakable) {
    const lootItem: ItemId = prop.loot?.itemId ?? 'tulsi_balm';
    const lootQty = prop.loot?.quantity ?? 1;
    const nextZoneMem = ensureZoneMemory(currentState.zoneMemory, zoneId);
    const existingMem = nextZoneMem[zoneId]!;
    if (!existingMem.brokenPropIds.includes(prop.id)) {
      existingMem.brokenPropIds = [...existingMem.brokenPropIds, prop.id];
    }

    const nextState: GameState = {
      ...currentState,
      updatedAt: currentState.updatedAt + 1,
      zoneMemory: nextZoneMem,
      bag: {
        ...currentState.bag,
        [lootItem]: (currentState.bag[lootItem] ?? 0) + lootQty
      }
    };

    return {
      state: nextState,
      action: {
        type: 'pot_broken',
        propId: prop.id,
        itemId: lootItem,
        quantity: lootQty
      }
    };
  }

  if (prop.kind === 'ward_stone') {
    const isRematch = Boolean(currentState.storyFlags.lalMatiSealRestored);
    const dialogueId = isRematch
      ? (prop.rematchDialogueId ?? 'ward_stone_rematch')
      : (prop.storyDialogueId ?? 'ward_stone_confrontation');

    return {
      state: currentState,
      action: {
        type: 'start_boss_battle',
        dialogueId,
        speciesId: prop.bossSpeciesId ?? 'kalkumbhir',
        level: prop.bossLevel ?? 8,
        isRematch,
        arenaBackdrop: zone.arena
      }
    };
  }

  return {
    state: currentState,
    action: { type: 'none' }
  };
}

export function swapPartyOrder(
  currentState: GameState,
  indexA: number,
  indexB: number
): GameState {
  if (
    indexA === indexB ||
    indexA < 0 ||
    indexB < 0 ||
    indexA >= currentState.party.length ||
    indexB >= currentState.party.length
  ) {
    return currentState;
  }

  const nextParty = currentState.party.map((c) => cloneCreature(c));
  const temp = nextParty[indexA];
  nextParty[indexA] = nextParty[indexB];
  nextParty[indexB] = temp;

  return {
    ...currentState,
    updatedAt: currentState.updatedAt + 1,
    party: nextParty
  };
}

export interface FieldItemUseResult {
  state: GameState;
  used: boolean;
  message: string;
}

export function useBagItemOutOfBattle(
  currentState: GameState,
  itemId: ItemId,
  partyIndex: number
): FieldItemUseResult {
  const itemDef = ITEMS_DATA[itemId];
  const qty = currentState.bag[itemId] ?? 0;
  const target = currentState.party[partyIndex];

  if (!itemDef || !itemDef.usableInOverworld) {
    return {
      state: currentState,
      used: false,
      message: 'That item cannot be used outside battle.'
    };
  }

  if (qty <= 0) {
    return {
      state: currentState,
      used: false,
      message: `No ${itemDef.name} remaining in your Thole.`
    };
  }

  if (!target) {
    return {
      state: currentState,
      used: false,
      message: 'Invalid party slot.'
    };
  }

  const nextParty = currentState.party.map((c) => cloneCreature(c));
  const recipient = nextParty[partyIndex];
  const speciesName = SPECIES_DATA[recipient.speciesId].name;

  if (itemDef.healAmount > 0) {
    if (recipient.currentHp >= recipient.maxHp) {
      return {
        state: currentState,
        used: false,
        message: `${speciesName} is already at full HP.`
      };
    }
    const healed = Math.min(recipient.maxHp - recipient.currentHp, itemDef.healAmount);
    recipient.currentHp += healed;
    return {
      state: {
        ...currentState,
        updatedAt: currentState.updatedAt + 1,
        party: nextParty,
        bag: {
          ...currentState.bag,
          [itemId]: qty - 1
        }
      },
      used: true,
      message: `Restored ${healed} HP to ${speciesName} with ${itemDef.name}!`
    };
  }

  if (itemDef.curesStatus) {
    if (!recipient.status) {
      return {
        state: currentState,
        used: false,
        message: `${speciesName} has no status ailment.`
      };
    }
    const prev = recipient.status.type;
    recipient.status = null;
    return {
      state: {
        ...currentState,
        updatedAt: currentState.updatedAt + 1,
        party: nextParty,
        bag: {
          ...currentState.bag,
          [itemId]: qty - 1
        }
      },
      used: true,
      message: `Cured ${speciesName}'s ${formatStatusName(prev)} with ${itemDef.name}!`
    };
  }

  return {
    state: currentState,
    used: false,
    message: 'Item had no effect.'
  };
}
