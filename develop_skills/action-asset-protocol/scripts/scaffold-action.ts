/**
 * 光点计划：八角笼 — 行动资产批量脚手架生成脚本
 *
 * 协议版本：v0.2-draft (2026-11-29)
 * 用法：
 *   npx tsx develop_skills/action-asset-protocol/scripts/scaffold-action.ts \
 *     --id my_new_slash \
 *     --name "新斩击" \
 *     --archetype wide_cleave \
 *     --out path/to/my_new_slash.action.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { PROTOCOL_VERSION, type ActionAsset } from '../schema.js';

type Archetype = 'wide_cleave' | 'linear_thrust' | 'ranged_shot' | 'evade_step' | 'tactical_heal';

function buildArchetype(id: string, name: string, archetype: Archetype, weaponTag?: string): ActionAsset {
  const tags = weaponTag ? [weaponTag] : [];

  if (archetype === 'wide_cleave') {
    return {
      protocolVersion: PROTOCOL_VERSION,
      id,
      displayName: name,
      meta: {
        sourceType: 'weapon',
        weaponTags: tags.length > 0 ? tags : ['blade'],
        intentTags: ['force_retreat', 'break_balance'],
        cooldown: 0.2,
        description: `${name}（由 wide_cleave 脚手架生成，请按武器特性微调甜点区与敏感度）`,
      },
      rules: {
        requires: [],
        costs: { spirit: 0, stamina: 14 },
        timedEffects: [],
        hookedEffects: [],
      },
      timeline: {
        phases: { startup: 0.24, active: 0.12, recovery: 0.30 },
        windows: [{ id: 'late_cancel', kind: 'cancelable', tStart: 0.50, tEnd: 0.66 }],
      },
      motionTracks: {
        body: [
          { t: 0.0, lunge: 0.0, strafe: 0.0, z: 0.0, tiltRad: -0.1, ease: 'outQuad' },
          { t: 0.24, lunge: 0.55, strafe: 0.0, z: 0.0, tiltRad: 0.22, ease: 'inExpo' },
          { t: 0.66, lunge: 0.65, strafe: 0.0, z: 0.0, tiltRad: 0.0, ease: 'outQuad' },
        ],
        sockets: {
          weapon_main: [
            { t: 0.0, pos: [0.35, 0.42, 0.1], rotRad: [0.0, -1.5, 0.1], ease: 'outQuad' },
            { t: 0.24, pos: [0.22, 0.42, 0.55], rotRad: [0.0, 1.35, 0.0], ease: 'inExpo' },
            { t: 0.66, pos: [0.2, 0.4, 0.25], rotRad: [0.0, 0.25, 0.0], ease: 'outQuad' },
          ],
        },
      },
      hitWindows: [
        {
          id: 'cleave_main',
          tStart: 0.23,
          tEnd: 0.35,
          geometry: {
            shape: 'annular_sector',
            frame: 'actor_facing',
            minReach: 0.35,
            maxReach: 2.2,
            arcStartRad: -1.1,
            arcEndRad: 1.1,
            verticalPlane: 'mid',
            checkWallClank: true,
          },
          sweetSpot: { idealMin: 1.0, idealMax: 2.1, sweetBonus: 1.2, innerEfficiency: 0.6 },
          math: {
            domainLayer: 'momentum',
            dynamics: { impulse: 1.25, penetration: 1.05, initiative: 0.95, guardBreakBias: 1.1 },
            shaping: { balanceDelta: -0.3, forceRetreat: 0.65, pushAngleRad: 0.0, guardDisrupt: 0.25 },
            sensitivity: {
              balanceDeficit: 1.1,
              freedomDeficit: 1.0,
              guardExposure: 0.9,
              recoveryWindow: 0.8,
              prepAbsence: 0.5,
              cognitiveDisrupt: 0.4,
            },
          },
        },
      ],
      vfxCues: [
        {
          id: 'cleave_arc',
          cue: 'slash_arc',
          fallbackVfxId: 'vfx_slash_crimson_arc',
          tStart: 0.23,
          tEnd: 0.38,
          socket: 'weapon_main',
          frame: 'actor_facing',
          intensity: 1.2,
        },
      ],
      echoSpec: {
        snapshotAt: 0.28,
        cue: 'slash_arc',
        glowColorHex: '#7CE8FF',
        stackOffsetAngleRad: 0.25,
        stackOffsetStep: 0.12,
        convergenceScale: 1.35,
      },
    };
  }

  if (archetype === 'linear_thrust') {
    return {
      protocolVersion: PROTOCOL_VERSION,
      id,
      displayName: name,
      meta: {
        sourceType: 'weapon',
        weaponTags: tags.length > 0 ? tags : ['pierce'],
        intentTags: ['press_center', 'finisher'],
        cooldown: 0.15,
        description: `${name}（直线突刺原型，默认窄地免弹刀）`,
      },
      rules: { requires: [], costs: { spirit: 0, stamina: 12 }, timedEffects: [], hookedEffects: [] },
      timeline: {
        phases: { startup: 0.16, active: 0.09, recovery: 0.25 },
        windows: [{ id: 'thrust_cancel', kind: 'cancelable', tStart: 0.36, tEnd: 0.50 }],
      },
      motionTracks: {
        body: [
          { t: 0.0, lunge: 0.0, strafe: 0.0, z: 0.0, tiltRad: -0.08, ease: 'outQuad' },
          { t: 0.16, lunge: 1.05, strafe: 0.0, z: 0.0, tiltRad: 0.26, ease: 'inExpo' },
          { t: 0.50, lunge: 0.85, strafe: 0.0, z: 0.0, tiltRad: 0.0, ease: 'outQuad' },
        ],
        sockets: {
          weapon_main: [
            { t: 0.0, pos: [0.18, 0.42, -0.15], rotRad: [0.0, 0.0, 0.0], ease: 'outQuad' },
            { t: 0.16, pos: [0.12, 0.42, 0.95], rotRad: [0.0, 0.0, 0.0], ease: 'inExpo' },
            { t: 0.50, pos: [0.18, 0.42, 0.25], rotRad: [0.0, 0.0, 0.0], ease: 'outQuad' },
          ],
        },
      },
      hitWindows: [
        {
          id: 'thrust_line',
          tStart: 0.15,
          tEnd: 0.24,
          geometry: {
            shape: 'capsule_sweep',
            frame: 'actor_facing',
            minReach: 0.25,
            maxReach: 2.5,
            width: 0.32,
            verticalPlane: 'mid',
            checkWallClank: false,
          },
          sweetSpot: { idealMin: 1.35, idealMax: 2.45, sweetBonus: 1.25, innerEfficiency: 0.55 },
          math: {
            domainLayer: 'momentum',
            dynamics: { impulse: 0.95, penetration: 1.35, initiative: 1.3, guardBreakBias: 0.9 },
            shaping: { balanceDelta: -0.18, forceRetreat: 0.35, pushAngleRad: 0.0 },
            sensitivity: {
              balanceDeficit: 1.0,
              freedomDeficit: 0.8,
              guardExposure: 1.35,
              recoveryWindow: 1.25,
              prepAbsence: 0.7,
              cognitiveDisrupt: 0.8,
            },
          },
        },
      ],
      vfxCues: [
        {
          id: 'thrust_beam',
          cue: 'thrust_pierce',
          fallbackVfxId: 'vfx_thrust_platinum',
          tStart: 0.15,
          tEnd: 0.26,
          socket: 'weapon_main',
          frame: 'actor_facing',
          intensity: 1.2,
        },
      ],
      echoSpec: {
        snapshotAt: 0.19,
        cue: 'thrust_pierce',
        glowColorHex: '#C5F7FF',
        stackOffsetAngleRad: 0.12,
        stackOffsetStep: 0.1,
        convergenceScale: 1.4,
      },
    };
  }

  if (archetype === 'ranged_shot') {
    return {
      protocolVersion: PROTOCOL_VERSION,
      id,
      displayName: name,
      meta: {
        sourceType: 'weapon',
        weaponTags: tags.length > 0 ? tags : ['ranged'],
        intentTags: ['ranged_suppress', 'interrupt'],
        cooldown: 0.25,
        description: `${name}（远程射击原型，默认带贴身压制衰减）`,
      },
      rules: { requires: [], costs: { spirit: 0, stamina: 8 }, timedEffects: [], hookedEffects: [] },
      timeline: {
        phases: { startup: 0.18, active: 0.06, recovery: 0.28 },
        windows: [{ id: 'shot_cancel', kind: 'cancelable', tStart: 0.38, tEnd: 0.52 }],
      },
      motionTracks: {
        body: [
          { t: 0.0, lunge: 0.0, strafe: 0.0, z: 0.0, tiltRad: 0.0, ease: 'linear' },
          { t: 0.18, lunge: -0.12, strafe: 0.0, z: 0.0, tiltRad: -0.12, ease: 'outExpo' },
          { t: 0.52, lunge: -0.05, strafe: 0.0, z: 0.0, tiltRad: 0.0, ease: 'outQuad' },
        ],
        sockets: {
          weapon_main: [
            { t: 0.0, pos: [0.15, 0.45, 0.45], rotRad: [0.0, 0.0, 0.0], ease: 'linear' },
            { t: 0.18, pos: [0.15, 0.50, 0.35], rotRad: [-0.28, 0.0, 0.0], ease: 'outExpo' },
            { t: 0.52, pos: [0.15, 0.45, 0.45], rotRad: [0.0, 0.0, 0.0], ease: 'outQuad' },
          ],
        },
      },
      hitWindows: [
        {
          id: 'shot_proj',
          tStart: 0.18,
          tEnd: 0.23,
          geometry: {
            shape: 'projectile',
            frame: 'aim_point',
            minReach: 0.5,
            maxReach: 11.0,
            width: 0.18,
            projectileSpeed: 24.0,
            projectileLifetime: 0.6,
            verticalPlane: 'mid',
            checkWallClank: false,
          },
          sweetSpot: {
            idealMin: 3.0,
            idealMax: 9.5,
            sweetBonus: 1.18,
            innerEfficiency: 0.55,
            rangedClosePenalty: true,
          },
          math: {
            domainLayer: 'material',
            dynamics: { impulse: 0.72, penetration: 1.25, initiative: 1.35, guardBreakBias: 0.7 },
            shaping: { balanceDelta: -0.14, forceRetreat: 0.25, pushAngleRad: 0.0 },
            sensitivity: {
              balanceDeficit: 0.75,
              freedomDeficit: 1.15,
              guardExposure: 1.3,
              recoveryWindow: 1.2,
              prepAbsence: 0.8,
              cognitiveDisrupt: 0.65,
            },
          },
        },
      ],
      vfxCues: [
        {
          id: 'shot_flash',
          cue: 'muzzle_flash',
          fallbackVfxId: 'vfx_muzzle_flash',
          tStart: 0.18,
          tEnd: 0.25,
          socket: 'weapon_main',
          intensity: 1.3,
        },
      ],
      echoSpec: {
        snapshotAt: 0.19,
        cue: 'muzzle_flash',
        glowColorHex: '#FFD57E',
        stackOffsetAngleRad: 0.0,
        stackOffsetStep: 0.1,
        convergenceScale: 1.25,
      },
    };
  }

  if (archetype === 'evade_step') {
    return {
      protocolVersion: PROTOCOL_VERSION,
      id,
      displayName: name,
      meta: {
        sourceType: 'movement',
        intentTags: ['evade', 'setup_prep'],
        cooldown: 0.1,
        description: `${name}（机动闪避原型：带无敌窗并授予被动救场退势预备）`,
      },
      rules: {
        requires: [],
        costs: { spirit: 0, stamina: 10 },
        timedEffects: [
          {
            t: 0.12,
            effect: {
              op: 'grant_prep',
              prep: {
                id: 'evade_poise',
                label: '退势预备',
                duration: 2.8,
                potency: 0.55,
                reactiveTrigger: 'on_clash_loss',
              },
            },
          },
        ],
        hookedEffects: [],
      },
      timeline: {
        phases: { startup: 0.06, active: 0.18, recovery: 0.12 },
        windows: [
          { id: 'evade_iframe', kind: 'invulnerable', tStart: 0.04, tEnd: 0.22 },
          { id: 'evade_cancel', kind: 'cancelable', tStart: 0.24, tEnd: 0.36 },
        ],
      },
      motionTracks: {
        body: [
          { t: 0.0, lunge: 0.0, strafe: 0.0, z: 0.0, tiltRad: 0.0, ease: 'outExpo' },
          { t: 0.22, lunge: -1.45, strafe: 0.45, z: 0.0, tiltRad: -0.2, ease: 'outExpo' },
          { t: 0.36, lunge: -1.65, strafe: 0.5, z: 0.0, tiltRad: 0.0, ease: 'outQuad' },
        ],
        sockets: {
          weapon_main: [
            { t: 0.0, pos: [0.2, 0.4, 0.25], rotRad: [0.0, 0.2, 0.0], ease: 'outQuad' },
            { t: 0.36, pos: [0.22, 0.38, 0.2], rotRad: [0.0, 0.1, 0.0], ease: 'outQuad' },
          ],
        },
      },
      hitWindows: [],
      vfxCues: [
        {
          id: 'evade_ring',
          cue: 'evade_aura',
          fallbackVfxId: 'vfx_aura_evade',
          tStart: 0.04,
          tEnd: 0.24,
          socket: 'body',
          intensity: 0.9,
        },
      ],
      echoSpec: {
        snapshotAt: 0.14,
        cue: 'evade_aura',
        glowColorHex: '#90F2C8',
        stackOffsetAngleRad: 0.0,
        stackOffsetStep: 0.12,
        convergenceScale: 1.15,
      },
    };
  }

  // tactical_heal
  return {
    protocolVersion: PROTOCOL_VERSION,
    id,
    displayName: name,
    meta: {
      sourceType: 'tactical',
      intentTags: ['heal', 'recover'],
      cooldown: 4.0,
      description: `${name}（战术修复原型：带可被打断的回血读条窗）`,
    },
    rules: {
      requires: [],
      costs: { spirit: 10, stamina: 8 },
      timedEffects: [{ t: 0.88, effect: { op: 'heal_vitality', delta: 95 } }],
      hookedEffects: [],
    },
    timeline: {
      phases: { startup: 0.2, active: 0.72, recovery: 0.24 },
      windows: [{ id: 'heal_channel_win', kind: 'heal_channel', tStart: 0.18, tEnd: 0.90 }],
    },
    motionTracks: {
      body: [
        { t: 0.0, lunge: 0.0, strafe: 0.0, z: 0.0, tiltRad: 0.0, ease: 'linear' },
        { t: 0.5, lunge: 0.0, strafe: 0.0, z: 0.0, tiltRad: 0.08, ease: 'inOutQuad' },
        { t: 1.16, lunge: 0.0, strafe: 0.0, z: 0.0, tiltRad: 0.0, ease: 'outQuad' },
      ],
      sockets: {
        weapon_main: [
          { t: 0.0, pos: [0.22, 0.35, 0.2], rotRad: [0.0, 0.2, 0.0], ease: 'linear' },
          { t: 1.16, pos: [0.22, 0.35, 0.2], rotRad: [0.0, 0.2, 0.0], ease: 'linear' },
        ],
      },
    },
    hitWindows: [],
    vfxCues: [
      {
        id: 'heal_aura',
        cue: 'heal_aura',
        fallbackVfxId: 'vfx_aura_heal',
        tStart: 0.18,
        tEnd: 0.92,
        socket: 'body',
        intensity: 1.1,
      },
    ],
    echoSpec: {
      snapshotAt: 0.55,
      cue: 'heal_aura',
      glowColorHex: '#7DFF9E',
      stackOffsetAngleRad: 0.0,
      stackOffsetStep: 0.08,
      convergenceScale: 1.0,
    },
  };
}

function main(): void {
  const args = process.argv.slice(2);
  let id = '';
  let name = '';
  let archetype: Archetype = 'wide_cleave';
  let outPath = '';
  let weaponTag: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--id' && args[i + 1]) id = args[++i]!;
    else if (a === '--name' && args[i + 1]) name = args[++i]!;
    else if (a === '--archetype' && args[i + 1]) archetype = args[++i]! as Archetype;
    else if (a === '--out' && args[i + 1]) outPath = args[++i]!;
    else if (a === '--weapon-tag' && args[i + 1]) weaponTag = args[++i]!;
  }

  const validArchetypes: Archetype[] = ['wide_cleave', 'linear_thrust', 'ranged_shot', 'evade_step', 'tactical_heal'];
  if (!id || !name || !outPath || !validArchetypes.includes(archetype)) {
    console.error(
      '用法: npx tsx scaffold-action.ts --id <id> --name <显示名> --archetype <wide_cleave|linear_thrust|ranged_shot|evade_step|tactical_heal> --out <输出路径> [--weapon-tag <标签>]',
    );
    process.exit(1);
  }

  const asset = buildArchetype(id, name, archetype, weaponTag);
  const absOut = path.resolve(outPath);
  fs.mkdirSync(path.dirname(absOut), { recursive: true });
  fs.writeFileSync(absOut, JSON.stringify(asset, null, 2) + '\n', 'utf-8');
  console.log(`已生成行动资产脚手架 (${PROTOCOL_VERSION}): ${path.relative(process.cwd(), absOut)}`);
}

main();
