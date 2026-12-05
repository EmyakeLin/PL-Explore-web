import { createServer } from 'vite';

// Use the same asset transforms and weapon discovery as the playable arena.
const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' });
try {
  const { simulateArena } = await server.ssrLoadModule('/src/cli/simulate.ts');
  if (process.argv.includes('--fit')) {
    const { fitContinuationValue } = await server.ssrLoadModule('/src/cli/simulate.ts');
    const { writeFile } = await import('node:fs/promises');
    const fit = fitContinuationValue();
    console.log(fit);
    await writeFile(new URL('../src/arena/continuationValue.json', import.meta.url), JSON.stringify(fit, null, 2) + '\n');
  } else if (process.argv.includes('--level-duels')) {
    const { simulateLevelDuels } = await server.ssrLoadModule('/src/cli/simulate.ts');
    simulateLevelDuels();
  } else simulateArena();
} finally {
  await server.close();
}
