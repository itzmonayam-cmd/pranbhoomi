import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const FORBIDDEN_SIM_TOKENS = [
  'window',
  'document',
  'HTMLCanvasElement',
  'indexedDB',
  'localStorage'
];

const FORBIDDEN_REGEX = new RegExp(`\\b(${FORBIDDEN_SIM_TOKENS.join('|')})\\b`);

function listFilesRecursive(dirPath) {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFilesRecursive(full));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

export function checkSimForbiddenTokens(simDir) {
  const errors = [];
  const files = listFilesRecursive(simDir).filter((f) =>
    /\.(ts|tsx|js|mjs|cjs)$/.test(f)
  );
  if (files.length === 0) {
    errors.push({
      code: 'EMPTY_SIM_DIR',
      message: `No source files found in ${simDir}`
    });
    return errors;
  }

  for (const filePath of files) {
    const text = fs.readFileSync(filePath, 'utf8');
    const lines = text.split(/\r?\n/);
    lines.forEach((line, idx) => {
      const match = FORBIDDEN_REGEX.exec(line);
      if (match) {
        errors.push({
          code: 'FORBIDDEN_BROWSER_TOKEN',
          message: `${path.relative(ROOT_DIR, filePath)}:${idx + 1} contains forbidden browser token "${match[1]}"`
        });
      }
    });
  }
  return errors;
}

export function validateDataPacks(packs) {
  const errors = [];
  const { gameSpec, typesPack, movesPack, speciesPack, itemsPack, zonesPack, storyPack } =
    packs;

  // 1. Validate gameSpec
  if (
    !gameSpec ||
    gameSpec.logicalWidth !== 1280 ||
    gameSpec.logicalHeight !== 720 ||
    !gameSpec.battle ||
    !gameSpec.overworld ||
    !gameSpec.depthPlaneByZone
  ) {
    errors.push({
      code: 'INVALID_GAME_SPEC',
      message: 'gameSpec.json missing required top-level specs'
    });
    return errors;
  }

  const allowedMultipliers = new Set([
    gameSpec.battle.typeSuper,
    gameSpec.battle.typeNeutral,
    gameSpec.battle.typeResist
  ]);

  // 2. Validate 8 elemental types & full balanced matrix
  const typeIds = Object.keys(typesPack?.types ?? {});
  if (typeIds.length !== 8) {
    errors.push({
      code: 'INVALID_TYPE_COUNT',
      message: `Expected 8 elemental types, found ${typeIds.length}`
    });
  }

  for (const attackerType of typeIds) {
    const def = typesPack.types[attackerType];
    if (!def.bengaliName || !def.color || !def.icon || !def.effectiveness) {
      errors.push({
        code: 'INCOMPLETE_TYPE_DEF',
        message: `Type "${attackerType}" missing bengaliName, color, icon, or effectiveness`
      });
      continue;
    }
    for (const defenderType of typeIds) {
      const val = def.effectiveness[defenderType];
      if (!allowedMultipliers.has(val)) {
        errors.push({
          code: 'INVALID_TYPE_MULTIPLIER',
          message: `Type effectiveness ${attackerType} -> ${defenderType} has invalid multiplier ${String(val)}`
        });
      }
    }
  }

  // 3. Validate 16 signature moves
  const moveIds = Object.keys(movesPack?.moves ?? {});
  if (moveIds.length !== 16) {
    errors.push({
      code: 'INVALID_MOVE_COUNT',
      message: `Expected 16 signature moves, found ${moveIds.length}`
    });
  }

  for (const moveId of moveIds) {
    const m = movesPack.moves[moveId];
    if (!typesPack.types[m.type]) {
      errors.push({
        code: 'BROKEN_TYPE_REFERENCE',
        message: `Move "${moveId}" references unknown type "${m.type}"`
      });
    }
    if (!['PHY', 'SPC', 'STA'].includes(m.category)) {
      errors.push({
        code: 'INVALID_MOVE_CATEGORY',
        message: `Move "${moveId}" has invalid category "${m.category}"`
      });
    }
    if (typeof m.pp !== 'number' || m.pp <= 0 || !m.vfxId) {
      errors.push({
        code: 'INVALID_MOVE_FIELDS',
        message: `Move "${moveId}" has invalid pp or missing vfxId`
      });
    }
  }

  // 4. Validate 7 Pranjib species
  const speciesIds = Object.keys(speciesPack?.species ?? {});
  if (speciesIds.length !== 7) {
    errors.push({
      code: 'INVALID_SPECIES_COUNT',
      message: `Expected 7 Pranjib species, found ${speciesIds.length}`
    });
  }

  for (const spId of speciesIds) {
    const sp = speciesPack.species[spId];
    if (!['left', 'right'].includes(sp.canonicalFacing)) {
      errors.push({
        code: 'INVALID_CANONICAL_FACING',
        message: `Species "${spId}" has invalid canonicalFacing "${sp.canonicalFacing}"`
      });
    }
    for (const t of sp.types ?? []) {
      if (!typesPack.types[t]) {
        errors.push({
          code: 'BROKEN_SPECIES_TYPE',
          message: `Species "${spId}" references unknown type "${t}"`
        });
      }
    }
    if (!Array.isArray(sp.moves) || sp.moves.length !== 4) {
      errors.push({
        code: 'INVALID_SPECIES_MOVES_LEN',
        message: `Species "${spId}" must have exactly 4 signature moves`
      });
    } else {
      for (const mId of sp.moves) {
        if (!movesPack.moves[mId]) {
          errors.push({
            code: 'BROKEN_MOVE_REFERENCE',
            message: `Species "${spId}" references unknown move "${mId}"`
          });
        }
      }
    }
  }

  // 5. Validate items
  const itemIds = Object.keys(itemsPack?.items ?? {});
  for (const reqItem of ['tulsi_balm', 'nirmal_leaf', 'pran_kosh']) {
    if (!itemIds.includes(reqItem)) {
      errors.push({
        code: 'MISSING_REQUIRED_ITEM',
        message: `items.json missing required item "${reqItem}"`
      });
    }
  }

  // 6. Validate zones & cross-references
  const zoneIds = Object.keys(zonesPack?.zones ?? {});
  if (zoneIds.length !== 3) {
    errors.push({
      code: 'INVALID_ZONE_COUNT',
      message: `Expected 3 zones, found ${zoneIds.length}`
    });
  }

  for (const zId of zoneIds) {
    const z = zonesPack.zones[zId];
    const plane = gameSpec.depthPlaneByZone[zId];
    if (!plane) {
      errors.push({
        code: 'MISSING_DEPTH_PLANE',
        message: `gameSpec.depthPlaneByZone missing zone "${zId}"`
      });
    } else if (
      z.worldWidth !== plane.worldWidth ||
      z.horizonY !== plane.horizonY ||
      z.zMin !== plane.zMin ||
      z.zMax !== plane.zMax
    ) {
      errors.push({
        code: 'DEPTH_PLANE_MISMATCH',
        message: `Zone "${zId}" dimensions do not match gameSpec.depthPlaneByZone`
      });
    }

    for (const exit of z.exits ?? []) {
      if (!zonesPack.zones[exit.targetZoneId]) {
        errors.push({
          code: 'BROKEN_EXIT_TARGET',
          message: `Exit "${exit.id}" in "${zId}" targets unknown zone "${exit.targetZoneId}"`
        });
      }
      if (exit.blockedMessageId && !storyPack?.dialogues?.[exit.blockedMessageId]) {
        errors.push({
          code: 'BROKEN_DIALOGUE_REF',
          message: `Exit "${exit.id}" references unknown dialogue "${exit.blockedMessageId}"`
        });
      }
    }

    for (const prop of z.props ?? []) {
      if (prop.loot && !itemsPack.items[prop.loot.itemId]) {
        errors.push({
          code: 'BROKEN_LOOT_ITEM',
          message: `Prop "${prop.id}" references unknown item "${prop.loot.itemId}"`
        });
      }
      if (prop.bossSpeciesId && !speciesPack.species[prop.bossSpeciesId]) {
        errors.push({
          code: 'BROKEN_BOSS_SPECIES',
          message: `Prop "${prop.id}" references unknown boss "${prop.bossSpeciesId}"`
        });
      }
      if (prop.storyDialogueId && !storyPack?.dialogues?.[prop.storyDialogueId]) {
        errors.push({
          code: 'BROKEN_DIALOGUE_REF',
          message: `Prop "${prop.id}" references unknown dialogue "${prop.storyDialogueId}"`
        });
      }
    }

    for (const patch of z.encounterPatches ?? []) {
      for (const row of patch.table ?? []) {
        if (!speciesPack.species[row.speciesId]) {
          errors.push({
            code: 'BROKEN_ENCOUNTER_SPECIES',
            message: `Encounter patch "${patch.id}" references unknown species "${row.speciesId}"`
          });
        }
      }
    }
  }

  return errors;
}

export function validateFreshSaveCleanliness(freshState) {
  const errors = [];
  if (!freshState || typeof freshState !== 'object') {
    errors.push({ code: 'DIRTY_FRESH_SAVE', message: 'Fresh save state is missing' });
    return errors;
  }
  if (Array.isArray(freshState.party) && freshState.party.length > 0) {
    errors.push({
      code: 'DIRTY_FRESH_SAVE',
      message: `Fresh save has non-empty party (${freshState.party.length})`
    });
  }
  if (Array.isArray(freshState.seenSpecies) && freshState.seenSpecies.length > 0) {
    errors.push({
      code: 'DIRTY_FRESH_SAVE',
      message: `Fresh save has pre-populated seenSpecies`
    });
  }
  if (Array.isArray(freshState.caughtSpecies) && freshState.caughtSpecies.length > 0) {
    errors.push({
      code: 'DIRTY_FRESH_SAVE',
      message: `Fresh save has pre-populated caughtSpecies`
    });
  }
  if (Object.keys(freshState.storyFlags ?? {}).length > 0) {
    errors.push({
      code: 'DIRTY_FRESH_SAVE',
      message: `Fresh save has pre-awarded storyFlags`
    });
  }
  if (Object.keys(freshState.zoneMemory ?? {}).length > 0) {
    errors.push({
      code: 'DIRTY_FRESH_SAVE',
      message: `Fresh save has pre-populated zoneMemory`
    });
  }
  for (const [itemKey, count] of Object.entries(freshState.bag ?? {})) {
    if (count !== 0) {
      errors.push({
        code: 'DIRTY_FRESH_SAVE',
        message: `Fresh save has pre-awarded bag item ${itemKey}=${count}`
      });
    }
  }
  return errors;
}

function loadLivePacks() {
  const readJson = (relPath) =>
    JSON.parse(fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8'));

  return {
    gameSpec: readJson('src/gameSpec.json'),
    typesPack: readJson('src/data/types.json'),
    movesPack: readJson('src/data/moves.json'),
    speciesPack: readJson('src/data/species.json'),
    itemsPack: readJson('src/data/items.json'),
    zonesPack: readJson('src/data/zones.json'),
    storyPack: readJson('src/data/story.json')
  };
}

function runProveBrokenSelfTest(packs) {
  console.log('[prove-broken] Running synthetic broken-invariant self-tests...');

  // 1. Forbidden browser token in temporary sim directory
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pranbhoomi-sim-check-'));
  try {
    fs.writeFileSync(
      path.join(tmpDir, 'badSim.ts'),
      'export const leak = () => localStorage.getItem("x") || window.innerWidth;\n',
      'utf8'
    );
    const tokenErrors = checkSimForbiddenTokens(tmpDir);
    if (!tokenErrors.some((e) => e.code === 'FORBIDDEN_BROWSER_TOKEN')) {
      throw new Error(
        'Self-test FAILED: Forbidden browser token detector did not reject window/localStorage!'
      );
    }
    console.log('  [OK] Forbidden browser token detector caught synthetic leak.');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 2. Broken effectiveness multiplier & broken move reference
  const mutatedPacks = structuredClone(packs);
  mutatedPacks.typesPack.types.Agni.effectiveness.Briksho = 2.0;
  mutatedPacks.speciesPack.species.agnipakhi.moves[0] = 'non_existent_move';
  const packErrors = validateDataPacks(mutatedPacks);
  if (
    !packErrors.some((e) => e.code === 'INVALID_TYPE_MULTIPLIER') ||
    !packErrors.some((e) => e.code === 'BROKEN_MOVE_REFERENCE')
  ) {
    throw new Error(
      'Self-test FAILED: Data pack validator did not reject mutated multiplier and broken move ref!'
    );
  }
  console.log(
    '  [OK] Data pack validator caught mutated effectiveness multiplier (2.0) and broken move reference.'
  );

  // 3. Dirty fresh-save invariant
  const dirtyFresh = {
    saveVersion: 1,
    party: [{ uid: 'hack' }],
    seenSpecies: ['agnipakhi'],
    caughtSpecies: [],
    storyFlags: { lalMatiSealRestored: true },
    zoneMemory: { taltoli_ghat: { visited: true, brokenPropIds: ['ghat_pot_1'] } },
    bag: { tulsi_balm: 5, nirmal_leaf: 0, pran_kosh: 0 }
  };
  const dirtyErrors = validateFreshSaveCleanliness(dirtyFresh);
  if (dirtyErrors.length < 4) {
    throw new Error(
      'Self-test FAILED: Fresh-save validator did not reject dirty initial save state!'
    );
  }
  console.log('  [OK] Fresh-save cleanliness detector caught synthetic dirty save state.');
}

function main() {
  const proveBroken = process.argv.includes('--prove-broken');
  const packs = loadLivePacks();

  if (proveBroken) {
    runProveBrokenSelfTest(packs);
  }

  const simDir = path.join(ROOT_DIR, 'src', 'sim');
  const tokenErrors = checkSimForbiddenTokens(simDir);
  const packErrors = validateDataPacks(packs);

  const allStaticErrors = [...tokenErrors, ...packErrors];
  if (allStaticErrors.length > 0) {
    console.error('Static checks FAILED:');
    for (const err of allStaticErrors) {
      console.error(`  - [${err.code}] ${err.message}`);
    }
    process.exit(1);
  }

  // Run tests/sim.test.ts and enforce < 1000 ms runtime
  const startNs = process.hrtime.bigint();
  const testOutput = execFileSync(
    process.execPath,
    ['--import', 'tsx', '--test', path.join(ROOT_DIR, 'tests', 'sim.test.ts')],
    {
      cwd: ROOT_DIR,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );
  const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1e6;

  process.stdout.write(testOutput);

  if (elapsedMs >= 1000) {
    console.error(
      `Performance budget FAILED: tests/sim.test.ts took ${elapsedMs.toFixed(1)} ms (budget < 1000 ms)`
    );
    process.exit(1);
  }

  console.log(
    `[PASS] Zero forbidden tokens in src/sim/, all data packs verified, and unit tests passed in ${elapsedMs.toFixed(1)} ms (< 1000 ms).`
  );
}

main();
