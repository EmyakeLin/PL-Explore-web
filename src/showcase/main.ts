/**
 * 《光点计划：八角笼》全角色与全武器 3渲2 集成检视器入口
 *
 * 严格复用项目共用 Three.js 3渲2 渲染核心（CombatRenderer / celMaterial / VfxSystem / HitboxVisualizer），
 * 并在单页 HTML 中完整集成全部既有角色模板、8 把武器实模与招式演出。
 */

import {
  CombatRenderer,
  CHARACTER_MODEL_URL,
  getPhaseLabel,
  getTotalDuration,
  type ActionAssetData,
  type CameraPresetKey,
  type KinematicMoveSpec,
  type RenderToggleOptions,
  type SocketDefinition,
  type VfxAssetData,
  type VfxAssetId,
  type VfxCueSlot,
} from '../render/index.js';
import {
  ARENA_BODY_TINTS,
  CHARACTER_SHOWCASE_ENTRIES,
  WEAPON_SHOWCASE_ENTRIES,
  type CharacterShowcaseEntry,
  type WeaponShowcaseEntry,
} from './catalog.js';

interface EmbeddedActionItem {
  weaponKey: string;
  filename: string;
  data: ActionAssetData;
}

interface ShowcaseBundleGlobal {
  glbs?: Record<string, string>;
  vfxAssets?: VfxAssetData[];
  actions?: EmbeddedActionItem[];
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

const PHASE_COLORS: Record<string, string> = {
  wind: '#f59e0b',
  slash: '#f97316',
  hold: '#fb7185',
  rec: '#64748b',
};

function decodeBase64ToArrayBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function init(): void {
  const bundle = (window as unknown as { __SHOWCASE_BUNDLE__?: ShowcaseBundleGlobal }).__SHOWCASE_BUNDLE__;

  const stageWrap = document.getElementById('stageWrap')!;
  const charSelect = document.getElementById('charSelect') as HTMLSelectElement;
  const weaponSelect = document.getElementById('weaponSelect') as HTMLSelectElement;
  const syncWeaponBtn = document.getElementById('syncWeaponBtn') as HTMLButtonElement;
  const linkCharWeaponChk = document.getElementById('linkCharWeapon') as HTMLInputElement;
  const togglePanelBtn = document.getElementById('togglePanelBtn') as HTMLButtonElement;
  const sidePanel = document.getElementById('sidePanel')!;
  const tabCharBtn = document.getElementById('tabCharBtn') as HTMLButtonElement;
  const tabWeaponBtn = document.getElementById('tabWeaponBtn') as HTMLButtonElement;
  const charPanelBody = document.getElementById('charPanelBody')!;
  const weaponPanelBody = document.getElementById('weaponPanelBody')!;

  const moveStrip = document.getElementById('moveStrip')!;
  const phaseBar = document.getElementById('phaseBar')!;
  const scrubber = document.getElementById('scrubber') as HTMLInputElement;
  const phaseBadge = document.getElementById('phaseBadge')!;
  const subtitleBadge = document.getElementById('subtitleBadge')!;
  const timeReadout = document.getElementById('timeReadout')!;
  const modelStatusEl = document.getElementById('modelStatus')!;
  const playBtn = document.getElementById('playBtn') as HTMLButtonElement;
  const speedSlider = document.getElementById('speedSlider') as HTMLInputElement;
  const speedReadout = document.getElementById('speedReadout')!;
  const slowMoToggle = document.getElementById('slowMoToggle') as HTMLButtonElement;
  const dropHint = document.getElementById('dropHint')!;

  const combatRenderer = new CombatRenderer(stageWrap);

  // 注册内嵌 GLB 与独立 VFX 资产（支持离线 file:// 直接打开运行）
  if (bundle?.glbs) {
    for (const [urlKey, b64] of Object.entries(bundle.glbs)) {
      combatRenderer.models.registerEmbeddedGlb(urlKey, decodeBase64ToArrayBuffer(b64));
    }
  }
  if (bundle?.vfxAssets) {
    for (const vfx of bundle.vfxAssets) {
      combatRenderer.registerVfxAsset(vfx);
    }
  }
  const embeddedActions: EmbeddedActionItem[] = bundle?.actions ?? [];

  let activeChar: CharacterShowcaseEntry = CHARACTER_SHOWCASE_ENTRIES[0]!;
  let activeWeapon: WeaponShowcaseEntry = WEAPON_SHOWCASE_ENTRIES[0]!;
  let activeTintHex: string = activeChar.defaultTintHex;
  let activeMoveset: KinematicMoveSpec[] = activeWeapon.moves;
  let mode: 'kinematic' | 'json' = 'kinematic';
  let moveIdx = 0;
  let customAsset: ActionAssetData | null = null;
  let t = 0;
  let playing = true;
  let loop = true;
  let speed = 1.0;
  let savedNormalSpeed = 1.0;
  let holdSlowMo = false;
  let floorTheme: 'dark' | 'ivory' = 'dark';
  let lastTs = performance.now();

  const renderOpts: RenderToggleOptions = {
    showTrail: true,
    showHitbox: false,
    showEcho: false,
    showWall: false,
    showCharacter: true,
    showWeapon: true,
  };

  function currentMove(): KinematicMoveSpec {
    return activeMoveset[moveIdx] ?? activeMoveset[0]!;
  }

  function currentDuration(): number {
    return mode === 'kinematic'
      ? currentMove()?.dur ?? 1.0
      : customAsset
        ? getTotalDuration(customAsset)
        : 0.6;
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
      <span class="pill ok">${escapeHtml(activeChar.title)} (${escapeHtml(st.character)})</span>
      <span class="pill ok" style="border-color:${activeWeapon.accentHex};color:${activeWeapon.accentHex}">${escapeHtml(activeWeapon.displayName)}</span>
      ${eff < 0.99 ? `<span class="pill warn">慢放 ${eff.toFixed(2)}x</span>` : ''}
    `;
  }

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

    const jsonItems = embeddedActions.filter((a) => a.weaponKey === activeWeapon.key);
    for (const item of jsonItems) {
      const btn = document.createElement('button');
      btn.className = 'move-btn json-btn';
      btn.textContent = `[JSON] ${item.data.displayName || item.data.id}`;
      btn.title = `${item.filename} (${item.data.protocolVersion})`;
      btn.addEventListener('click', () => {
        customAsset = item.data;
        mode = 'json';
        t = 0;
        setPlaying(true);
        moveStrip.querySelectorAll('.move-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        rebuildPhaseBar();
      });
      moveStrip.appendChild(btn);
    }
  }

  function selectMove(idx: number): void {
    mode = 'kinematic';
    moveIdx = clamp(idx, 0, Math.max(0, activeMoveset.length - 1));
    t = 0;
    setPlaying(true);
    moveStrip.querySelectorAll('.move-btn').forEach((b) => b.classList.remove('active'));
    moveButtons[moveIdx]?.classList.add('active');
    rebuildPhaseBar();
    updateStatusPills();
  }

  function renderCharacterInspector(): void {
    const c = activeChar;
    const attrs = c.config.attributes;
    const d = c.derived;
    const def = c.config.defense;
    const attrRows: Array<[string, number, string]> = [
      ['力量 STR', attrs.strength, '#f97316'],
      ['敏捷 AGI', attrs.agility, '#38bdf8'],
      ['体质 CON', attrs.constitution, '#34d399'],
      ['智力 INT', attrs.intelligence, '#a78bfa'],
      ['感知 PER', attrs.perception, '#22d3ee'],
      ['魅力 CHA', attrs.charisma, '#f472b6'],
      ['形态韧性 FRM', attrs.formResilience, '#fbbf24'],
    ];

    const resActions = c.config.resonance.actions;
    const trump = c.config.resonance.nonRelicTrump;

    charPanelBody.innerHTML = `
      <div class="card">
        <div class="card-head">
          <div>
            <div class="card-title">${escapeHtml(c.title)}</div>
            <div class="card-sub">${escapeHtml(c.roleTag)} · 本命兵器: ${escapeHtml(
              WEAPON_SHOWCASE_ENTRIES.find((w) => w.key === c.signatureWeaponKey)?.displayName ?? c.signatureWeaponKey,
            )}</div>
          </div>
          <span class="tag" style="border-color:${c.accentHex};color:${c.accentHex}">${def?.isBoss ? 'BOSS' : c.config.team === 'A' ? '蓝方' : '红方'}</span>
        </div>
        <p class="desc">${escapeHtml(c.summary)}</p>
      </div>

      <div class="card">
        <div class="section-title">角色模型 & 躯干涂装 (character_raw.glb)</div>
        <div class="kv-grid">
          <div><span>模型结构</span><b>Body (32边圆锥) + Head + 双眼</b></div>
          <div><span>基准高度</span><b>1.72m (头半径 0.35m)</b></div>
        </div>
        <div class="tint-row" id="tintSwatches">
          ${ARENA_BODY_TINTS.map(
            (tp) => `<button class="swatch ${tp.hex.toLowerCase() === activeTintHex.toLowerCase() ? 'active' : ''}"
              data-hex="${tp.hex}" title="${escapeHtml(tp.name)} (${tp.hex})" style="background:${tp.hex}"></button>`,
          ).join('')}
          <label class="color-pick" title="自定义躯干涂装">
            <input type="color" id="customTintInput" value="${escapeHtml(activeTintHex)}" />
            <span>自选</span>
          </label>
        </div>
      </div>

      <div class="card">
        <div class="section-title">七维基础属性 (满值参考 20)</div>
        <div class="stat-bars">
          ${attrRows
            .map(
              ([label, val, col]) => `
            <div class="bar-row">
              <span class="bar-lbl">${label}</span>
              <div class="bar-track"><div class="bar-fill" style="width:${clamp((val / 20) * 100, 0, 100)}%;background:${col}"></div></div>
              <span class="bar-val">${val}</span>
            </div>`,
            )
            .join('')}
        </div>
      </div>

      <div class="card">
        <div class="section-title">引擎实时派生系数</div>
        <div class="kv-grid">
          <div><span>冲击倍率</span><b>${d.impulseMult}x</b></div>
          <div><span>先机/攻速</span><b>${d.speedMult}x</b></div>
          <div><span>步法移速</span><b>${d.moveSpeed} m/s</b></div>
          <div><span>意图链记忆</span><b>${d.intentMemorySeconds}s / ${d.maxIntentNodes} 节点</b></div>
          <div><span>精神力上限</span><b>${d.maxSpirit}</b></div>
          <div><span>形态完整度</span><b>${d.maxFormIntegrity}</b></div>
          <div><span>识破感知</span><b>${Math.round(d.perceptionAccuracy * 100)}%</b></div>
          <div><span>虚招威慑</span><b>${d.feintPotency}x</b></div>
        </div>
      </div>

      <div class="card">
        <div class="section-title">共鸣体系与防线配置</div>
        <div class="desc" style="margin-bottom:6px;color:#cbd5e1">${escapeHtml(c.resonanceSystemLabel)}</div>
        ${
          c.config.resonance.specialtyDescription
            ? `<div class="desc" style="margin-bottom:6px">${escapeHtml(c.config.resonance.specialtyDescription)}</div>`
            : ''
        }
        ${
          def
            ? `<div class="kv-grid" style="margin-bottom:6px">
                <div><span>生命值 HP</span><b>${def.maxHp ?? '-'}</b></div>
                <div><span>偏转护盾</span><b>${def.shieldMax ?? '-'}</b></div>
                <div><span>物理护甲</span><b>${def.armorIntegrity ?? '-'}</b></div>
                <div><span>战术喘息</span><b>${def.healCharges ?? 2} 次</b></div>
              </div>`
            : ''
        }
        <div class="chip-list">
          ${resActions.map((a) => `<span class="chip">${escapeHtml(a.name)}</span>`).join('')}
          ${trump ? `<span class="chip trump">杀手锏 · ${escapeHtml(trump.name)}</span>` : ''}
        </div>
      </div>
    `;

    charPanelBody.querySelectorAll<HTMLButtonElement>('.swatch').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTintHex = btn.dataset.hex!;
        combatRenderer.setCharacterBodyTint(activeTintHex);
        renderCharacterInspector();
        updateStatusPills();
      });
    });
    const picker = charPanelBody.querySelector<HTMLInputElement>('#customTintInput');
    picker?.addEventListener('input', () => {
      activeTintHex = picker.value;
      combatRenderer.setCharacterBodyTint(activeTintHex);
      charPanelBody.querySelectorAll('.swatch').forEach((b) => b.classList.remove('active'));
    });
  }

  function renderWeaponInspector(): void {
    const w = activeWeapon;
    const eng = w.engineDef;
    const sw = eng.sweetSpot;
    const cat = w.catalog;
    const vfxEntries = Object.entries(cat.vfxBindings ?? {});
    const jsonItems = embeddedActions.filter((a) => a.weaponKey === w.key);

    weaponPanelBody.innerHTML = `
      <div class="card">
        <div class="card-head">
          <div>
            <div class="card-title">${escapeHtml(w.displayName)}</div>
            <div class="card-sub">Key: ${escapeHtml(w.key)} · 类别: ${escapeHtml(eng.category.toUpperCase())}</div>
          </div>
          <span class="tag" style="border-color:${w.accentHex};color:${w.accentHex}">${cat.hasSheathNode ? '双持/独立鞘' : '单体兵器'}</span>
        </div>
        <p class="desc">${escapeHtml(eng.description)}</p>
      </div>

      <div class="card">
        <div class="section-title">GLB 实模规格与节点拓扑</div>
        <div class="kv-grid">
          <div><span>模型节点</span><b>${escapeHtml(w.nodesSummary)}</b></div>
          <div><span>轴向对齐</span><b>${cat.align} → +Z 前向</b></div>
          <div style="grid-column:span 2"><span>实测尺寸</span><b>${escapeHtml(w.dimensionsSummary)}</b></div>
        </div>
        <div class="section-title" style="margin-top:8px">声明挂点 (Sockets)</div>
        <div class="chip-list">
          ${cat.sockets
            .map(
              (s) =>
                `<span class="chip">${escapeHtml(s.name)} (${escapeHtml(s.parent)}: ${s.localOffset.map((n) => n.toFixed(2)).join(', ')})</span>`,
            )
            .join('')}
        </div>
      </div>

      <div class="card">
        <div class="section-title">战斗数学与连续甜点区曲线</div>
        <div class="kv-grid">
          <div><span>武器重量</span><b>${eng.weight}</b></div>
          <div><span>力量门槛</span><b>${eng.requiredStrength}</b></div>
          <div><span>理想甜点区</span><b>${sw.idealMin}m ~ ${sw.idealMax}m</b></div>
          <div><span>甜点/内圈倍率</span><b>${sw.sweetBonus}x / ${sw.innerEfficiency}x</b></div>
          <div><span>初始姿态</span><b>${escapeHtml(eng.initialStance)}</b></div>
          <div><span>弹药上限</span><b>${eng.maxAmmo > 0 ? `${eng.maxAmmo} 发` : '冷兵器'}</b></div>
        </div>
      </div>

      <div class="card">
        <div class="section-title">核心逻辑招式表 (${eng.actions.length} 招)</div>
        <div class="move-mini-list">
          ${eng.actions
            .map(
              (a) => `<div class="move-mini">
                <span><b>${escapeHtml(a.name)}</b> <small>(${escapeHtml(a.delivery)})</small></span>
                <span>射程 ${a.dynamics.reach}m · 冲量 ${a.dynamics.impulse}</span>
              </div>`,
            )
            .join('')}
        </div>
      </div>

      ${
        vfxEntries.length > 0
          ? `<div class="card">
              <div class="section-title">v0.2-draft 语义特效槽位路由 (vfxBindings)</div>
              <div class="chip-list">
                ${vfxEntries.map(([slot, id]) => `<span class="chip">${escapeHtml(slot)} → ${escapeHtml(id)}</span>`).join('')}
              </div>
            </div>`
          : ''
      }

      ${
        jsonItems.length > 0
          ? `<div class="card">
              <div class="section-title">内置 ActionAsset JSON (${jsonItems.length})</div>
              <div class="chip-list">
                ${jsonItems
                  .map(
                    (it, idx) =>
                      `<button class="chip-btn" data-json-idx="${idx}">${escapeHtml(it.data.displayName || it.data.id)}</button>`,
                  )
                  .join('')}
              </div>
            </div>`
          : ''
      }
    `;

    weaponPanelBody.querySelectorAll<HTMLButtonElement>('.chip-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = jsonItems[Number(btn.dataset.jsonIdx)];
        if (!item) return;
        customAsset = item.data;
        mode = 'json';
        t = 0;
        setPlaying(true);
        moveStrip.querySelectorAll('.move-btn').forEach((b) => b.classList.remove('active'));
        rebuildPhaseBar();
      });
    });
  }

  async function selectWeapon(key: string): Promise<void> {
    const found = WEAPON_SHOWCASE_ENTRIES.find((w) => w.key === key);
    if (!found) return;
    activeWeapon = found;
    weaponSelect.value = found.key;
    activeMoveset = found.moves;
    rebuildMoveButtons();
    selectMove(0);
    renderWeaponInspector();
    await combatRenderer.loadWeaponByKey(found.key);
    updateStatusPills();
  }

  async function selectCharacter(id: string): Promise<void> {
    const found = CHARACTER_SHOWCASE_ENTRIES.find((c) => c.id === id);
    if (!found) return;
    activeChar = found;
    charSelect.value = found.id;
    activeTintHex = found.defaultTintHex;
    combatRenderer.setCharacterBodyTint(activeTintHex);
    renderCharacterInspector();
    if (linkCharWeaponChk.checked && found.signatureWeaponKey !== activeWeapon.key) {
      await selectWeapon(found.signatureWeaponKey);
    } else {
      updateStatusPills();
    }
  }

  // 填充角色与武器下拉框
  for (const ch of CHARACTER_SHOWCASE_ENTRIES) {
    const opt = document.createElement('option');
    opt.value = ch.id;
    opt.textContent = `${ch.title} (${ch.roleTag})`;
    charSelect.appendChild(opt);
  }
  for (const wp of WEAPON_SHOWCASE_ENTRIES) {
    const opt = document.createElement('option');
    opt.value = wp.key;
    opt.textContent = `${wp.displayName} [${wp.moves.length}招]`;
    weaponSelect.appendChild(opt);
  }

  charSelect.addEventListener('change', () => void selectCharacter(charSelect.value));
  weaponSelect.addEventListener('change', () => void selectWeapon(weaponSelect.value));
  syncWeaponBtn.addEventListener('click', () => void selectWeapon(activeChar.signatureWeaponKey));

  // 侧边栏切换
  togglePanelBtn.addEventListener('click', () => {
    sidePanel.classList.toggle('collapsed');
    togglePanelBtn.textContent = sidePanel.classList.contains('collapsed') ? '展开档案' : '收起档案';
    setTimeout(() => combatRenderer.resize(), 180);
  });
  tabCharBtn.addEventListener('click', () => {
    tabCharBtn.classList.add('active');
    tabWeaponBtn.classList.remove('active');
    charPanelBody.classList.remove('hidden');
    weaponPanelBody.classList.add('hidden');
  });
  tabWeaponBtn.addEventListener('click', () => {
    tabWeaponBtn.classList.add('active');
    tabCharBtn.classList.remove('active');
    weaponPanelBody.classList.remove('hidden');
    charPanelBody.classList.add('hidden');
  });

  // 拖入外部 .glb / .json
  async function handleFile(file: File): Promise<void> {
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.glb')) {
      try {
        const kind = await combatRenderer.loadCustomGlbFile(file);
        if (kind === 'character') {
          combatRenderer.setCharacterBodyTint(activeTintHex);
        } else {
          const matched = WEAPON_SHOWCASE_ENTRIES.find((w) => lower.includes(w.key));
          if (matched) {
            activeWeapon = matched;
            weaponSelect.value = matched.key;
            activeMoveset = matched.moves;
            rebuildMoveButtons();
            selectMove(0);
            renderWeaponInspector();
          }
        }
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
          setPlaying(true);
          moveStrip.querySelectorAll('.move-btn').forEach((b) => b.classList.remove('active'));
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
  document.getElementById('toggleChar')!.addEventListener('click', (e) => {
    renderOpts.showCharacter = !(renderOpts.showCharacter ?? true);
    (e.target as HTMLElement).classList.toggle('active', renderOpts.showCharacter);
  });
  document.getElementById('toggleWeapon')!.addEventListener('click', (e) => {
    renderOpts.showWeapon = !(renderOpts.showWeapon ?? true);
    (e.target as HTMLElement).classList.toggle('active', renderOpts.showWeapon);
  });
  document.getElementById('toggleFloor')!.addEventListener('click', (e) => {
    floorTheme = floorTheme === 'dark' ? 'ivory' : 'dark';
    combatRenderer.setStageTheme(floorTheme);
    (e.target as HTMLElement).classList.toggle('active', floorTheme === 'ivory');
  });

  scrubber.addEventListener('input', () => {
    setPlaying(false);
    t = (Number(scrubber.value) / 1000) * currentDuration();
  });

  window.addEventListener('resize', () => combatRenderer.resize());
  window.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).tagName === 'TEXTAREA' || (e.target as HTMLElement).tagName === 'SELECT') return;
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
      scrubber.value = String(Math.round((t / Math.max(1e-4, dur)) * 1000));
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

  // 初始化角色、武器与首帧加载
  renderCharacterInspector();
  renderWeaponInspector();
  rebuildMoveButtons();
  selectMove(0);

  void Promise.all([
    combatRenderer.loadDefaultCharacter().then(() => {
      combatRenderer.setCharacterBodyTint(activeTintHex);
    }),
    combatRenderer.loadWeaponByKey(activeWeapon.key),
  ]).then(() => {
    updateStatusPills();
    // 确保默认 URL 常量被引用且无未使用告警
    void CHARACTER_MODEL_URL;
  });

  requestAnimationFrame(tick);
}

init();
