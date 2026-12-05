import { ArenaWorld, TacticalAIController, buildArchetypeForLevel, rest } from '../arena/index.js';
import { DEBUG_STAGE_PRESETS, DEFAULT_MATCH_PRESET, clonePresetWithPlayerWeapon } from '../game/matchPresets.js';

/** Reproduce sparring through the same controllers and clock as the playable arena. */
export function simulateLevelDuels(): void {
  const setups = [
    ['ejector_katana', 'one_handed_sword'], ['one_handed_sword', 'ejector_katana'],
    ['vector_duals', 'one_handed_sword'], ['one_handed_sword', 'one_handed_sword'],
  ] as const;
  for (const [hero, opponent] of setups) {
    const preset = clonePresetWithPlayerWeapon(DEFAULT_MATCH_PRESET, hero, {
      playerBuild: buildArchetypeForLevel('balanced_agent', 25), syncOpponentLevel: true,
    });
    const world = new ArenaWorld(preset.arenaRadius);
    try {
      for (const f of preset.fighters) {
        const player = f.controllerKind === 'player';
        world.spawnFighter({ ...f, gearTier: 1, weaponId: player ? hero : opponent }, player
          ? { kind: 'player', useInstinct: true, update: self => rest(self.yaw) } : new TacticalAIController());
      }
      let ticks = 1, firstWoundSec: number | undefined;
      let frame = world.step(1 / 60);
      while (frame.winnerTeam === null && ticks < 18000) {
        frame = world.step(1 / 60);
        ticks++;
        if (firstWoundSec === undefined && frame.fighters.some(f => f.hp < f.maxHp)) firstWoundSec = ticks / 60;
      }
      console.log(JSON.stringify({ hero, opponent, elapsedSec: ticks / 60, firstWoundSec, winner: frame.winnerTeam,
        hp: frame.fighters.map(f => f.hp), stats: frame.matchStats }));
    } finally { world.dispose(); }
  }
}

export function simulateArena(): void {
  const presets = [DEBUG_STAGE_PRESETS[0]!, DEBUG_STAGE_PRESETS.find(p => p.fighters.length >= 4)!].filter(Boolean);
  for (const preset of presets) {
    const world = new ArenaWorld(preset.arenaRadius);
    for (const fighter of preset.fighters) world.spawnFighter(fighter, new TacticalAIController());
    let frame = world.step(1 / 60);
    let ticks = 1;
    const echoes = new Set<number>();
    const times: number[] = [];
    while (frame.winnerTeam === null && frame.matchStats.elapsedSec < 60 && ticks < 18000) {
      const before = performance.now();
      frame = world.step(1 / 60);
      times.push(performance.now() - before);
      for (const echo of frame.echoFlashes) echoes.add(echo.id);
      ticks++;
    }
    while (frame.winnerTeam !== null && world.pendingEchoAnalysis) {
      frame = world.step(1 / 60);
      for (const echo of frame.echoFlashes) echoes.add(echo.id);
    }
    times.sort((a, b) => a - b);
    console.log(JSON.stringify({ match: preset.id, fighters: frame.fighters.length, ticks,
      gameTime: frame.matchStats.elapsedSec, winner: frame.winnerTeam, echoes: echoes.size,
      stepMsP95: times[Math.floor(times.length * .95)], maxStepMs: times.at(-1),
      hp: frame.fighters.map(f => [f.id, f.hp]) }));
    world.dispose();
  }
}

/** Split by whole fight so adjacent samples never straddle training and validation. */
export function fitContinuationValue() {
  const weights = [0, 0, 0, 0, 0];
  const rows: { x: number[]; y: number; test: boolean; weight: number }[] = [];
  const weapons = ['one_handed_sword', 'scythe', 'gunblade', 'ejector_katana'];
  let completed = 0;
  for (let seed = 1; seed <= 240; seed++) {
    const world = new ArenaWorld(8.4);
    const preset = DEBUG_STAGE_PRESETS.find(p => p.fighters.length === (seed % 3 ? 2 : 4))!;
    preset.fighters.forEach((f, i) => world.spawnFighter({ ...f, controllerKind: 'ai',
      weaponId: weapons[(seed + i + Math.floor(seed / (i + 2))) % weapons.length]!,
      level: 1 + ((seed * (i + 3)) % 25) }, new TacticalAIController()));
    const { samples, outcome } = world.sampleReferenceMatch(seed);
    if (outcome === null) continue;
    completed++;
    for (const x of samples) rows.push({ x, y: outcome, test: seed % 5 === 0, weight: 1 / samples.length });
  }
  const predict = (x: number[]) => 1 / (1 + Math.exp(-weights.reduce((v, w, i) => v + w * x[i]!, 0)));
  for (let epoch = 0; epoch < 240; epoch++) {
    const grad = weights.map(w => -0.0005 * w);
    let total = 0;
    for (const row of rows) if (!row.test) {
      const error = (row.y - predict(row.x)) * row.weight;
      for (let i = 0; i < weights.length; i++) grad[i]! += error * row.x[i]!;
      total += row.weight;
    }
    for (let i = 0; i < weights.length; i++) weights[i] = Math.max(0, weights[i]! + 1.5 * grad[i]! / total);
  }
  let error = 0, count = 0;
  for (const row of rows) if (row.test) {
    error += row.weight * (predict(row.x) - row.y) ** 2;
    count += row.weight;
  }
  if (!count || !weights.every(Number.isFinite)) throw new Error('No valid reference outcomes');
  return { weights, completedMatches: completed, validationMatches: Math.round(count), validationBrier: error / count };
}
