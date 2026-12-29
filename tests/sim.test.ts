import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateMoveDamage,
  canExecuteMove,
  chooseStarter,
  clampStatStage,
  computeCaptureProbability,
  computeEffectiveSpeed,
  createBattleState,
  createCreatureInstance,
  createFreshGameState,
  createMulberry32,
  createNeutralStages,
  executeBattleTurn,
  GAME_SPEC,
  getActiveZoneProps,
  getMoveEffectivenessPreview,
  getPropCollisionRadii,
  getStatStageMultiplier,
  getTypeEffectivenessMultiplier,
  hasAnyPp,
  interactInOverworld,
  isBossCaptureAllowed,
  MOVES_DATA,
  SPECIES_DATA,
  stepOverworld,
  swapPartyOrder,
  useBagItemOutOfBattle,
  ZONES_DATA
} from '../src/sim/index';
import {
  clearSave,
  exportSaveJson,
  importSaveJson,
  loadGame,
  saveGame
} from '../src/storage/saveStore';

test('Fresh save state is strictly clean with zero pre-awarded items, party, flags, or broken props', () => {
  const fresh = createFreshGameState(12345, 1700000000000);
  assert.equal(fresh.saveVersion, 1);
  assert.deepEqual(fresh.party, []);
  assert.deepEqual(fresh.sanctuaryBox, []);
  assert.deepEqual(fresh.seenSpecies, []);
  assert.deepEqual(fresh.caughtSpecies, []);
  assert.deepEqual(fresh.storyFlags, {});
  assert.deepEqual(fresh.zoneMemory, {});
  assert.deepEqual(fresh.bag, {
    tulsi_balm: 0,
    nirmal_leaf: 0,
    pran_kosh: 0
  });
  assert.equal(fresh.player.zoneId, 'taltoli_ghat');
});

test('Mulberry32 PRNG is 100% deterministic for identical seeds and diverges for different seeds', () => {
  const rngA = createMulberry32(0xdeadbeef);
  const rngB = createMulberry32(0xdeadbeef);
  const rngC = createMulberry32(0xcafebabe);

  const seqA = Array.from({ length: 12 }, () => rngA.next());
  const seqB = Array.from({ length: 12 }, () => rngB.next());
  const seqC = Array.from({ length: 12 }, () => rngC.next());

  assert.deepEqual(seqA, seqB);
  assert.notDeepEqual(seqA, seqC);
  assert.equal(rngA.getState(), rngB.getState());
});

test('Type effectiveness, dual-type product math, Smart Effectiveness preview, and STAB 1.2x work accurately', () => {
  // Single type checks
  assert.equal(getTypeEffectivenessMultiplier('Agni', ['Briksho']), 1.5);
  assert.equal(getTypeEffectivenessMultiplier('Agni', ['Nodi']), 0.65);
  assert.equal(getTypeEffectivenessMultiplier('Agni', ['Bidyut']), 1.0);

  // Dual-type checks: Briksho hits Both Mati (1.5) and Nodi (1.5) on Pankakachhop => 2.25x
  assert.equal(
    getTypeEffectivenessMultiplier('Briksho', SPECIES_DATA.pankakachhop.types),
    2.25
  );

  // Dual-type resist: Agni vs Mati (0.65) + Nodi (0.65) => 0.4225x
  assert.equal(
    getTypeEffectivenessMultiplier('Agni', SPECIES_DATA.pankakachhop.types),
    0.4225
  );

  // Smart Effectiveness preview requires target species to be seen or caught
  let state = createFreshGameState(42);
  assert.equal(
    getMoveEffectivenessPreview('sundarban_fang', 'pankakachhop', state),
    'unknown'
  );

  state = chooseStarter(state, 'baghshabok');
  const started = createBattleState(state, {
    enemySpeciesId: 'pankakachhop',
    seed: 99
  });
  state = started.state;
  assert.equal(
    getMoveEffectivenessPreview('sundarban_fang', 'pankakachhop', state),
    'super'
  );
  assert.equal(
    getMoveEffectivenessPreview('pradip_dive', 'pankakachhop', state),
    'resist'
  );
  assert.equal(
    getMoveEffectivenessPreview('mud_bastion', 'pankakachhop', state),
    'neutral'
  );

  // STAB 1.2x check: Agnipakhi (Agni/Batash) using Agni move vs non-STAB creature with identical ATK
  const agniAttacker = createCreatureInstance('agnipakhi', 5, 'a');
  const nonStabAttacker = createCreatureInstance('jonakipoka', 5, 'b');
  nonStabAttacker.stats.atk = agniAttacker.stats.atk;

  // Target with neutral 1.0x from Agni: Jonakipoka (Bidyut/Batash => 1.0 * 1.0 = 1.0)
  const target = createCreatureInstance('jonakipoka', 5, 't');
  const stages = createNeutralStages();

  const stabOut = calculateMoveDamage({
    attacker: agniAttacker,
    attackerStages: stages,
    defender: target,
    defenderStages: stages,
    move: MOVES_DATA.pradip_dive,
    surAwakened: false,
    isCrit: false,
    variance: 1.0
  });

  const nonStabOut = calculateMoveDamage({
    attacker: nonStabAttacker,
    attackerStages: stages,
    defender: target,
    defenderStages: stages,
    move: MOVES_DATA.pradip_dive,
    surAwakened: false,
    isCrit: false,
    variance: 1.0
  });

  assert.equal(stabOut.isStab, true);
  assert.equal(nonStabOut.isStab, false);
  assert.equal(stabOut.damage, Math.round(nonStabOut.damage * GAME_SPEC.battle.stabMultiplier));
});

test('PP decrement, 0-PP move guard, and Struggle fallback operate cleanly', () => {
  let state = chooseStarter(createFreshGameState(777), 'agnipakhi');
  let { battle } = createBattleState(state, {
    enemySpeciesId: 'pankakachhop',
    seed: 555
  });

  const initialPp = battle.playerParty[0].moves[0].currentPp;
  const res1 = executeBattleTurn(battle, state, { type: 'move', moveIndex: 0 });
  battle = res1.battle;
  state = res1.state;
  assert.equal(battle.playerParty[0].moves[0].currentPp, initialPp - 1);

  // Set move 0 to 0 PP while moves 1..3 still have PP => move 0 is guarded/blocked
  battle.playerParty[0].moves[0].currentPp = 0;
  assert.equal(canExecuteMove(battle.playerParty[0], 0), false);
  assert.equal(hasAnyPp(battle.playerParty[0]), true);

  const turnBeforeBlock = battle.turn;
  const blockedRes = executeBattleTurn(battle, state, { type: 'move', moveIndex: 0 });
  assert.equal(blockedRes.battle.turn, turnBeforeBlock);
  assert.equal(blockedRes.events.length, 0);

  // Exhaust ALL moves to 0 PP => triggers Desperate Surge (Struggle fallback)
  for (const slot of battle.playerParty[0].moves) {
    slot.currentPp = 0;
  }
  assert.equal(hasAnyPp(battle.playerParty[0]), false);
  const struggleRes = executeBattleTurn(battle, state, { type: 'move', moveIndex: 0 });
  const struggleUsed = struggleRes.events.find(
    (e) => e.type === 'move_used' && e.actor === 'player'
  );
  assert.ok(struggleUsed && struggleUsed.type === 'move_used');
  assert.equal(struggleUsed.isStruggle, true);
});

test('Stat stage clamping (-4..+4) and stage multipliers follow exact formulas', () => {
  assert.equal(clampStatStage(7), 4);
  assert.equal(clampStatStage(-9), -4);
  assert.equal(getStatStageMultiplier(0), 1.0);
  assert.equal(getStatStageMultiplier(2), 2.0);
  assert.equal(getStatStageMultiplier(4), 3.0);
  assert.equal(getStatStageMultiplier(-2), 0.5);
  assert.equal(getStatStageMultiplier(-4), 2 / 6);

  // Repeated Mud Bastion (+2 DEF) clamps cleanly at +4
  let state = chooseStarter(createFreshGameState(101), 'baghshabok');
  let { battle } = createBattleState(state, {
    enemySpeciesId: 'pankakachhop',
    seed: 202
  });

  // Move index 3 on baghshabok is mud_bastion (+2 DEF)
  for (let i = 0; i < 3; i++) {
    battle.playerParty[0].currentHp = battle.playerParty[0].maxHp;
    const step = executeBattleTurn(battle, state, { type: 'move', moveIndex: 3 });
    battle = step.battle;
    state = step.state;
  }
  assert.equal(battle.playerStages.def, 4);
});

test('Burn, Poison, SeverePoison escalating ticks, Paralyze, and MistDaze behave per spec', () => {
  // Burn: -20% PHY ATK (0.8x) and 1/12 max HP tick
  const burned = createCreatureInstance('baghshabok', 5, 'burn');
  const healthy = createCreatureInstance('baghshabok', 5, 'ok');
  burned.status = { type: 'Burn', turnsElapsed: 0 };
  const dummy = createCreatureInstance('jalshishu', 5, 'def');
  const stages = createNeutralStages();

  const healthyPhy = calculateMoveDamage({
    attacker: healthy,
    attackerStages: stages,
    defender: dummy,
    defenderStages: stages,
    move: MOVES_DATA.terracotta_slam,
    surAwakened: false,
    isCrit: false,
    variance: 1.0
  });
  const burnedPhy = calculateMoveDamage({
    attacker: burned,
    attackerStages: stages,
    defender: dummy,
    defenderStages: stages,
    move: MOVES_DATA.terracotta_slam,
    surAwakened: false,
    isCrit: false,
    variance: 1.0
  });
  assert.ok(burnedPhy.damage < healthyPhy.damage);

  // Paralyze: -35% SPD (0.65x)
  const para = createCreatureInstance('jonakipoka', 5, 'para');
  const baseSpd = computeEffectiveSpeed(para, stages);
  para.status = { type: 'Paralyze', turnsElapsed: 0 };
  assert.equal(computeEffectiveSpeed(para, stages), baseSpd * 0.65);

  // SeverePoison escalating ticks: 1/16, 2/16, 3/16 across consecutive turns
  let state = chooseStarter(createFreshGameState(333), 'jalshishu');
  let { battle } = createBattleState(state, {
    enemySpeciesId: 'pankakachhop',
    seed: 444
  });
  battle.enemy.maxHp = 160;
  battle.enemy.currentHp = 160;
  battle.enemy.status = { type: 'SeverePoison', turnsElapsed: 0 };

  const expectedTicks = [10, 20, 30];
  for (let i = 0; i < 3; i++) {
    battle.playerParty[0].currentHp = battle.playerParty[0].maxHp;
    // Use river_veil (index 2, 0 damage STA move) so only SeverePoison damages enemy
    const turnRes = executeBattleTurn(battle, state, { type: 'move', moveIndex: 2 });
    battle = turnRes.battle;
    state = turnRes.state;
    const tickEvt = turnRes.events.find(
      (e) => e.type === 'status_tick' && e.target === 'enemy'
    );
    assert.ok(tickEvt && tickEvt.type === 'status_tick');
    assert.equal(tickEvt.damage, expectedTicks[i]);
  }

  // Burn & Poison end-of-turn fractions (1/12 and 1/10) + MistDaze 3-turn expiry
  battle.enemy.maxHp = 120;
  battle.enemy.currentHp = 120;
  battle.enemy.status = { type: 'Burn', turnsElapsed: 0 };
  const burnTurn = executeBattleTurn(battle, state, { type: 'move', moveIndex: 2 });
  const burnTick = burnTurn.events.find(
    (e) => e.type === 'status_tick' && e.target === 'enemy'
  );
  assert.ok(burnTick && burnTick.type === 'status_tick');
  assert.equal(burnTick.damage, 10); // 120 / 12 = 10

  battle = burnTurn.battle;
  state = burnTurn.state;
  battle.enemy.maxHp = 120;
  battle.enemy.currentHp = 120;
  battle.enemy.status = { type: 'Poison', turnsElapsed: 0 };
  const psnTurn = executeBattleTurn(battle, state, { type: 'move', moveIndex: 2 });
  const psnTick = psnTurn.events.find(
    (e) => e.type === 'status_tick' && e.target === 'enemy'
  );
  assert.ok(psnTick && psnTick.type === 'status_tick');
  assert.equal(psnTick.damage, 12); // 120 / 10 = 12

  battle = psnTurn.battle;
  state = psnTurn.state;
  battle.playerParty[0].status = {
    type: 'MistDaze',
    turnsElapsed: 0,
    remainingTurns: 3
  };
  for (let i = 0; i < 3; i++) {
    battle.playerParty[0].moves[2].currentPp = 8;
    battle.playerParty[0].currentHp = battle.playerParty[0].maxHp;
    battle.enemy.currentHp = battle.enemy.maxHp;
    const mdTurn = executeBattleTurn(battle, state, { type: 'move', moveIndex: 2 });
    battle = mdTurn.battle;
    state = mdTurn.state;
  }
  assert.equal(battle.playerParty[0].status, null);
});

test('Sur Gauge fills on combat hits and Sur-Awaken empowers move by 1.35x then resets to 0', () => {
  let state = chooseStarter(createFreshGameState(808), 'agnipakhi');
  let { battle } = createBattleState(state, {
    enemySpeciesId: 'pankakachhop',
    seed: 909
  });

  assert.equal(battle.surGauge, 0);
  const res1 = executeBattleTurn(battle, state, { type: 'move', moveIndex: 0 });
  battle = res1.battle;
  state = res1.state;
  assert.ok(battle.surGauge > 0);

  // Fill Sur Gauge to 100 and toggle Sur-Awaken
  battle.surGauge = 100;
  battle.enemy.currentHp = battle.enemy.maxHp;
  const toggleRes = executeBattleTurn(battle, state, { type: 'toggle_sur_awaken' });
  battle = toggleRes.battle;
  assert.equal(battle.surAwakenArmed, true);

  // Compare calculateMoveDamage with and without Sur-Awaken
  const normalDmg = calculateMoveDamage({
    attacker: battle.playerParty[0],
    attackerStages: battle.playerStages,
    defender: battle.enemy,
    defenderStages: battle.enemyStages,
    move: MOVES_DATA.pradip_dive,
    surAwakened: false,
    isCrit: false,
    variance: 1.0
  });
  const awakenedDmg = calculateMoveDamage({
    attacker: battle.playerParty[0],
    attackerStages: battle.playerStages,
    defender: battle.enemy,
    defenderStages: battle.enemyStages,
    move: MOVES_DATA.pradip_dive,
    surAwakened: true,
    isCrit: false,
    variance: 1.0
  });
  assert.ok(awakenedDmg.damage > normalDmg.damage);

  const awakenTurn = executeBattleTurn(battle, state, { type: 'move', moveIndex: 0 });
  const awakenEvt = awakenTurn.events.find((e) => e.type === 'sur_awaken');
  assert.ok(awakenEvt && awakenEvt.type === 'sur_awaken');
  assert.equal(awakenEvt.multiplier, 1.35);

  // Player damage event reflects isSurAwakened and Sur resets prior to enemy counterattack
  const dmgEvt = awakenTurn.events.find(
    (e) => e.type === 'damage' && e.actor === 'player'
  );
  assert.ok(dmgEvt && dmgEvt.type === 'damage');
  assert.equal(dmgEvt.isSurAwakened, true);
  assert.equal(awakenTurn.battle.surAwakenArmed, false);
});

test('Pran-Kosh capture probability scales with low HP/status, handles sanctuary overflow, and enforces Boss <20% HP gate', () => {
  const fullWild = createCreatureInstance('jonakipoka', 5, 'w1');
  const lowStatusWild = createCreatureInstance('jonakipoka', 5, 'w2');
  lowStatusWild.currentHp = 12;
  lowStatusWild.status = { type: 'Paralyze', turnsElapsed: 1 };

  const fullProb = computeCaptureProbability(fullWild, false);
  const lowStatusProb = computeCaptureProbability(lowStatusWild, false);
  assert.ok(lowStatusProb > fullProb + 0.45);

  // Boss < 20% HP gate & Escape block
  let state = chooseStarter(createFreshGameState(2026), 'jalshishu');
  let { battle } = createBattleState(state, {
    enemySpeciesId: 'kalkumbhir',
    isBoss: true,
    enemyLevel: 8,
    seed: 1234
  });

  assert.equal(battle.canEscape, false);
  const escRes = executeBattleTurn(battle, state, { type: 'escape' });
  assert.equal(escRes.battle.outcome, 'ongoing');

  // At full HP (260 / 260), Boss capture is blocked and does NOT consume Pran-Kosh
  const initialKosh = state.bag.pran_kosh;
  assert.equal(isBossCaptureAllowed(battle.enemy, true), false);
  const blockedCatch = executeBattleTurn(battle, state, {
    type: 'item',
    itemId: 'pran_kosh'
  });
  const blockedEvt = blockedCatch.events.find((e) => e.type === 'capture_attempt');
  assert.ok(blockedEvt && blockedEvt.type === 'capture_attempt');
  assert.equal(blockedEvt.blockedByBossGate, true);
  assert.equal(blockedEvt.caught, false);
  assert.equal(blockedCatch.state.bag.pran_kosh, initialKosh);

  // Drop Boss HP below 20% (e.g. 30 / 260 = 11.5%) and fill party to 6 slots to verify both Boss purification AND Sanctuary overflow
  while (state.party.length < 6) {
    state.party.push(createCreatureInstance('jonakipoka', 5, `fill_${state.party.length}`));
  }
  const bossSetup = createBattleState(state, {
    enemySpeciesId: 'kalkumbhir',
    isBoss: true,
    enemyLevel: 8,
    seed: 7
  });
  battle = bossSetup.battle;
  state = bossSetup.state;
  battle.enemy.currentHp = 25; // < 52 (20% of 260)
  battle.enemy.status = { type: 'Paralyze', turnsElapsed: 1 };
  assert.equal(isBossCaptureAllowed(battle.enemy, true), true);

  const purifyRes = executeBattleTurn(battle, state, {
    type: 'item',
    itemId: 'pran_kosh'
  });
  const catchEvt = purifyRes.events.find((e) => e.type === 'capture_attempt');
  assert.ok(catchEvt && catchEvt.type === 'capture_attempt');
  assert.ok([1, 2, 3].includes(catchEvt.shakes));
  assert.equal(catchEvt.caught, true);
  assert.equal(catchEvt.sentToSanctuary, true);
  assert.equal(purifyRes.battle.outcome, 'captured');
  assert.equal(purifyRes.state.party.length, 6);
  assert.equal(purifyRes.state.sanctuaryBox.length, 1);
  assert.equal(purifyRes.state.sanctuaryBox[0].speciesId, 'kalkumbhir');
  assert.equal(purifyRes.state.storyFlags.lalMatiSealRestored, true);
  assert.equal(purifyRes.state.storyFlags.kalkumbhirPurified, true);
});

test('Elliptical solid prop collision + smooth Z-glide shoulder bevel + broken clay pot zoneMemory persistence', () => {
  // Check exact collision ellipse formula: rx = solidRadius - 14, rz = Math.round(solidRadius * 0.45) + 4
  const radii36 = getPropCollisionRadii(36);
  assert.equal(radii36.rx, 22);
  assert.equal(radii36.rz, Math.round(36 * 0.45) + 4);

  let state = chooseStarter(createFreshGameState(5150), 'agnipakhi');
  const pot = ZONES_DATA.taltoli_ghat.props.find((p) => p.id === 'ghat_pot_1')!;
  const { rx, rz } = getPropCollisionRadii(pot.solidRadius);

  // 1) Dead-center approach stops cleanly outside ellipse boundary (never penetrates inside rx)
  state = {
    ...state,
    player: {
      ...state.player,
      x: pot.x - rx - 4,
      z: pot.z
    }
  };
  const directStep = stepOverworld(state, { dx: 1, dz: 0 }, 0.05);
  const directNorm =
    Math.pow((directStep.state.player.x - pot.x) / rx, 2) +
    Math.pow((directStep.state.player.z - pot.z) / rz, 2);
  assert.ok(directNorm >= 0.999);

  // 2) Shoulder approach (offset in +Z within rz) smoothly glides outward in +Z around the prop
  state = {
    ...state,
    player: {
      ...state.player,
      x: pot.x - rx - 2,
      z: pot.z + 8
    }
  };
  let shoulderState = state;
  for (let i = 0; i < 12; i++) {
    shoulderState = stepOverworld(shoulderState, { dx: 1, dz: 0 }, 0.04).state;
  }
  assert.ok(shoulderState.player.z > pot.z + 8, 'Expected Z-glide shoulder bevel to nudge Z outward');
  assert.ok(shoulderState.player.x > pot.x, 'Expected player to glide past prop X');

  // 3) Break clay pot at Taltoli Ghat, transition East to Banshbon Trail, return West, and verify pot stays broken
  state = {
    ...state,
    player: {
      ...state.player,
      x: pot.x - 40,
      z: pot.z
    }
  };
  const balmsBefore = state.bag.tulsi_balm;
  const interactRes = interactInOverworld(state);
  assert.equal(interactRes.action.type, 'pot_broken');
  state = interactRes.state;
  assert.ok(state.bag.tulsi_balm > balmsBefore);
  assert.ok(
    !getActiveZoneProps(state, 'taltoli_ghat').some((p) => p.id === 'ghat_pot_1')
  );

  // Walk East across zone boundary into banshbon_trail
  state = {
    ...state,
    player: {
      ...state.player,
      x: 2150,
      z: 605
    }
  };
  const eastStep = stepOverworld(state, { dx: 1, dz: 0 }, 0.05);
  assert.deepEqual(eastStep.zoneChanged, {
    from: 'taltoli_ghat',
    to: 'banshbon_trail'
  });
  state = eastStep.state;
  assert.equal(state.player.zoneId, 'banshbon_trail');

  // Walk West back to taltoli_ghat
  state = {
    ...state,
    player: {
      ...state.player,
      x: 40,
      z: 605
    }
  };
  const westStep = stepOverworld(state, { dx: -1, dz: 0 }, 0.05);
  assert.deepEqual(westStep.zoneChanged, {
    from: 'banshbon_trail',
    to: 'taltoli_ghat'
  });
  state = westStep.state;
  assert.equal(state.player.zoneId, 'taltoli_ghat');
  assert.ok(state.zoneMemory.taltoli_ghat?.brokenPropIds.includes('ghat_pot_1'));
  assert.ok(
    !getActiveZoneProps(state, 'taltoli_ghat').some((p) => p.id === 'ghat_pot_1')
  );
});

test('Party swapping, field healing, IndexedDB persistence, and JSON save export/import validation work end-to-end', async () => {
  let state = chooseStarter(createFreshGameState(9001), 'agnipakhi');
  state = {
    ...state,
    party: [...state.party, createCreatureInstance('jonakipoka', 6, 'second')]
  };
  state.party[0].currentHp = 30;
  state.party[0].status = { type: 'Burn', turnsElapsed: 1 };

  const healedField = useBagItemOutOfBattle(state, 'tulsi_balm', 0);
  assert.equal(healedField.used, true);
  assert.equal(healedField.state.party[0].currentHp, 100);

  const curedField = useBagItemOutOfBattle(healedField.state, 'nirmal_leaf', 0);
  assert.equal(curedField.used, true);
  assert.equal(curedField.state.party[0].status, null);

  const swapped = swapPartyOrder(curedField.state, 0, 1);
  assert.equal(swapped.party[0].speciesId, 'jonakipoka');
  assert.equal(swapped.party[1].speciesId, 'agnipakhi');

  // IndexedDB round-trip
  await clearSave();
  assert.equal(await loadGame(), null);
  await saveGame(swapped);
  const loaded = await loadGame();
  assert.ok(loaded);
  assert.equal(loaded.party[0].speciesId, 'jonakipoka');
  assert.equal(loaded.storyFlags.starterChosen, 'agnipakhi');

  // JSON export/import round-trip + invalid payload rejection
  const exported = exportSaveJson(loaded);
  const imported = importSaveJson(exported);
  assert.deepEqual(imported.party.map((c) => c.speciesId), ['jonakipoka', 'agnipakhi']);

  assert.throws(() => importSaveJson('{not valid json'), /Invalid save JSON syntax/);
  assert.throws(
    () => importSaveJson(JSON.stringify({ ...imported, saveVersion: 99 })),
    /Unsupported saveVersion/
  );
  assert.throws(
    () =>
      importSaveJson(
        JSON.stringify({
          ...imported,
          seenSpecies: ['non_existent_creature']
        })
      ),
    /Invalid speciesId/
  );
});
