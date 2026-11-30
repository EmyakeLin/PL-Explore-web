/**
 * 共用游戏 3渲2 渲染器的 3D 动作查看器（默认展示单手剑有鞘 8 项高水准演出模组 + 慢放审帧）
 */

import {
  ALL_WEAPON_MOVESETS,
  CombatRenderer,
  getPhaseLabel,
  getTotalDuration,
  listWeaponCatalogEntries,
  type ActionAssetData,
  type CameraPresetKey,
  type KinematicMoveSpec,
  type RenderToggleOptions,
  type SocketDefinition,
  type VfxAssetData,
  type VfxAssetId,
  type VfxCueSlot,
} from '../render/index.js';
import { getWeaponPack, listWeaponPacks } from '../weapons/loader.js';

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

const PHASE_COLORS: Record<string, string> = {
  wind: '#f59e0b',
  slash: '#f97316',
  hold: '#fb7185',
  rec: '#64748b',
};

function init(): void {
  const stageWrap = document.getElementById('stageWrap')!;
  const moveStrip = document.getElementById('moveStrip')!;
  const phaseBar = document.getElementById('phaseBar')!;
  const scrubber = document.getElementById('scrubber') as HTMLInputElement;
  const phaseBadge = document.getElementById('phaseBadge')!;
  const subtitleBadge = document.getElementById('subtitleBadge')!;
  const timeReadout = document.getElementById('timeReadout')!;
  const modelStatusEl = document.getElementById('modelStatus')!;
  const weaponSelect = document.getElementById('weaponModelSelect') as HTMLSelectElement;
  const playBtn = document.getElementById('playBtn') as HTMLButtonElement;
  const speedSlider = document.getElementById('speedSlider') as HTMLInputElement;
  const speedReadout = document.getElementById('speedReadout')!;
  const slowMoToggle = document.getElementById('slowMoToggle') as HTMLButtonElement;
  const dropHint = document.getElementById('dropHint')!;

  const combatRenderer = new CombatRenderer(stageWrap);

  let activeMoveset: KinematicMoveSpec[] =
    getWeaponPack('one_handed_sword')?.moves ?? listWeaponPacks()[0]?.moves ?? [];
  let mode: 'kinematic' | 'json' = 'kinematic';
  let moveIdx = 0;
  let customAsset: ActionAssetData | null = null;
  let t = 0;
  let playing = true;
  let loop = true;
  let speed = 1.0;
  let savedNormalSpeed = 1.0;
  let holdSlowMo = false;
  let lastTs = performance.now();

  const renderOpts: RenderToggleOptions = {
    showTrail: true,
    showHitbox: false, // 默认干净 3渲2 演出画面，可随时一键叠开判定体
    showEcho: false,
    showWall: false,
  };

  function currentMove(): KinematicMoveSpec {
    return activeMoveset[moveIdx]!;
  }

  function currentDuration(): number {
    return mode === 'kinematic' ? currentMove().dur : customAsset ? getTotalDuration(customAsset) : 0.6;
  }

  function getEffectiveSpeed(): number {
    return holdSlowMo ? Math.min(speed, 0.1) : speed;
  }

  function setSpeed(next: number): void {
    speed = clamp(Math.round(next * 100) / 100, 0.02, 1.5);
    if (speed > 0.3) savedNormalSpeed = speed;
    speedSlider.value = String(speed);
    const eff = getEffectiveSpeed();
    speedReadout.textContent = holdSlowMo ? `${eff.toFixed(2)}x*` : `${eff.toFixed(2)}x`;
    slowMoToggle.classList.toggle('active', speed <= 0.25 || holdSlowMo);
    document.querySelectorAll<HTMLButtonElement>('.spd').forEach((b) => {
      b.classList.toggle('active', Math.abs(Number(b.dataset.spd) - speed) < 0.005);
    });
  }

  function setPlaying(v: boolean): void {
    playing = v;
    playBtn.textContent = v ? '暂停' : '播放';
    playBtn.classList.toggle('active', v);
  }

  function rebuildPhaseBar(): void {
    phaseBar.innerHTML = '';
    if (mode === 'kinematic') {
      const m = currentMove();
      for (const seg of m.segments) {
        const div = document.createElement('div');
        div.style.width = `${(seg.len / m.dur) * 100}%`;
        div.style.background = PHASE_COLORS[seg.key] ?? '#64748b';
        phaseBar.appendChild(div);
      }
      subtitleBadge.textContent = `${m.name} · ${m.subtitle}`;
    } else if (customAsset) {
      const p = customAsset.timeline.phases;
      const tot = getTotalDuration(customAsset);
      for (const [len, key] of [
        [p.startup, 'wind'],
        [p.active, 'slash'],
        [p.recovery, 'rec'],
      ] as const) {
        const div = document.createElement('div');
        div.style.width = `${(len / tot) * 100}%`;
        div.style.background = PHASE_COLORS[key]!;
        phaseBar.appendChild(div);
      }
      subtitleBadge.textContent = `[JSON] ${customAsset.displayName || customAsset.id}`;
    }
  }

  function updateStatusPills(): void {
    const st = combatRenderer.getModelStatus();
    const eff = getEffectiveSpeed();
    modelStatusEl.innerHTML = `
      <span class="pill ok">Three.js 3渲2</span>
      <span class="pill ok">${st.character}</span>
      <span class="pill ok">${st.weapon}</span>
      ${eff < 0.99 ? `<span class="pill warn">慢放 ${eff.toFixed(2)}x</span>` : ''}
    `;
  }

  // 底部招式一键切换条（随切换的武器包动态重建）
  let moveButtons: HTMLButtonElement[] = [];

  function rebuildMoveButtons(): void {
    moveStrip.innerHTML = '';
    moveButtons = activeMoveset.map((m, idx) => {
      const btn = document.createElement('button');
      btn.className = 'move-btn';
      btn.textContent = `${idx + 1}. ${m.name}`;
      btn.title = m.subtitle;
      btn.addEventListener('click', () => selectMove(idx));
      moveStrip.appendChild(btn);
      return btn;
    });
  }
  rebuildMoveButtons();

  function selectMove(idx: number): void {
    mode = 'kinematic';
    moveIdx = clamp(idx, 0, Math.max(0, activeMoveset.length - 1));
    t = 0;
    setPlaying(true);
    moveButtons.forEach((b, i) => b.classList.toggle('active', i === moveIdx));
    rebuildPhaseBar();
    updateStatusPills();
  }

  // 武器下拉（优先展示自包含武器包与目录内武器）
  for (const entry of listWeaponCatalogEntries()) {
    const opt = document.createElement('option');
    opt.value = entry.key;
    opt.textContent = entry.label;
    weaponSelect.appendChild(opt);
  }
  weaponSelect.value = 'one_handed_sword';
  weaponSelect.addEventListener('change', () => {
    const pack = getWeaponPack(weaponSelect.value);
    const nextMoves =
      pack && pack.moves.length > 0 ? pack.moves : ALL_WEAPON_MOVESETS[weaponSelect.value] ?? [];
    if (nextMoves.length > 0) {
      activeMoveset = nextMoves;
      rebuildMoveButtons();
      selectMove(0);
    }
    void combatRenderer.loadWeaponByKey(weaponSelect.value).then(updateStatusPills);
  });

  // 拖入 .glb / .json
  async function handleFile(file: File): Promise<void> {
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.glb')) {
      try {
        await combatRenderer.loadCustomGlbFile(file);
        weaponSelect.value = combatRenderer.getModelStatus().weaponKey;
        updateStatusPills();
      } catch (err) {
        alert(`GLB 解析失败: ${(err as Error).message}`);
      }
    } else if (lower.endsWith('.json')) {
      try {
        const parsed = JSON.parse(await file.text()) as Record<string, unknown>;
        if (Array.isArray(parsed.layers) && parsed.palette && typeof parsed.id === 'string') {
          combatRenderer.registerVfxAsset(parsed as unknown as VfxAssetData);
          subtitleBadge.textContent = `[VFX] 已热加载独立特效: ${String(parsed.displayName || parsed.id)}`;
        } else if (Array.isArray(parsed.sockets) && parsed.physics && !parsed.timeline) {
          combatRenderer.setCustomWeaponSockets(parsed.sockets as SocketDefinition[]);
          combatRenderer.setCustomWeaponVfxBindings(
            (parsed.vfxBindings as Record<VfxCueSlot, VfxAssetId> | undefined) ?? null,
          );
          subtitleBadge.textContent = `[Weapon] 已加载挂点与特效路由: ${String(parsed.displayName || parsed.id)}`;
        } else {
          customAsset = parsed as unknown as ActionAssetData;
          mode = 'json';
          t = 0;
          moveButtons.forEach((b) => b.classList.remove('active'));
          rebuildPhaseBar();
        }
      } catch (err) {
        alert(`JSON 解析失败: ${(err as Error).message}`);
      }
    }
  }

  (document.getElementById('actionFile') as HTMLInputElement).addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement;
    for (const f of Array.from(input.files ?? [])) void handleFile(f);
    input.value = '';
  });
  (document.getElementById('glbFile') as HTMLInputElement).addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement;
    for (const f of Array.from(input.files ?? [])) void handleFile(f);
    input.value = '';
  });
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropHint.classList.add('show');
  });
  window.addEventListener('dragleave', (e) => {
    if (e.relatedTarget === null) dropHint.classList.remove('show');
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dropHint.classList.remove('show');
    for (const f of Array.from(e.dataTransfer?.files ?? [])) void handleFile(f);
  });

  // 播放 / 慢放 / 视角 / 图层开关
  playBtn.addEventListener('click', () => setPlaying(!playing));
  document.getElementById('stepBackBtn')!.addEventListener('click', () => {
    setPlaying(false);
    t = clamp(t - 0.01, 0, currentDuration());
  });
  document.getElementById('stepFwdBtn')!.addEventListener('click', () => {
    setPlaying(false);
    t = clamp(t + 0.01, 0, currentDuration());
  });
  document.getElementById('loopBtn')!.addEventListener('click', (e) => {
    loop = !loop;
    (e.target as HTMLElement).classList.toggle('active', loop);
  });

  document.querySelectorAll<HTMLButtonElement>('.spd').forEach((btn) =>
    btn.addEventListener('click', () => {
      setSpeed(Number(btn.dataset.spd));
      updateStatusPills();
    }),
  );
  speedSlider.addEventListener('input', () => {
    setSpeed(Number(speedSlider.value));
    updateStatusPills();
  });
  slowMoToggle.addEventListener('click', () => {
    setSpeed(speed <= 0.25 ? savedNormalSpeed : 0.15);
    updateStatusPills();
  });

  document.querySelectorAll<HTMLButtonElement>('.cam-btn').forEach((btn) =>
    btn.addEventListener('click', () => {
      combatRenderer.setCameraPreset(btn.dataset.cam as CameraPresetKey);
      document.querySelectorAll('.cam-btn').forEach((b) => b.classList.toggle('active', b === btn));
    }),
  );

  document.getElementById('toggleTrail')!.addEventListener('click', (e) => {
    renderOpts.showTrail = !renderOpts.showTrail;
    (e.target as HTMLElement).classList.toggle('active', renderOpts.showTrail);
  });
  document.getElementById('toggleHitbox')!.addEventListener('click', (e) => {
    renderOpts.showHitbox = !renderOpts.showHitbox;
    (e.target as HTMLElement).classList.toggle('active', renderOpts.showHitbox);
  });
  document.getElementById('toggleEcho')!.addEventListener('click', (e) => {
    renderOpts.showEcho = !renderOpts.showEcho;
    (e.target as HTMLElement).classList.toggle('active', renderOpts.showEcho);
  });
  document.getElementById('toggleWall')!.addEventListener('click', (e) => {
    renderOpts.showWall = !renderOpts.showWall;
    (e.target as HTMLElement).classList.toggle('active', renderOpts.showWall);
  });

  scrubber.addEventListener('input', () => {
    setPlaying(false);
    t = (Number(scrubber.value) / 1000) * currentDuration();
  });

  window.addEventListener('resize', () => combatRenderer.resize());
  window.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).tagName === 'TEXTAREA') return;
    if (e.code === 'Space') {
      e.preventDefault();
      setPlaying(!playing);
    } else if (e.code === 'ArrowLeft') {
      setPlaying(false);
      t = clamp(t - 0.01, 0, currentDuration());
    } else if (e.code === 'ArrowRight') {
      setPlaying(false);
      t = clamp(t + 0.01, 0, currentDuration());
    } else if (e.code === 'KeyS') {
      setSpeed(speed <= 0.25 ? savedNormalSpeed : 0.15);
      updateStatusPills();
    } else if (e.code === 'BracketLeft' || e.code === 'Minus') {
      setSpeed(speed * 0.5);
      updateStatusPills();
    } else if (e.code === 'BracketRight' || e.code === 'Equal') {
      setSpeed(speed * 2);
      updateStatusPills();
    } else if (e.key === 'Shift' && !holdSlowMo) {
      holdSlowMo = true;
      setSpeed(speed);
      updateStatusPills();
    } else if (e.key >= '1' && e.key <= '9') {
      selectMove(Number(e.key) - 1);
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.key === 'Shift' && holdSlowMo) {
      holdSlowMo = false;
      setSpeed(speed);
      updateStatusPills();
    }
  });

  function tick(now: number): void {
    const dt = Math.min(0.05, (now - lastTs) / 1000);
    lastTs = now;
    const dur = currentDuration();
    if (playing) {
      t += dt * getEffectiveSpeed();
      if (t > dur) {
        if (loop) t = t % dur;
        else {
          t = dur;
          setPlaying(false);
        }
      }
      scrubber.value = String(Math.round((t / dur) * 1000));
    }

    if (mode === 'kinematic') {
      const frame = combatRenderer.renderKinematicMove(currentMove(), t, renderOpts);
      phaseBadge.textContent = frame.phase;
    } else if (customAsset) {
      combatRenderer.renderActionAsset(customAsset, t, renderOpts);
      phaseBadge.textContent = getPhaseLabel(customAsset, t);
    }

    timeReadout.textContent = `${t.toFixed(2)}s / ${dur.toFixed(2)}s`;
    requestAnimationFrame(tick);
  }

  selectMove(0);
  void Promise.all([
    combatRenderer.loadDefaultCharacter(),
    combatRenderer.loadWeaponByKey('one_handed_sword'),
  ]).then(updateStatusPills);

  requestAnimationFrame(tick);
}

init();
