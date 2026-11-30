import { CELL, ExplorationFloor, STRATA } from '../src/game/exploration.ts';

const samples = Number(process.argv[2] ?? 500);
if (!Number.isSafeInteger(samples) || samples < 1) throw Error('样本数须为正整数');
for (const mode of ['world', 'hollow'])
  for (let n = 1; n <= STRATA.length; n++) {
    const population = [],
      sizes = [];
    let bridges = 0;
    for (let seed = 1; seed <= samples; seed++) {
      const floor = new ExplorationFloor(mode, n, seed);
      // Alternate depth-first and breadth-first walks; only step on currently formed thresholds.
      while (floor.frontiers.length) {
        const p = floor.frontiers[seed % 2 ? 0 : floor.frontiers.length - 1];
        floor.arrive(p.x * CELL, p.z * CELL);
      }
      while (floor.crossings.length) {
        const p = floor.crossings[0].a;
        floor.arrive(p.x * CELL, p.z * CELL);
      }
      population.push(floor.residents.length);
      sizes.push(floor.pieces.length);
      if (floor.pieces.some((p) => p.name === '连岸石桥')) bridges++;
    }
    population.sort((a, b) => a - b);
    const inBand = population.filter((v) => v >= 18 && v <= 35).length;
    console.log(
      JSON.stringify({
        mode,
        floor: n,
        samples,
        tiles: [Math.min(...sizes), Math.max(...sizes)],
        population: [population[0], population[Math.floor(samples / 2)], population.at(-1)],
        inBand,
        under18: population.filter((n) => n < 18).length,
        over40: population.filter((n) => n > 40).length,
        withBridge: bridges,
      }),
    );
  }
