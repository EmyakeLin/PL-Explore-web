import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function readBase64(relPath) {
  return fs.readFileSync(path.join(rootDir, relPath)).toString('base64');
}

function readJsonDir(relDir, suffix) {
  const fullDir = path.join(rootDir, relDir);
  if (!fs.existsSync(fullDir)) return [];
  return fs
    .readdirSync(fullDir)
    .filter((f) => f.endsWith(suffix))
    .sort()
    .map((f) => ({
      filename: f,
      data: JSON.parse(fs.readFileSync(path.join(fullDir, f), 'utf8')),
    }));
}

async function main() {
  // 1. 打包全角色/全武器/3渲2渲染器前端脚本（单文件自包含 IIFE）
  const result = await esbuild.build({
    entryPoints: [path.join(rootDir, 'src/showcase/main.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: ['es2020'],
    minify: true,
    sourcemap: false,
  });

  const bundledJs = result.outputFiles[0].text;

  // 2. 收集全部既有角色与 8 把武器 GLB + 全部 VFX JSON + Action JSON
  const glbs = {
    '/models/character/character_raw.glb': readBase64('models/character/character_raw.glb'),
    '/models/weapons/one_handed_sword.glb': readBase64('models/weapons/one_handed_sword.glb'),
    '/models/weapons/ejector_katana.glb': readBase64('models/weapons/ejector_katana.glb'),
    '/models/weapons/scythe.glb': readBase64('models/weapons/scythe.glb'),
    '/models/weapons/gunblade.glb': readBase64('models/weapons/gunblade.glb'),
    '/models/weapons/greatsword.glb': readBase64('models/weapons/greatsword.glb'),
    '/models/weapons/rapier.glb': readBase64('models/weapons/rapier.glb'),
    '/models/weapons/pistol.glb': readBase64('models/weapons/pistol.glb'),
    '/models/weapons/longbow.glb': readBase64('models/weapons/longbow.glb'),
  };

  const vfxAssets = readJsonDir('assets/vfx', '.vfx.json').map((x) => x.data);

  const actions = [
    ...readJsonDir('assets/actions/one_handed_sword', '.action.json').map((x) => ({
      weaponKey: 'one_handed_sword',
      filename: x.filename,
      data: x.data,
    })),
    {
      weaponKey: 'ejector_katana',
      filename: 'katana_iaido_eject.action.json',
      data: JSON.parse(
        fs.readFileSync(
          path.join(rootDir, 'develop_skills/action-asset-protocol/examples/actions/katana_iaido_eject.action.json'),
          'utf8',
        ),
      ),
    },
    {
      weaponKey: 'scythe',
      filename: 'scythe_outer_reap.action.json',
      data: JSON.parse(
        fs.readFileSync(
          path.join(rootDir, 'develop_skills/action-asset-protocol/examples/actions/scythe_outer_reap.action.json'),
          'utf8',
        ),
      ),
    },
  ];

  const bundlePayload = JSON.stringify({ glbs, vfxAssets, actions });
  // 转义 </script> 防止内联脚本截断
  const safePayload = bundlePayload.replace(/<\/script/gi, '<\\/script');
  const safeAppJs = bundledJs.replace(/<\/script/gi, '<\\/script');

  const template = fs.readFileSync(path.join(rootDir, 'src/showcase/template.html'), 'utf8');
  const finalHtml = template
    .replace('<!--__SHOWCASE_BUNDLE_SCRIPT__-->', `<script>window.__SHOWCASE_BUNDLE__ = ${safePayload};</script>`)
    .replace('<!--__SHOWCASE_APP_SCRIPT__-->', `<script>${safeAppJs}</script>`);

  const outPath = path.join(rootDir, 'showcase.html');
  fs.writeFileSync(outPath, finalHtml, 'utf8');
  const sizeKb = (Buffer.byteLength(finalHtml, 'utf8') / 1024).toFixed(1);
  console.log(`Built self-contained 3D cel-shaded showcase: ${outPath} (${sizeKb} KB)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
