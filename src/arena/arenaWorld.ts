import { actorAttackPose, captureAttackTransition, poseWeight, type AttackPoseTransition } from './attackPose.js';
import { injuryPace, damageMultiplier, TEAR_BALANCE_FRACTION, TEAR_SECONDS } from '../damageRules.js';
import { isVectorAttack, passingThroughFighters, vectorActorFrame, vectorBladePose, vectorContact, vectorPinnedMatrix, vectorRootPosition, type VectorContact } from './vectorDualsMotion.js';
import { VECTOR_DUALS, VECTOR_THROW_RANGE, advanceVectorBlade, holdVectorBlades, updateAnchorDistance } from './vectorDualsState.js';
import { BRAKE_END, PICKUP, PICKUP_AIM_PHASES, ULTIMATE_AIM_PHASES, aimVectorPhase, pickupApproachYaw, catchRun, resetVectorAim } from './vectorDualsTargeting.js';
import { VECTOR_MOVES } from '../weapons/vector_duals/moveset.js';
import { BASIC_ULTIMATE_GAINS } from './energyRules.js';
import { SYSTEM_RESONANCE_ACTIONS } from '../engine/resonances.js';
import leafModel from './continuationValue.json';
import { eligibleIntents, direct, intent, marginalCredits, rest, type Choice } from './aiController.js';
import * as THREE from 'three';
import type { HitWindowSpec } from '../render/actionTypes.js';
import {
  clamp01,
  resolveEffectiveHitWindowSpan,
  sampleSlashWindowPoints,
  type KinematicFrame,
} from '../render/swingRig.js';
import {
  computeFiveDimDeficits,
  computeSpatialFreedom,
  computeWoundLevel,
  evaluateClashExchange,
  evaluateFrontalGuardExchange,
  resolveFourLayerDefense,
  resolveHitWindowMath,
  type ContactContext,
  type EchoCredit,
  type TargetFiveDimView,
} from './causalEngine.js';
import {
  buildArchetypeForLevel,
  sanitizeCharacterBuild,
} from './characterStats.js';
import {
  computeBlankStatsForLevel,
  computeStatsForBuild,
  type ActivePreparation,
  type AttackDeliveryKind,
  type BaseCombatStats,
  type CausalIntentNode,
  type CausalOutcomeKind,
  type CombatMoveDef,
  type EchoArcSamplePoint,
  type EchoFlashInstance,
  type FighterConfig,
  type FighterController,
  type FighterInput,
  type FighterSnapshot,
  type FighterStateKind,
  type FloatingCombatCallout,
  type MatchStats,
  type ProjectileSnapshot,
  type ProjectileSpawnSpec,
  type TelegraphCueState,
  type WeaponBlackboard,
  type WeaponCombatKit,
  type WorldVfxPulse,
  type WoundLevel,
} from './types.js';
import { getFighterKit, getWeaponKit } from './weaponRegistry.js';
import { getCreatureProfile } from './creatureKits.js';
import { getWeaponDefense, GLOBAL_COUNTER_CLASH, getCounterFollowup } from './weaponSkills.js';

export const DEFAULT_ARENA_RADIUS = 8.4;

const OCTAGON_NORMALS: Array<{ nx: number; nz: number }> = Array.from({ length: 8 }, (_, i) => {
  const a = (i * Math.PI) / 4;
  return { nx: Math.cos(a), nz: Math.sin(a) };
});

function normalizeAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function approachAngle(current: number, target: number, maxStep: number): number {
  const diff = normalizeAngle(target - current);
  if (Math.abs(diff) <= maxStep) return target;
  return normalizeAngle(current + Math.sign(diff) * maxStep);
}

function shortMoveLabel(name: string, fallback: string): string {
  const part = name.split('·').pop()?.trim() ?? fallback;
  return part.slice(0, 4);
}

export function clampToOctagon(
  x: number,
  z: number,
  arenaRadius: number,
  actorRadius: number,
): { x: number; z: number; wallDist: number; hitWall: boolean; wallNx: number; wallNz: number } {
  const limit = Math.max(1.0, arenaRadius - actorRadius);
  const ax = Math.abs(x), az = Math.abs(z);
  const clearance = limit - Math.max(ax, az, (ax + az) * Math.SQRT1_2);
  if (clearance >= 0) return { x, z, wallDist: clearance, hitWall: false, wallNx: 0, wallNz: 0 };
  let cx = x;
  let cz = z;
  let hitWall = false;
  let wallNx = 0;
  let wallNz = 0;

  for (let iter = 0; iter < 2; iter++) {
    for (const n of OCTAGON_NORMALS) {
      const proj = cx * n.nx + cz * n.nz;
      if (proj > limit) {
        const excess = proj - limit;
        cx -= n.nx * excess;
        cz -= n.nz * excess;
        hitWall = true;
        wallNx = -n.nx;
        wallNz = -n.nz;
      }
    }
  }

  let minWallDist = Infinity;
  for (const n of OCTAGON_NORMALS) {
    const d = limit - (cx * n.nx + cz * n.nz);
    if (d < minWallDist) minWallDist = d;
  }

  return {
    x: cx,
    z: cz,
    wallDist: Math.max(0, minWallDist),
    hitWall,
    wallNx,
    wallNz,
  };
}

const foldStep = SYSTEM_RESONANCE_ACTIONS.space.find(a => a.id === 'res_space_fold_step')!;
const foldDistance = foldStep.specialRule?.type === 'spatial_blink' ? foldStep.specialRule.maxDist : 0;

interface BufferedAction {
  pinnedSkill?: 'catch' | 'overload';
  vectorSpecial?: 'throw' | 'cross' | 'recall';
  chain?: { startFrame: number; nextIndex: number; step: number };
  kind: 'light' | 'special' | 'skill' | 'ultimate' | 'evade' | 'utility_switch' | 'utility_reload' | 'defense' | 'cycle' | 'resonance';
  ttl: number;
  manual?: boolean;
  expiresAt?: number;
  readyAt?: number;
  aim?: FighterInput;
  targetId?: string;
}

interface FighterRuntime {
  nextThreatReview?: number;
  defensiveReply?: { choice: Choice; yaw: number };
  lastThreatReview?: { time: number; considered: Choice[]; viable: Choice[]; selected?: Choice };
  startFrame: number;
  nextDecision: number;
  motionX: number;
  motionZ: number;
  previousInput?: FighterInput;
  choice: Choice;
  choiceTarget: string;
  decisionEvent: string;
  replyModels: Choice[][][];
  takeover: { now: number; delayed: number; delaySec: number };
  alternatives: readonly { choice: Choice; target: string; values: number[]; responseRate: number; firstEffectSec: number | null }[];
  config: FighterConfig;
  stats: BaseCombatStats;
  kit: WeaponCombatKit;
  controller: FighterController;
  resonanceCharges: number;
  foldCast?: { x: number; z: number; yaw: number; activateAt: number; finishAt: number; activated: boolean };
  weaponState: WeaponBlackboard;
  lastAttackedTargetId: string | null;

  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number;
  wallDist: number;

  /** 四层防线实时数值 */
  hp: number;
  hpTrail: number;
  scars: number;
  tearRemaining: number;
  shield: number;
  shieldRegenDelay: number;
  shieldOverloadTimer: number;
  armor: number;
  woundLevel: WoundLevel;

  poise: number;
  poiseRegenDelay: number;

  /** 五维态势扩展状态 */
  spatialFreedom: number;
  forcedRetreatTimer: number;
  forcedRetreatDirX: number;
  forcedRetreatDirZ: number;
  guardIntegrity: number;
  weaponInPosition: number;
  recoveryRemaining: number;
  valleyScore: number;
  preparations: ActivePreparation[];

  state: FighterStateKind;
  stateTime: number;
  hitstunDuration: number;

  activeMove: CombatMoveDef | null;
  activeInstinctTargetId?: string;
  attackTransition?: AttackPoseTransition;
  comboInputUntil?: number;
  /** The current attack or evade belongs to a player order, including its recovery. */
  playerAction: boolean;
  endPatchApplied: boolean;
  telegraphTriggered: boolean;
  clankedThisMove: boolean;
  clashResolvedThisMove: boolean;
  clashChainCount: number;
  clashChainTimer: number;
  comboIndex: number;
  comboStep: number;
  comboResetTimer: number;
  moveTime: number;
  moveTimePrev: number;
  hitRegistry: Map<string, Set<string>>;
  evadedRegistry: Set<string>;
  evadeDirX: number;
  evadeDirZ: number;

  specialCd: number;
  skillCd: number;
  ultimateEnergy: number;
  defenseEnergy: number;
  defenseAction: 'waiting' | 'guard' | 'evade' | 'clash' | 'followup' | 'loss' | null;
  defenseRemaining: number;
  defenseRecoveryWeaponId: string;
  ultimateRecoverySec: number;
  defenseRefund: number;
  cooldownOnEnd: { slot: 'skill' | 'special' | 'ultimate' | 'evade'; seconds: number } | null;
  manualGuard: boolean;
  manualEvade: boolean;
  instinctGuardYaw?: number;
  stowedWeaponStates: Record<string, WeaponBlackboard>;
  evadeCd: number;
  hitFlashTimer: number;
  hitstopTimer: number;
  parryWindowTimer: number;
  invulnTimer: number;
  perfectEvadeFlash: number;
  immobilizedTimer: number;
  immobilizedDuration: number;
  immobilizedColorHex?: string;
  lastGuardHeld: boolean;
  buffered: BufferedAction | null;

  moveSpeedNorm: number;
  moveLocalX: number;
  moveLocalZ: number;
  kinematicFrame: KinematicFrame;
}

function chainStep(f: FighterRuntime): number {
  if (f.comboInputUntil !== undefined && (!f.activeMove || f.moveTime > f.comboInputUntil)) return 0;
  return f.comboStep;
}

function attackPose(move: CombatMoveDef, board: WeaponBlackboard, time: number,
  actor: { x: number; z: number; yaw: number; attackTransition?: AttackPoseTransition }): KinematicFrame {
  return isVectorAttack(move) ? vectorActorFrame(move, board, time, actor) : actorAttackPose(move, time, actor.attackTransition);
}

function inPickupDash(f: FighterRuntime): boolean {
  return f.state === 'attack' && f.activeMove?.id === 'vd_catch' && f.moveTime >= .09 && f.moveTime <= BRAKE_END;
}

function isEvadingContact(f: FighterRuntime): boolean {
  if (inPickupDash(f)) return !f.weaponState.vdDashEvaded;
  if (f.defenseAction === 'evade' && f.kit.weaponId === VECTOR_DUALS) {
    return f.stateTime >= .14 && f.stateTime <= .56;
  }
  return f.invulnTimer > 0 || f.state === 'evade';
}

export interface LiveIntentMarker {
  id: number;
  actorId: string;
  team: number;
  targetId: string;
  worldX: number;
  worldZ: number;
  yaw: number;
  colorHex: string;
  ageRatio: number;
  strength: number;
  outcome: CausalOutcomeKind;
  echoArcPoints?: EchoArcSamplePoint[];
}

export interface BulletTimeSlotPreview {
  instinctChoice?: boolean;
  responseRate?: number;
  echoTier: 0 | 1 | 2 | 3;
  aftermathMult: number;
  guardOutcome: 'breaks_through' | 'forced_guard' | 'clean_guarded';
}

export interface BulletTimePreview {
  targetId: string;
  light: BulletTimeSlotPreview;
  special: BulletTimeSlotPreview;
  skill: BulletTimeSlotPreview;
  ultimate: BulletTimeSlotPreview;
  activeIntentIds: number[];
}

export interface ArenaFrameOutput {
  /** Survival reinforcements count living hostiles within 20 m of the player. */
  trial?: { alive: number; nextSpawnSec: number };
  fighters: FighterSnapshot[];
  pulses: WorldVfxPulse[];
  projectiles: ProjectileSnapshot[];
  /** 被当前进攻激活闪耀的 3D 旧招残影（含谷底收束齐鸣） */
  echoFlashes: EchoFlashInstance[];
  /** 场上仍处于有效期内的旧招铺垫坐标（供子弹时间轻提示，常规态不显示） */
  liveIntents: LiveIntentMarker[];
  /** 仅在子弹时间激活时计算的四槽位因果预演（无任何风味文字） */
  bulletTimePreview: BulletTimePreview | null;
  callouts: FloatingCombatCallout[];
  cameraShake: number;
  bulletTimeActive: boolean;
  /** 关键攻击「残影归一」触发的自动影视慢动作状态与强度 [0, 1] */
  echoSlowActive: boolean;
  echoSlowFactor: number;
  echoConvergencePoint: { x: number; y: number; z: number; colorHex: string } | null;
  timeScale: number;
  telegraphCue: TelegraphCueState | null;
  arenaRadius: number;
  winnerTeam: number | null;
  /** 胜负分出后经过的真实秒数（用于 3s 后渐显终局 UI） */
  matchEndElapsed: number;
  /** 调试开关：锁死生命值（不死） */
  hpLocked: boolean;
  matchStats: MatchStats;
}

interface ProjectileRuntime {
  startFrame: number;
  id: number;
  ownerId: string;
  ownerTeam: number;
  weaponId: string;
  move: CombatMoveDef;
  hitWindow?: HitWindowSpec;
  spec: ProjectileSpawnSpec;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  radius: number;
  colorHex: string;
  age: number;
  rollRad?: number;
  maxLifetime: number;
  hitTargetIds: Set<string>;
}

type EnergyEffect = { fighterId: string; pool: 'defense' | 'ultimate'; points: number };
interface DecisionFrame {
  externalEnergy?: EnergyEffect[];
  before: ArenaWorld;
  raw: FighterInput[];
  dt: number;
  fxDt: number;
  rawDt: number;
}

interface Strike {
  actor: string;
  target: string;
  move: string;
  start: number;
  window: string;
  effect: 'kill' | 'stagger' | 'overload' | 'bind' | 'wound' | 'contact';
  point: THREE.Vector3;
}

// Root travel is sampled on the same animation clock for both live and speculative contacts.
const rootOffsets = new WeakMap<CombatMoveDef, Float64Array>();
function visibleMove(f: Pick<FighterSnapshot, 'activeMove' | 'moveTime'>): CombatMoveDef | null {
  const cue = f.activeMove?.apparentOpening;
  return cue && f.moveTime < cue.until ? cue.move : f.activeMove;
}

function windupBoundary(move: CombatMoveDef): number {
  const first = move.kinematic.slashWindows[0];
  return first ? first.start + first.tWind : move.startupSec * 0.72;
}

function contactHandling(f: FighterRuntime): number {
  return f.stats.weaponHandlingRatio * (f.config.encounterRole === 'patrol' ? 0.65 : 1);
}

function combatReadiness(f: FighterRuntime): number {
  return Math.min(f.guardIntegrity, f.weaponInPosition, f.poise / f.stats.maxPoise,
    f.stats.maxShield ? f.shield / f.stats.maxShield : 1);
}

function projectileSpec(move: CombatMoveDef, hw?: HitWindowSpec): ProjectileSpawnSpec {
  return hw?.spawnProjectiles ?? move.projectile ?? { speed: 18, maxRange: Math.max(4, move.reach), radius: 0.24 };
}

function rootOffset(move: CombatMoveDef, time: number): number {
  let table = rootOffsets.get(move);
  if (!table) {
    table = new Float64Array(Math.ceil(move.kinematic.dur * 120) + 2).fill(NaN);
    rootOffsets.set(move, table);
  }
  const u = time * 120, lo = Math.floor(u);
  for (let i = lo; i <= lo + 1; i++) {
    if (Number.isNaN(table[i])) table[i] = move.kinematic.evalFrame(Math.min(move.kinematic.dur, i / 120)).rootPos.z;
  }
  return table[lo]! + (table[lo + 1]! - table[lo]!) * (u - lo);
}

export interface CombatTerrain {
  /** Fraction of the player's maximum health restored per world second at this position. */
  healingRateAt?(x: number, z: number): number;
  nextStep(ax:number,az:number,bx:number,bz:number): {x:number;z:number};
  clamp(x: number, z: number, radius: number): ReturnType<typeof clampToOctagon>;
  lineOpen(ax: number, az: number, bx: number, bz: number): boolean;
}

export class ArenaWorld {
  private dormant?: Map<string, FighterRuntime>;
  readonly arenaRadius: number;
  private readonly fighters: FighterRuntime[] = [];
  private readonly pulses: WorldVfxPulse[] = [];
  private readonly projectiles: ProjectileRuntime[] = [];
  private readonly echoFlashes: EchoFlashInstance[] = [];
  private readonly callouts: FloatingCombatCallout[] = [];
  /** Candidate poses. Only counterfactually verified contributions become visible. */
  private readonly intentPool: CausalIntentNode[] = [];

  private nextEventId = 1;
  private frameNo = 0;
  private branch = false;
  private history: DecisionFrame[] = [];
  private externalEnergy: EnergyEffect[] = [];
  private suppressed = new Set<string>();
  private maskedMotion = new Map<string, { guard: boolean; x: number; z: number; previous: FighterInput }>();
  private strikes: Strike[] = [];
  private planningJobs: { index: number; job: Generator<void, void> }[] = [];
  private planClock = 0;
  private readonly reviewAt = new Map<number, number>();
  private echoJobs: Generator<void, void>[] = [];
  private projectileOrigin?: number;
  /** Only installed on a first-action rollout. A block or dodge still establishes contact. */
  private contactProbe?: { actor: string; target: string; move: CombatMoveDef; start?: number; touched?: boolean };
  private starts: { actor: FighterRuntime; move: CombatMoveDef; x: number; z: number; yaw: number }[] = [];

  private worldTime = 0;
  private cameraShake = 0;
  /** 随时无惩罚子弹时间开关 */
  private bulletTimeActive = false;
  private perfectEvadeSlowTimer = 0;
  private echoSlowTimer = 0;
  private echoSlowDuration = 0.48;
  private echoSlowMinScale = 0.22;
  private echoConvergencePoint: { x: number; y: number; z: number; colorHex: string } | null = null;
  private telegraphSlowTimer = 0;
  private telegraphSlowDuration = 0.30;
  private telegraphSlowHeavy = false;
  private telegraphGlobalCooldown = 0;
  private telegraphCue: TelegraphCueState | null = null;
  private winnerTeam: number | null = null;
  private matchEndElapsed = 0;
  private hpLocked = false;
  private matchStats: MatchStats = {
    elapsedSec: 0,
    hitsLanded: 0,
    hitsTaken: 0,
    perfectParries: 0,
    perfectEvades: 0,
    clashes: 0,
    guardBreaks: 0,
    shieldOverloads: 0,
    convergences: 0,
    prepSaves: 0,
  };

  constructor(arenaRadius = DEFAULT_ARENA_RADIUS, private readonly terrain?: CombatTerrain) {
    this.arenaRadius = arenaRadius;
  }

  invalidateBranches(): void {
    this.history.length = this.planningJobs.length = this.echoJobs.length = this.intentPool.length = 0;
    this.reviewAt.clear();
    for (const f of this.fighters) {
      f.alternatives = [];
      f.choiceTarget = '';
      f.nextThreatReview = undefined;
      f.defensiveReply = undefined;
      f.lastThreatReview = undefined;
    }
  }

  sleepFighter(id: string): void {
    const i = this.fighters.findIndex(f => f.config.id === id && f.config.controllerKind !== 'player');
    if (i < 0) return;
    const f = this.fighters.splice(i, 1)[0]!;
    (this.dormant ??= new Map()).set(id, f);
    this.invalidateBranches();
  }

  wakeFighter(id: string): boolean {
    const f = this.dormant?.get(id);
    if (!f) return false;
    this.dormant!.delete(id);
    this.fighters.push(f);
    this.invalidateBranches();
    return true;
  }

  removeDefeatedOpponents(): boolean {
    let removed = false;
    for (let i = this.fighters.length - 1; i >= 0; i--) {
      const f = this.fighters[i]!;
      if (f.state !== 'dead' || f.stateTime < 1.5 || f.config.controllerKind === 'player' ||
          this.projectiles.some(p => p.ownerId === f.config.id)) continue;
      this.fighters.splice(i, 1);
      f.controller.dispose?.();
      removed = true;
    }
    if (removed) this.invalidateBranches();
    return removed;
  }

  restoreTraveller(snapshot: FighterSnapshot, newFloor = false) {
    const f = this.fighters.find(p => p.config.controllerKind === 'player');
    if (!f) return;
    f.hp = f.hpTrail = Math.min(f.stats.maxHp, snapshot.hp);
    f.scars = snapshot.scars ?? 0;
    f.tearRemaining = snapshot.tearRemaining ?? 0;
    f.armor = snapshot.armor;
    f.woundLevel = computeWoundLevel(f.hp, f.stats.maxHp);
    this.equip(f, getWeaponKit(snapshot.weaponId));
    f.config = { ...f.config, weaponOrder: [...snapshot.weaponOrder] };
    f.weaponState = { ...snapshot.weaponState };
    f.stowedWeaponStates = { ...snapshot.stowedWeaponStates };
    // Deployed anchors belong to the previous floor.
    if (f.kit.weaponId === VECTOR_DUALS) {
      if (newFloor) holdVectorBlades(f.weaponState);
      else if (f.weaponState.offhandDeployed) f.weaponState.offhandPhase = 'pinned';
      updateAnchorDistance(f.weaponState, f);
    }
    if (newFloor && f.stowedWeaponStates[VECTOR_DUALS]) {
      f.stowedWeaponStates[VECTOR_DUALS] = { ...f.stowedWeaponStates[VECTOR_DUALS] };
      holdVectorBlades(f.stowedWeaponStates[VECTOR_DUALS]!);
    }
    f.ultimateEnergy = snapshot.ultimateEnergy;
    f.defenseEnergy = Math.min(100, snapshot.defenseEnergy + (snapshot.defenseRefundPending ?? 0));
    f.defenseRecoveryWeaponId = snapshot.defenseRecoveryWeaponId ?? snapshot.weaponId;
    f.ultimateRecoverySec = snapshot.ultimateRecoverySec ?? snapshot.ultimateMaxCd;
    f.skillCd = snapshot.skillCd;
    f.specialCd = snapshot.specialCd;
    f.evadeCd = snapshot.evadeCd;
  }

  /** Apply an external energy effect. Returns the points accepted after action locks and the 100-point cap. */
  addEnergy(fighterId: string, pool: 'defense' | 'ultimate', points: number): number {
    const f = this.fighters.find(actor => actor.config.id === fighterId);
    if (!f || !Number.isFinite(points) || points <= 0) return 0;
    const added = this.gainEnergy(f, pool, points);
    this.externalEnergy.push({ fighterId, pool, points });
    if (added > 0) { this.planningJobs = []; this.reviewAt.clear(); }
    return added;
  }

  /** Changing the order never interrupts an attack or changes the weapon in hand. */
  setWeaponOrder(fighterId: string, ids: readonly string[]): boolean {
    const f = this.fighters.find(c => c.config.id === fighterId);
    if (!f || !ids.includes(f.kit.weaponId) || new Set(ids).size !== ids.length) return false;
    try { ids.forEach(getWeaponKit); } catch { return false; }
    f.config = { ...f.config, weaponOrder: [...ids] };
    this.invalidateBranches();
    return true;
  }

  private equip(f: FighterRuntime, kit: WeaponCombatKit): void {
    f.stowedWeaponStates = { ...f.stowedWeaponStates, [f.kit.weaponId]: { ...f.weaponState } };
    f.weaponState = { ...(f.stowedWeaponStates[kit.weaponId] ?? kit.initialWeaponState) };
    f.kit = kit;
    f.config = { ...f.config, weaponId: kit.weaponId };
    f.stats = computeStatsForBuild({ level: f.stats.level, attributes: f.stats.attributes,
      gearTier: f.config.build?.gearTier ?? f.config.gearTier }, kit.requiredStrength ?? 8);
    f.comboIndex = f.comboStep = 0;
  }

  supplyTraveller() {
    const f = this.fighters.find(p => p.config.controllerKind === 'player');
    if (f && f.state !== 'dead') {
      f.hp = f.hpTrail = Math.min(f.stats.maxHp, f.hp + f.stats.maxHp * .45);
      f.woundLevel = computeWoundLevel(f.hp, f.stats.maxHp);
      f.armor = f.stats.maxArmor;
      this.invalidateBranches();
    }
  }

  warpTraveller(x: number, z: number) {
    const f = this.fighters.find(p => p.config.controllerKind === 'player');
    if (!f || f.state === 'dead') return;
    const p = this.bound(x, z, f.stats.radius);
    f.x = p.x; f.z = p.z; f.vx = f.vz = 0;
    if (f.kit.weaponId === VECTOR_DUALS) updateAnchorDistance(f.weaponState, f);
    this.invalidateBranches();
  }

  private bound(x: number, z: number, r: number) {
    return this.terrain ? this.terrain.clamp(x, z, r) : clampToOctagon(x, z, this.arenaRadius, r);
  }

  spawnFighter(config: FighterConfig, controller: FighterController): void {
    const kit = getFighterKit(config.weaponId);
    if (this.frameNo > 0) this.invalidateBranches();
    const reqStr = kit.requiredStrength ?? 8;
    let stats: BaseCombatStats;
    if (config.build) {
      const sanitized = sanitizeCharacterBuild({
        ...config.build,
        gearTier: config.build.gearTier ?? config.gearTier,
      });
      stats = computeStatsForBuild(sanitized, reqStr);
    } else if (config.archetypeId) {
      const built = buildArchetypeForLevel(config.archetypeId, config.level);
      built.gearTier = config.gearTier;
      stats = computeStatsForBuild(built, reqStr);
    } else {
      const blank = computeBlankStatsForLevel(config.level);
      stats = computeStatsForBuild(
        {
          level: blank.level,
          attributes: blank.attributes,
          gearTier: config.gearTier,
        },
        reqStr,
      );
    }
    const creature = getCreatureProfile(kit.weaponId);
    if (creature) {
      stats = { ...stats, maxHp: creature.hp, maxPoise: creature.poise, moveSpeed: creature.speed,
        maxShield: 0, shieldRegenRate: 0, maxArmor: creature.armor };
    } else if (config.encounterRole === 'patrol') {
      stats = { ...stats, maxPoise: 56, maxShield: 16, shieldRegenRate: 0, maxArmor: 24,
        moveSpeed: 2.75 };
    }
    const weaponState: WeaponBlackboard = { ...kit.initialWeaponState };
    const clamped = this.bound(config.spawn.x, config.spawn.z, stats.radius);

    const idleFrame = kit.evalLocomotionFrame({
      state: 'idle',
      weaponState,
      time: 0,
      stateTime: 0,
      moveSpeedNorm: 0,
      moveLocalX: 0,
      moveLocalZ: 0,
      evadeDirLocalX: 0,
      evadeDirLocalZ: 1,
    });

    this.fighters.push({
      config: { ...config, weaponOrder: [...new Set([...(config.weaponOrder ?? []), config.weaponId])] },
      startFrame: -1, nextDecision: 0, motionX: 0, motionZ: 0, choice: 'wait', choiceTarget: '', decisionEvent: '', alternatives: [], replyModels: [],
      takeover: { now: 0.5, delayed: 0.5, delaySec: 0.25 },
      stats,
      kit,
      controller,
      resonanceCharges: config.encounterRole === 'warden' && config.resonanceSkill === foldStep.id ? 1 : 0,
      weaponState,
      lastAttackedTargetId: null,
      x: clamped.x,
      y: 0,
      z: clamped.z,
      vx: 0,
      vz: 0,
      yaw: config.spawn.yaw,
      wallDist: clamped.wallDist,
      hp: stats.maxHp,
      hpTrail: stats.maxHp,
      scars: 0, tearRemaining: 0,
      shield: stats.maxShield,
      shieldRegenDelay: 0,
      shieldOverloadTimer: 0,
      armor: stats.maxArmor,
      woundLevel: 'unscathed',
      poise: stats.maxPoise,

      poiseRegenDelay: 0,
      spatialFreedom: 1.0,
      forcedRetreatTimer: 0,
      forcedRetreatDirX: 0,
      forcedRetreatDirZ: 0,
      guardIntegrity: 1.0,
      weaponInPosition: 1.0,
      recoveryRemaining: 0,
      valleyScore: 0,
      preparations: [],
      state: 'idle',
      stateTime: 0,
      hitstunDuration: 0,
      activeMove: null,
      playerAction: false,
      endPatchApplied: false,
      telegraphTriggered: false,
      clankedThisMove: false,
      clashResolvedThisMove: false,
      clashChainCount: 0,
      clashChainTimer: 0,
      comboIndex: 0,
      comboStep: 0,
      comboResetTimer: 0,
      moveTime: 0,
      moveTimePrev: 0,
      hitRegistry: new Map(),
      evadedRegistry: new Set(),
      evadeDirX: Math.sin(config.spawn.yaw),
      evadeDirZ: Math.cos(config.spawn.yaw),
      specialCd: 0,
      skillCd: 0,
      ultimateEnergy: 100, defenseEnergy: 100, defenseAction: null, defenseRemaining: 0,
      defenseRefund: 0, cooldownOnEnd: null, manualGuard: false, manualEvade: false,
      stowedWeaponStates: {}, defenseRecoveryWeaponId: kit.weaponId, ultimateRecoverySec: kit.resolveUltimateMove(weaponState).cooldown,
      evadeCd: 0,
      hitFlashTimer: 0,
      hitstopTimer: 0,
      parryWindowTimer: 0,
      invulnTimer: 0,
      perfectEvadeFlash: 0,
      immobilizedTimer: 0,
      immobilizedDuration: 0,
      lastGuardHeld: false,
      buffered: null,
      moveSpeedNorm: 0,
      moveLocalX: 0,
      moveLocalZ: 0,
      kinematicFrame: idleFrame,
    });
  }

  get elapsedWorldTime(): number { return this.worldTime; }
  get pendingEchoAnalysis(): number { return this.echoJobs.length; }

  /** Latest completed information-set search, in predicted world seconds. */
  getDecisionForecast(actorId: string) {
    const fighter = this.fighters.find(f => f.config.id === actorId);
    if (!fighter) return null;
    const review = fighter.lastThreatReview;
    return { choice: fighter.choice, target: fighter.choiceTarget, takeover: { ...fighter.takeover },
      lastThreatReview: review && { ...review, considered: [...review.considered], viable: [...review.viable] },
      actions: fighter.alternatives.map(a => ({ ...a, values: [...a.values] })) };
  }

  getSnapshots(): FighterSnapshot[] {
    return this.fighters.map((f) => this.toSnapshot(f));
  }

  setHpLocked(locked: boolean): void {
    this.hpLocked = locked;
    if (locked) {
      for (const f of this.fighters) {
        if (f.state !== 'dead' && f.hp <= 0) {
          f.hp = 1;
        }
      }
    }
  }

  isHpLocked(): boolean {
    return this.hpLocked;
  }

  dispose(): void {
    this.echoJobs.length = 0;
    this.planningJobs.length = 0;
    this.history.length = 0;
    for (const f of this.dormant?.values() ?? []) f.controller.dispose?.();
    for (const f of this.fighters) {
      f.controller.dispose?.();
    }
  }

  private grantPreparation(
    f: FighterRuntime,
    prep: { id: string; label: string; duration: number; potency: number; reactive: boolean; colorHex: string },
  ): void {
    const existing = f.preparations.find((p) => p.id === prep.id);
    if (existing) {
      existing.remaining = Math.max(existing.remaining, prep.duration);
      existing.duration = prep.duration;
      existing.potency = Math.max(existing.potency, prep.potency);
    } else {
      f.preparations.push({
        id: prep.id,
        label: prep.label,
        remaining: prep.duration,
        duration: prep.duration,
        potency: prep.potency,
        reactive: prep.reactive,
        colorHex: prep.colorHex,
      });
    }
  }

  private consumePreparation(f: FighterRuntime, prepId: string): ActivePreparation | null {
    const idx = f.preparations.findIndex((p) => p.id === prepId && p.remaining > 0);
    if (idx < 0) return null;
    const [removed] = f.preparations.splice(idx, 1);
    return removed ?? null;
  }

  private buildFiveDimView(f: FighterRuntime): TargetFiveDimView {
    return {
      id: f.config.id,
      x: f.x,
      z: f.z,
      yaw: f.yaw,
      spatialFreedom: f.spatialFreedom,
      stability: clamp01(f.poise / Math.max(1, f.stats.maxPoise)),
      forcedRetreatTimer: f.forcedRetreatTimer,
      forcedRetreatDirX: f.forcedRetreatDirX,
      forcedRetreatDirZ: f.forcedRetreatDirZ,
      guardIntegrity: f.guardIntegrity,
      weaponInPosition: f.weaponInPosition,
      weaponWeight: f.kit.weight,
      hasFrontalDefense: !f.playerAction && !getCreatureProfile(f.kit.weaponId) && (f.config.encounterRole !== 'patrol' || f.state === 'guard'),
      isGuarding: f.state === 'guard',
      recoveryRemaining: f.recoveryRemaining,
      isStaggered: f.state === 'stagger',
      isHitstun: f.state === 'hitstun',
      shield: f.shield,
      maxShield: f.stats.maxShield,
      shieldOverloadTimer: f.shieldOverloadTimer,
      armor: f.armor,
      maxArmor: f.stats.maxArmor,
      hp: f.hp,
      maxHp: f.stats.maxHp,
      woundLevel: f.woundLevel,
      preparations: f.preparations,
    };
  }

  private recordStartPose(start: ArenaWorld['starts'][number]): void {
    const { actor: attacker, move, x, z, yaw } = start;
    // 捕获当年挥砍高光姿态快照（剥离局部 rootPos.z 偏移，与渲染器完全一致）
    const rawSnap = move.kinematic.evalFrame(move.kinematic.echoAt);
    const stripZ = new THREE.Matrix4().makeTranslation(0, 0, -rawSnap.rootPos.z);
    const snapshot: KinematicFrame = {
      ...rawSnap,
      rootPos: new THREE.Vector3(rawSnap.rootPos.x, rawSnap.rootPos.y, 0),
      bladeMatrix: stripZ.clone().multiply(rawSnap.bladeMatrix),
      sheathMatrix: stripZ.clone().multiply(rawSnap.sheathMatrix),
      chargeGlint: undefined,
      impactShock: undefined,
      thrustLance: undefined,
    };

    const echoArcPoints: EchoArcSamplePoint[] = [];
    const primarySw = move.kinematic.slashWindows[0];
    if (primarySw) {
      const SEGMENTS = 36;
      const t0 = primarySw.start + primarySw.tWind;
      const t1 = primarySw.start + primarySw.tSlash;
      for (let i = 0; i <= SEGMENTS; i++) {
        const u = i / SEGMENTS;
        const ts = t1 + (t0 - t1) * u;
        const bm = stripZ.clone().multiply(primarySw.sampleMatrix(ts));
        const sampled = sampleSlashWindowPoints(primarySw, bm, u);
        echoArcPoints.push({
          pIn: [sampled.pIn.x, sampled.pIn.y, sampled.pIn.z],
          pOut: [sampled.pOut.x, sampled.pOut.y, sampled.pOut.z],
        });
      }
    } else if (rawSnap.straightBladeScar) {
      const s = rawSnap.straightBladeScar;
      const perp = new THREE.Vector3(0, 0, 1).cross(s.dir);
      if (perp.lengthSq() < 1e-4) perp.set(0, 1, 0);
      else perp.normalize();
      const SEGMENTS = 18;
      for (let i = 0; i <= SEGMENTS; i++) {
        const u = i / SEGMENTS;
        const t = (u * 2 - 1) * s.halfLen;
        const centerPt = s.center.clone().addScaledVector(s.dir, t);
        const halfW = 0.014 + 0.048 * Math.sin(u * Math.PI);
        const pIn = centerPt.clone().addScaledVector(perp, -halfW);
        const pOut = centerPt.clone().addScaledVector(perp, halfW);
        echoArcPoints.push({
          pIn: [pIn.x, pIn.y, pIn.z],
          pOut: [pOut.x, pOut.y, pOut.z],
        });
      }
    } else {
      const base = new THREE.Vector3(0, 0.08, 0).applyMatrix4(snapshot.bladeMatrix);
      const tip = new THREE.Vector3(0, 0.92, 0).applyMatrix4(snapshot.bladeMatrix);
      echoArcPoints.push({
        pIn: [base.x, base.y, base.z],
        pOut: [tip.x, tip.y, tip.z],
      });
    }

    this.intentPool.push({
      id: this.nextEventId++,
      actorId: attacker.config.id,
      team: attacker.config.team,
      moveId: move.id,
      startFrame: attacker.startFrame,
      moveName: move.name,
      weaponId: attacker.kit.weaponId,
      time: this.worldTime,
      worldX: x,
      worldZ: z,
      yaw,
      echoColorHex: move.kinematic.echoColorHex,
      kinematicSnapshot: snapshot,
      echoArcPoints,
      delivery: move.delivery ?? 'melee',
      outcome: 'started',
      consumedCount: 0,
      balanceDrop: 0, guardDrop: 0, shieldDrop: 0, cornerPress: 0, retreatDirX: 0, retreatDirZ: 0,
      targetId: this.resolveLockedTargetId(attacker) ?? '',
    });

  }

  private resolveLockedTargetId(f: FighterRuntime): string | null {
    if (f.lastAttackedTargetId) {
      const prev = this.fighters.find(
        (other) =>
          other.config.id === f.lastAttackedTargetId &&
          other.config.team !== f.config.team &&
          other.state !== 'dead',
      );
      if (prev) return prev.config.id;
    }

    let bestId: string | null = null;
    let bestDist = Infinity;
    for (const other of this.fighters) {
      if (other.config.id === f.config.id || other.config.team === f.config.team || other.state === 'dead') continue;
      const d = Math.hypot(other.x - f.x, other.z - f.z);
      if (d < bestDist) {
        bestDist = d;
        bestId = other.config.id;
      }
    }
    return bestId;
  }

  private toSnapshot(f: FighterRuntime): FighterSnapshot {
    const specialMove = f.kit.resolveSpecialMove(f.weaponState, chainStep(f));
    const skillMove = f.kit.resolveSkillMove(f.weaponState);
    const ultimateMove = f.kit.resolveUltimateMove(f.weaponState);

    return {
      id: f.config.id,
      name: f.config.name,
      team: f.config.team,
      level: f.stats.level,
      attributes: { ...f.stats.attributes },
      archetypeId: f.config.build?.archetypeId ?? f.config.archetypeId,
      gearLabel: f.stats.gear.label,
      resonanceCharges: f.config.resonanceSkill ? f.resonanceCharges : undefined,
      maxFormIntegrity: f.stats.maxFormIntegrity,
      maxEchoLinks: f.stats.maxEchoLinks,
      intentMemorySec: f.stats.intentMemorySec,
      moveSpeed: f.stats.moveSpeed * injuryPace(f.scars, f.tearRemaining),
      weaponId: f.kit.weaponId,
      weaponName: f.kit.displayName,
      weaponAccentHex: f.kit.accentColorHex,
      teamColorHex: f.config.teamColorHex,
      bodyTintHex: f.config.bodyTintHex,
      controllerKind: f.config.controllerKind,
      x: f.x,
      y: f.y,
      z: f.z,
      vx: f.vx,
      vz: f.vz,
      yaw: f.yaw,
      hp: f.hp,
      maxHp: f.stats.maxHp,
      hpTrail: f.hpTrail,
      scars: f.scars, tearRemaining: f.tearRemaining,
      shield: f.shield,
      maxShield: f.stats.maxShield,
      shieldOverloadTimer: f.shieldOverloadTimer,
      armor: f.armor,
      maxArmor: f.stats.maxArmor,
      woundLevel: f.woundLevel,
      poise: f.poise,
      maxPoise: f.stats.maxPoise,
      stamina: f.stats.maxStamina,
      maxStamina: f.stats.maxStamina,
      spatialFreedom: f.spatialFreedom,
      guardIntegrity: f.guardIntegrity,
      weaponInPosition: f.weaponInPosition,
      forcedRetreatTimer: f.forcedRetreatTimer,
      forcedRetreatDirX: f.forcedRetreatDirX,
      forcedRetreatDirZ: f.forcedRetreatDirZ,
      recoveryRemaining: f.recoveryRemaining,
      valleyScore: f.valleyScore,
      takeover: { ...f.takeover },
      pendingCommand: f.buffered?.manual ? f.buffered.kind : undefined,
      preparations: f.preparations.map((p) => ({ ...p })),
      state: f.state,
      stateTime: f.stateTime,
      activeMove: f.activeMove,
      attackTransition: f.attackTransition,
      comboIndex: f.comboIndex,
      comboStep: f.comboStep,
      moveTime: f.moveTime,
      moveTimePrev: f.moveTimePrev,
      weaponState: { ...f.weaponState },
      weaponStateBadge: f.kit.getStateBadge ? f.kit.getStateBadge(f.weaponState) : null,
      specialCd: f.cooldownOnEnd?.slot === 'special' ? f.cooldownOnEnd.seconds : f.specialCd,
      specialMaxCd: specialMove.cooldown,
      specialMoveLabel: shortMoveLabel(specialMove.name, '特攻'),
      skillCd: f.cooldownOnEnd?.slot === 'skill' ? f.cooldownOnEnd.seconds : f.skillCd,
      skillMaxCd: Number((skillMove.cooldown * f.stats.skillCooldownScale).toFixed(2)),
      skillMoveLabel: shortMoveLabel(skillMove.name, '战技'),
      ultimateCd: (100 - f.ultimateEnergy) * f.ultimateRecoverySec / 100,
      defenseRecoveryWeaponId: f.defenseRecoveryWeaponId,
      ultimateRecoverySec: f.ultimateRecoverySec,
      defenseRefundPending: f.defenseRefund,
      ultimateMaxCd: ultimateMove.cooldown,
      ultimateEnergy: f.ultimateEnergy,
      defenseEnergy: f.defenseEnergy,
      defenseLabel: getWeaponDefense(f.kit.weaponId).label,
      defensePhase: f.defenseAction === 'waiting' ? 'waiting' : f.defenseAction ? 'active' :
        f.defenseEnergy >= 100 ? 'ready' : 'recovering',
      weaponOrder: [...f.config.weaponOrder!],
      stowedWeaponStates: Object.fromEntries(Object.entries(f.stowedWeaponStates).map(([id, state]) => [id, { ...state }])),
      ultimateMoveLabel: f.kit.weaponId === VECTOR_DUALS && f.weaponState.offhandDeployed && f.activeMove?.slot !== 'ultimate'
        ? '召回副剑' : shortMoveLabel(ultimateMove.name, '大招'),
      evadeCd: f.cooldownOnEnd?.slot === 'evade' ? f.cooldownOnEnd.seconds : f.evadeCd,
      lockedTargetId: this.resolveLockedTargetId(f),
      instinctTargetId: f.state === 'attack' ? f.activeInstinctTargetId :
        (f.previousInput?.instinct && f.choiceTarget) || undefined,
      bulletTimeActive: this.bulletTimeActive,
      hitFlashTimer: f.hitFlashTimer,
      hitstopTimer: f.hitstopTimer,
      parryWindowTimer: f.parryWindowTimer,
      invulnTimer: f.invulnTimer,
      perfectEvadeFlash: f.perfectEvadeFlash,
      immobilizedTimer: f.immobilizedTimer,
      immobilizedDuration: f.immobilizedDuration,
      immobilizedColorHex: f.immobilizedColorHex,
      kinematicFrame: f.kinematicFrame,
      wallDist: f.wallDist,
    };
  }

  private applyStatePatch(f: FighterRuntime, patch?: Partial<WeaponBlackboard>): void {
    if (!patch) return;
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) f.weaponState[k] = v;
    }
  }

  private pushPulse(
    kind: WorldVfxPulse['kind'],
    pos: THREE.Vector3,
    duration: number,
    colorHex: string,
    scale = 1.0,
    tangentYaw?: number,
    sound?: WorldVfxPulse['sound'],
  ): void {
    if (this.branch) return;
    const id = this.nextEventId++;
    this.pulses.push({ id, kind, pos: pos.clone(), age: 0, duration, colorHex, scale, seed: id * 1.37, tangentYaw, sound });
  }

  private pushCallout(
    x: number,
    y: number,
    z: number,
    text: string,
    colorHex: string,
    scale = 1.0,
    subText?: string,
  ): void {
    if (this.branch) return;
    this.callouts.push({
      id: this.nextEventId++,
      worldX: x + (Math.random() - 0.5) * 0.25,
      worldY: y,
      worldZ: z + (Math.random() - 0.5) * 0.25,
      text,
      subText,
      colorHex,
      age: 0,
      duration: 0.96,
      scale,
    });
  }

  private addCameraShake(amp: number): void {
    this.cameraShake = Math.min(0.48, Math.max(this.cameraShake, amp));
  }

  private fork(): ArenaWorld {
    const copy = new ArenaWorld(this.arenaRadius, this.terrain);
    copy.branch = true;
    copy.worldTime = this.worldTime;
    copy.frameNo = this.frameNo;
    copy.winnerTeam = this.winnerTeam;
    copy.hpLocked = this.hpLocked;
    copy.nextEventId = this.nextEventId;
    for (const f of this.fighters) {
      copy.fighters.push({ ...f, weaponState: { ...f.weaponState }, buffered: f.buffered && { ...f.buffered },
        preparations: f.preparations.map(p => ({ ...p })), evadedRegistry: new Set(f.evadedRegistry),
        hitRegistry: new Map(Array.from(f.hitRegistry, ([key, ids]) => [key, new Set(ids)])) });
    }
    copy.projectiles.push(...this.projectiles.map(p => ({ ...p, hitTargetIds: new Set(p.hitTargetIds) })));
    return copy;
  }

  /** One world-time transition, shared by the live match, planning, and intervention replays. */
  private advanceCombat(inputs: FighterInput[], dt: number, fxDt = dt, rawDt = dt): void {
    this.worldTime += dt;
    this.frameNo++;
    this.strikes.length = 0;
    this.starts.length = 0;
    for (let i = 0; i < this.fighters.length; i++) {
      const f = this.fighters[i]!;
      const input = this.suppressed.size ? this.interveneMotion(f, inputs[i]!) : inputs[i]!;
      const previous = f.state;
      this.updateFighter(f, input, dt, fxDt, rawDt);
      if (!this.branch && (f.state === 'evade' || f.state === 'guard' || f.state === 'move')) {
        const speed = Math.hypot(input.moveX, input.moveZ);
        const turn = f.state === 'move' && speed > 0.1 &&
          (input.moveX * f.motionX + input.moveZ * f.motionZ) / speed < Math.SQRT1_2;
        if (previous !== f.state || turn) {
          f.motionX = speed ? input.moveX / speed : 0;
          f.motionZ = speed ? input.moveZ / speed : 0;
          this.recordMotion(f);
        }
      }
      f.previousInput = input;
    }
    this.resolveFighterSeparation();
    for (const f of this.fighters) {
      if (f.kit.weaponId === VECTOR_DUALS) updateAnchorDistance(f.weaponState, f);
    }
    if (!this.branch) this.updateSpatialAndValleyMetrics();
    if (this.winnerTeam === null) this.resolveCombatHits();
    this.stepProjectiles(dt);
    if (this.terrain?.healingRateAt) {
      const hero = this.fighters.find(f => f.config.controllerKind === 'player');
      if (hero && hero.state !== 'dead' && hero.hp < hero.stats.maxHp) {
        const rate = this.terrain.healingRateAt(hero.x, hero.z);
        if (rate > 0) {
          hero.hp = Math.min(hero.stats.maxHp, hero.hp + hero.stats.maxHp * rate * dt);
          hero.hpTrail = Math.max(hero.hpTrail, hero.hp);
          hero.woundLevel = computeWoundLevel(hero.hp, hero.stats.maxHp);
        }
      }
    }
  }

  private recordMotion(f: FighterRuntime): void {
    this.evaluateFighterVisualPose(f);
    this.intentPool.push({ id: this.nextEventId++, actorId: f.config.id, team: f.config.team,
      moveId: '@' + f.state, moveName: f.state === 'guard' ? '架防' : f.state === 'evade' ? '垫步' : '走位',
      startFrame: this.frameNo, weaponId: f.kit.weaponId, time: this.worldTime, worldX: f.x, worldZ: f.z,
      yaw: f.yaw, echoColorHex: f.kit.accentColorHex, kinematicSnapshot: f.kinematicFrame,
      outcome: 'started', consumedCount: 0, balanceDrop: 0, guardDrop: 0, shieldDrop: 0,
      cornerPress: 0, retreatDirX: 0, retreatDirZ: 0, targetId: this.resolveLockedTargetId(f) ?? '' });
  }

  // Removing a sustained steering/guard decision must also remove its following held samples.
  private interveneMotion(f: FighterRuntime, input: FighterInput): FighterInput {
    const key = this.frameNo + '|' + f.config.id + '|@';
    if (this.suppressed.has(key + 'move') || this.suppressed.has(key + 'guard')) {
      this.maskedMotion.set(f.config.id, { guard: input.guardHeld, x: input.moveX, z: input.moveZ,
        previous: f.previousInput ?? rest(f.yaw) });
    }
    const mask = this.maskedMotion.get(f.config.id);
    if (!mask) return input;
    const magnitude = Math.hypot(mask.x, mask.z) * Math.hypot(input.moveX, input.moveZ);
    const continued = mask.guard ? input.guardHeld :
      magnitude > 0 && mask.x * input.moveX + mask.z * input.moveZ >= magnitude * Math.SQRT1_2;
    if (!continued) { this.maskedMotion.delete(f.config.id); return input; }
    return { ...input, guardHeld: mask.previous.guardHeld, moveX: mask.previous.moveX, moveZ: mask.previous.moveZ };
  }

  private contactContext(attacker: FighterRuntime, target: FighterRuntime, move: CombatMoveDef,
    origin: { x: number; z: number } = attacker): ContactContext {
    const deficits = computeFiveDimDeficits(origin.x, origin.z, this.buildFiveDimView(target));
    const consumed = attacker.preparations.filter(p => !p.reactive && (move.consumesPreps?.includes(p.id)
      || (p.id === 'clash_dominance' && (move.heavyBreak || move.slot !== 'light'))));
    return { deficits, consumedPrepIds: consumed.map(p => p.id),
      preparationMult: 1 + consumed.reduce((sum, p) => sum + p.potency, 0) };
  }

  private moveForChoice(f: FighterRuntime, choice: Choice): CombatMoveDef | undefined {
    switch (choice) {
      case 'lightPressed': return f.kit.resolveLightMove?.(chainStep(f) ? f.comboIndex : 0, f.weaponState).move ??
        f.kit.lightCombo[(chainStep(f) ? f.comboIndex : 0) % f.kit.lightCombo.length];
      case 'specialPressed': return f.kit.resolveSpecialMove(f.weaponState, chainStep(f));
      case 'skillPressed': return f.kit.resolveSkillMove(f.weaponState);
      case 'ultimatePressed': return f.kit.weaponId === VECTOR_DUALS && f.weaponState.offhandDeployed
        ? f.kit.resolveSpecialMove(f.weaponState) : f.kit.resolveUltimateMove(f.weaponState);
    }
  }

  /** Aim at the target's expected position during an authored contact window. */
  private attackAim(f: FighterRuntime, enemy: FighterRuntime, move: CombatMoveDef): number | undefined {
    const dx = enemy.x - f.x, dz = enemy.z - f.z;
    if (this.terrain && !this.terrain.lineOpen(f.x, f.z, enemy.x, enemy.z)) return;
    const npcWindup = f.config.controllerKind === 'player' ? 0 : windupBoundary(move);
    const startupDelay = 1 / injuryPace(f.scars, f.tearRemaining) - 1;
    const secondsAt = (t: number) => {
      const windup = Math.min(t, npcWindup), startup = Math.min(t, move.startupSec);
      const npcDelay = 1 / .72 - 1;
      return t + windup * npcDelay + (startup + Math.min(windup, startup) * npcDelay) * startupDelay;
    };
    const projectEnemy = (seconds: number) => {
      const drift = enemy.state === 'move' || enemy.state === 'guard' ? seconds : (1 - Math.exp(-10 * seconds)) / 10;
      return this.bound(enemy.x + enemy.vx * drift, enemy.z + enemy.vz * drift, enemy.stats.radius);
    };
    for (const hw of move.kinematic.hitWindows) {
      const vector = isVectorAttack(move);
      const { tStart, tEnd } = vector ? hw : resolveEffectiveHitWindowSpan(move.kinematic, hw);
      const shot = hw.spawnProjectiles ?? (move.delivery === 'projectile' ? projectileSpec(move, hw) : undefined);
      // Each projectile is emitted once when its window opens; a melee volume persists.
      const samples = shot ? [tStart] : [tStart, (tStart + tEnd) / 2, tEnd];
      for (const t of samples) {
        const travel = vector ? 0 : (rootOffset(move, Math.min(t, move.lungeEndAt)) - rootOffset(move, 0)) * move.lungeScale;
        const flight = shot ? Math.max(0, Math.hypot(dx, dz) - travel - (shot.spawnForward ?? 0.85) - 0.16) / Math.max(1.5, shot.speed) : 0;
        // Locomotion persists; hit recoil and residual velocity decay in the combat kernel.
        const projected = projectEnemy(secondsAt(t) + flight);
        const x = projected.x - f.x, z = projected.z - f.z, distance = Math.hypot(x, z);
        const yaw = Math.atan2(x, z);
        const step = Math.min(travel, Math.max(0, distance - f.stats.radius - enemy.stats.radius - 0.08));
        const origin = { x: f.x + Math.sin(yaw) * step, z: f.z + Math.cos(yaw) * step, yaw };
        if (this.terrain && !this.terrain.lineOpen(f.x, f.z, projected.x, projected.z)) continue;
        if (vector) {
          const board = { ...f.weaponState, vdStartX: f.x, vdStartZ: f.z, vdStartYaw: yaw,
            vdAnchorX: Number(f.weaponState.offhandX ?? f.x), vdAnchorZ: Number(f.weaponState.offhandZ ?? f.z) };
          if (move.id === 'vd_throw') {
            board.vdAnchorX = f.x + VECTOR_THROW_RANGE * Math.sin(yaw);
            board.vdAnchorZ = f.z + VECTOR_THROW_RANGE * Math.cos(yaw);
          } else if (move.id === 'vd_catch' || move.id === 'vd_ultimate') {
            resetVectorAim(board);
            for (const phase of move.id === 'vd_catch' ? PICKUP_AIM_PHASES : ULTIMATE_AIM_PHASES) {
              if (phase <= t) aimVectorPhase(move.id, board, phase,
                move.id === 'vd_catch' ? projectEnemy(secondsAt(phase)) : projected);
            }
          }
          const root = vectorRootPosition(move, board, t);
          const actual = this.moveOnFloor(f, root.x - f.x, root.z - f.z);
          const attackTransition = poseWeight(tStart) && f.state === 'attack' && f.activeMove
            ? captureAttackTransition(attackPose(f.activeMove, f.weaponState, f.moveTime, f),
              attackPose(move, board, 0, { x: f.x, z: f.z, yaw }), f.yaw - yaw) : undefined;
          const hit = vectorContact(move, board, hw, Math.max(tStart, t - (tEnd - tStart) / 2), t,
            { ...actual, yaw, attackTransition }, t, projected, enemy.stats.radius);
          if (hit && (!this.terrain || this.terrain.lineOpen(hit.hilt.x, hit.hilt.z, projected.x, projected.z))) return yaw;
          continue;
        }
        if (shot) {
          const along = distance - step - (shot.spawnForward ?? 0.85) - 0.16;
          const speed = Math.max(1.5, shot.speed);
          const lifetime = shot.lifetimeSec ?? shot.maxRange / speed;
          const radius = enemy.stats.radius + shot.radius + 0.12;
          if (along < -radius || along > speed * lifetime + radius) continue;
          if ((shot.spawnHeight ?? 1.08) - 0.5 * (shot.gravity ?? 0) * (Math.max(0, along) / speed) ** 2 <= 0.05) continue;
          // Orient an actual pellet in a spread towards the target.
          const angles = shot.fanAnglesRad;
          const fan = angles?.length ? angles.reduce((a, b) => Math.abs(a) <= Math.abs(b) ? a : b) : 0;
          return yaw - fan;
        }
        if (this.testHitWindow(origin, { x: projected.x, z: projected.z, stats: enemy.stats }, hw).hit) return yaw;
      }
    }
  }

  private directedIntent(choice: Choice, f: FighterRuntime, enemy: FighterRuntime, first: boolean) {
    const move = this.moveForChoice(f, choice);
    if (move?.kinematic.hitWindows.length && (first || !f.activeMove)) {
      const yaw = this.attackAim(f, enemy, move);
      if (yaw !== undefined) {
        const command = intent(choice, Math.sin(yaw), Math.cos(yaw), first);
        command.targetId = enemy.config.id;
        return command;
      }
      choice = Math.hypot(enemy.x - f.x, enemy.z - f.z) < move.minReach ? 'retreat' : 'approach';
    }
    const p = choice === 'approach' && this.terrain ? this.terrain.nextStep(f.x,f.z,enemy.x,enemy.z) : enemy;
    return intent(choice, p.x - f.x, p.z - f.z, first);
  }

  private enemies(f: FighterRuntime): FighterRuntime[] {
    return this.fighters.filter(e => e.config.team !== f.config.team && e.state !== 'dead')
      .sort((a, b) => Math.hypot(a.x - f.x, a.z - f.z) - Math.hypot(b.x - f.x, b.z - f.z));
  }

  /** Expedition controllers schedule their own skills, then check range with the shared combat model. */
  aimNpcAttack(actorId: string, targetId: string, choice: 'lightPressed' | 'skillPressed' | 'ultimatePressed'): FighterInput {
    const actor = this.fighters.find(f => f.config.id === actorId);
    const target = this.fighters.find(f => f.config.id === targetId);
    if (!actor || !target || target.state === 'dead' || target.config.team === actor.config.team) return rest(actor?.yaw ?? 0);
    return this.directedIntent(choice, actor, target, true);
  }

  private resolveEchoes(): void {
    for (const start of this.starts) this.recordStartPose(start);
    const analyzed = new Set<string>();
    for (const strike of this.strikes) {
      const key = JSON.stringify([strike.actor, strike.start, strike.target, strike.window, strike.effect]);
      if (analyzed.has(key)) continue;
      analyzed.add(key);
      const actor = this.fighters.find(f => f.config.id === strike.actor)!;
      const target = this.fighters.find(f => f.config.id === strike.target)!;
      const sources = new Set(this.fighters.filter(f => f.config.team !== target.config.team).map(f => f.config.team));
      const candidates = eligibleIntents(this.intentPool, sources, this.worldTime, strike.start,
        this.history[0]?.before.frameNo ?? Infinity, actor.stats.intentMemorySec, actor.stats.maxEchoLinks);
      if (!candidates.length) continue;
      const first = this.history.findIndex(h => h.before.frameNo + 1 === candidates[0]!.startFrame);
      if (first < 0) continue;
      const ending = this.fork();
      const finalPose = this.intentPool.find(n => n.actorId === strike.actor && n.startFrame === strike.start && n.moveId === strike.move);
      this.echoJobs.push(this.attribute(strike, candidates, this.history.slice(), first, ending, finalPose));
    }
    // Budget in replay transitions, independent of the machine clock. Analysis cannot stall one hit frame.
    for (let budget = 96; budget > 0 && this.echoJobs.length; budget--) {
      if (this.echoJobs[0]!.next().done) this.echoJobs.shift();
    }
  }

  private *attribute(strike: Strike, candidates: CausalIntentNode[], frames: DecisionFrame[], first: number,
    ending: ArenaWorld, finalPose: CausalIntentNode | undefined): Generator<void, void> {
    if (!(yield* this.replayStrike(strike, [], first, frames, ending, finalPose))) return;
    const effects = new Map<number, number>();
    const full = (1 << candidates.length) - 1;
    effects.set(full, 1);
    const masks = new Set<number>();
    marginalCredits(candidates.length, mask => { if (mask !== full) masks.add(mask); return 0; });
    for (const mask of masks) {
      const excluded = candidates.filter((_, i) => !(mask & (1 << i)));
      const begin = frames.findIndex(h => h.before.frameNo + 1 === excluded[0]!.startFrame);
      effects.set(mask, yield* this.replayStrike(strike, excluded, begin, frames, ending, finalPose));
    }
    const shares = marginalCredits(candidates.length, mask => effects.get(mask)!);
    const links = candidates.map((intent, i) => ({ intent, contribution: shares[i]!, channel: 'window_compress' as const }))
      .filter(link => link.contribution > 0.05).sort((a, b) => b.contribution - a.contribution);
    if (!links.length) return;
    const isConvergence = strike.effect === 'kill' || strike.effect === 'stagger' || strike.effect === 'overload';
    this.triggerEchoFlashes({ links, isConvergence, echoTier: isConvergence ? 3 : links.length > 1 ? 2 : 1 }, strike.point);
  }

  private *replayStrike(goal: Strike, excluded: CausalIntentNode[], first: number, frames: DecisionFrame[],
    ending: ArenaWorld, finalPose?: CausalIntentNode): Generator<void, number> {
    if (first < 0) return 1;
    const replay = frames[first]!.before.fork();
    replay.history = frames.slice(0, first);
    for (const n of excluded) replay.suppressed.add(n.startFrame + '|' + n.actorId + '|' + n.moveId);
    const actorIndex = replay.fighters.findIndex(f => f.config.id === goal.actor);
    const startTime = frames.find(frame => frame.before.frameNo + 1 === goal.start)?.before.worldTime;
    if (startTime === undefined) return 0;
    const last = frames[frames.length - 1]!;
    const followThrough = last.raw.map(cmd => ({ ...rest(cmd.aimYaw), hasAim: cmd.hasAim,
      moveX: cmd.moveX, moveZ: cmd.moveZ, guardHeld: cmd.guardHeld, holdInstinct: cmd.holdInstinct }));
    const timingSlack = 0.075;
    for (let k = first; k < frames.length || replay.worldTime < ending.worldTime + timingSlack; k++) {
      // Allow a displaced contact to land a few simulation ticks later with the same intent.
      const h: DecisionFrame = frames[k] ?? { before: ending, raw: followThrough, dt: 1 / 60, fxDt: 1 / 60, rawDt: 1 / 60 };
      yield;
      // The first checkpoint already contains its external adjustments.
      if (k !== first) for (const effect of h.externalEnergy ?? []) {
        const fighter = replay.fighters.find(f => f.config.id === effect.fighterId);
        if (fighter) replay.gainEnergy(fighter, effect.pool, effect.points);
      }
      const before = replay.fighters.some(f => f.controller.useInstinct) ? replay.fork() : undefined;
      const inputs = replay.chooseInputs(h.raw, h.before, frames);
      // Probe the actual finishing command on its original beat; the normal cancellation
      // and weapon-state resolver can still reject it or produce a different move.
      if (k < frames.length && h.before.frameNo + 1 === goal.start) {
        const original = finalPose;
        const finished = frames[k + 1]?.before.fighters[actorIndex] ?? ending.fighters[actorIndex]!;
        const slot = finished.activeMove?.id === goal.move ? finished.activeMove.slot : undefined;
        // Recorded player orders already pass through their real buffer and response delay.
        // Only reproduce an automatic finisher here, preserving ownership on manual follow-ups.
        if (slot && original && !finished.playerAction) {
          const cmd = rest(original.yaw);
          cmd.hasAim = true;
          cmd.instinct = true;
          cmd[(slot + 'Pressed') as 'lightPressed'] = true;
          inputs[actorIndex] = cmd;
        }
      }
      if (before) replay.history.push({ ...h, before });
      replay.advanceCombat(inputs, h.dt, h.fxDt, h.rawDt);
      if (Math.abs(replay.worldTime - ending.worldTime) > timingSlack) continue;
      if (replay.strikes.some(s => {
        if (s.actor !== goal.actor || s.target !== goal.target || s.move !== goal.move || s.window !== goal.window) return false;
        if (s.effect !== goal.effect && s.effect !== 'kill') return false;
        const offset = s.start - frames[0]!.before.frameNo - 1;
        const issued = frames[offset]?.before.worldTime;
        return issued !== undefined && Math.abs(issued - startTime) <= timingSlack;
      })) return 1;
    }
    return 0;
  }

  private observedWorld(index: number): ArenaWorld {
    const view = this.fork();
    const self = this.fighters[index]!;
    // Observe completed cues after sensory latency. The enemy's queued input is private.
    for (let j = 0; j < view.fighters.length; j++) {
      if (j === index) continue;
      const opponent = this.fighters[j]!;
      const delay = Math.max(0.045, 0.15 + (opponent.stats.attributes.charisma - self.stats.attributes.perception) * 0.008);
      const past = this.observationAt(this.worldTime - delay);
      const seen = past?.fighters[j];
      if (seen) {
        const f = view.fighters[j]!;
        Object.assign(f, seen, { buffered: null, weaponState: { ...seen.weaponState },
          preparations: seen.preparations.map(p => ({ ...p })), evadedRegistry: new Set(seen.evadedRegistry),
          hitRegistry: new Map(Array.from(seen.hitRegistry, ([key, ids]) => [key, new Set(ids)])) });
      }
      const observed = view.fighters[j]!;
      observed.buffered = null;
      if (observed.config.team !== self.config.team) observed.activeMove = visibleMove(observed);
    }
    return view;
  }

  private observationAt(time: number, frames = this.history): ArenaWorld | undefined {
    let lo = 0, hi = frames.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (frames[mid]!.before.worldTime <= time) lo = mid + 1;
      else hi = mid;
    }
    return frames[Math.max(0, lo - 1)]?.before;
  }

  private visibleChoice(f: FighterRuntime): Choice {
    if (f.state === 'guard') return 'guardHeld';
    if (f.state === 'evade') return 'evadePressed';
    const move = visibleMove(f);
    if (move) return (move.slot + 'Pressed') as Choice;
    return f.state === 'move' ? 'approach' : 'wait';
  }

  /** Dirichlet posterior over observed replies, conditioned on an ally already attacking. */
  private hypotheses(view: ArenaWorld, observer: FighterRuntime): Choice[][][] {
    return [0.25, 0.75].map(quantile => view.fighters.map((other, j) => {
      const counts = [new Map<Choice, number>(), new Map<Choice, number>()];
      for (const group of counts) {
        group.set('wait', 1);
        group.set('lightPressed', 1);
        group.set('specialPressed', 1);
      }
      const lastVisible = this.worldTime - Math.max(0.045, 0.15 +
        (other.stats.attributes.charisma - observer.stats.attributes.perception) * 0.008);
      let previous = '';
      for (let k = this.history.length - 1; k >= 0; k--) {
        const world = this.history[k]!.before;
        if (world.worldTime > lastVisible) continue;
        if (world.worldTime < lastVisible - observer.stats.intentMemorySec) break;
        const actor = world.fighters[j];
        if (!actor) continue;
        const choice = this.visibleChoice(actor);
        const tag = actor.startFrame + '/' + actor.state + '/' + choice;
        if (tag === previous) continue;
        previous = tag;
        const together = world.fighters.some(f => f !== actor && f.config.team === actor.config.team && f.state === 'attack');
        const group = counts[Number(together)]!;
        group.set(choice, (group.get(choice) ?? 0) + 1);
      }
      return counts.map(group => {
        let mass = quantile * [...group.values()].reduce((a, b) => a + b, 0);
        for (const [choice, count] of group) {
          mass -= count;
          if (mass <= 0) return choice;
        }
        return 'lightPressed';
      });
    }));
  }

  private referenceInput(f: FighterRuntime, replies: Choice[]): FighterInput {
    let enemy: FighterRuntime | undefined;
    let closest = Infinity;
    for (const e of this.fighters) {
      if (e.config.team === f.config.team || e.state === 'dead') continue;
      const d = (e.x - f.x) ** 2 + (e.z - f.z) ** 2;
      if (d < closest) { closest = d; enemy = e; }
    }
    if (!enemy) return rest(f.yaw);
    const paired = this.fighters.some(g => g !== f && g.config.team === f.config.team && g.state === 'attack');
    const choice = replies[Number(paired)]!;
    const command = this.directedIntent(choice,f,enemy,!f.activeMove && !f.buffered);
    command.instinct = true;
    return command;
  }

  private outcomeFeatures(team: number): number[] {
    const result = [0, 0, 0, 0, 0];
    for (const f of this.fighters) {
      if (f.state === 'dead') continue;
      const sign = f.config.team === team ? 1 : -1;
      result[0]! += sign;
      result[1]! += sign * f.hp / f.stats.maxHp;
      result[2]! += sign * f.shield / Math.max(1, f.stats.maxShield);
      result[3]! += sign * f.armor / Math.max(1, f.stats.maxArmor);
      result[4]! += sign * f.poise / f.stats.maxPoise;
    }
    return result;
  }

  private teamValue(team: number): number {
    const live = this.fighters.filter(f => f.state !== 'dead');
    if (!live.length) return 0.5;
    if (live.every(f => f.config.team === team)) return 1;
    if (live.every(f => f.config.team !== team)) return 0;
    const score = this.outcomeFeatures(team).reduce((sum, v, i) => sum + v * leafModel.weights[i]!, 0);
    return 1 / (1 + Math.exp(-score));
  }

  /** Offline leaf supervision from terminal outcomes of reactive, legal reference policies. */
  sampleReferenceMatch(seed: number): { samples: number[][]; outcome: number | null } {
    const w = this.fork(), team = w.fighters[0]!.config.team;
    const samples: number[][] = [];
    const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
    const repertoire: Choice[] = ['lightPressed','specialPressed','skillPressed','ultimatePressed','left','guardHeld','evadePressed'];
    let profiles: Choice[][] = [];
    for (let tick = 0; tick < 1500; tick++) {
      if (tick % 12 === 0) {
        profiles = w.fighters.map(() => [0, 1].map(() => repertoire[Math.floor(next() * repertoire.length)]!));
        samples.push(w.outcomeFeatures(team));
      }
      w.advanceCombat(w.fighters.map((f, i) => w.referenceInput(f, profiles[i]!)), 0.04);
      const teams = new Set(w.fighters.filter(f => f.state !== 'dead').map(f => f.config.team));
      if (teams.size <= 1) return { samples, outcome: !teams.size ? 0.5 : Number(teams.has(team)) };
    }
    return { samples: [], outcome: null };
  }

  private *plan(index: number): Generator<void, void> {
    const live = this.fighters[index]!;
    // A search spans several display frames. Its root and observations are immutable.
    const f = { ...live };
    const view = this.observedWorld(index);
    const self = view.fighters[index]!;
    const targets = view.enemies(self);
    if (!targets.length) return;
    const beliefs = this.hypotheses(view, self);
    f.replyModels = beliefs;
    const choices: Choice[] = ['approach', 'retreat', 'wait', 'left', 'right', 'guardHeld', 'lightPressed'];
    // Only an arena opponent can supply its own skill choices. Expedition inhabitants have authored moves.
    const tactics = self.config.controllerKind === 'ai' && !self.config.encounterRole ? self.controller.tacticalCommands : undefined;
    for (const command of tactics ?? []) {
      const recall = command === 'ultimatePressed' && self.kit.weaponId === VECTOR_DUALS && self.weaponState.offhandDeployed;
      const ready = recall ? self.specialCd <= 0 : command === 'ultimatePressed' ? self.ultimateEnergy >= 100 :
        command === 'skillPressed' ? self.skillCd <= 0 : self.specialCd <= 0;
      if (!ready) continue;
      if ((command === 'weaponSwitchPressed' || command === 'weaponReloadPressed') && !self.kit.resolveUtilityMove) continue;
      choices.push(command);
    }
    if (self.evadeCd <= 0) choices.push('evadePressed','evadeRight','evadeBack');
    const horizon = Math.min(1.45, 0.56 + self.stats.attributes.intelligence * 0.038);
    let best = -Infinity, deferred = -Infinity;
    const plans: { choice: Choice; target: string; values: number[]; responseRate: number; firstEffectSec: number | null }[] = [];
    const delayed: { run: (delay: number) => number; score: number }[] = [];
    // Paired branches share beliefs, horizon and contact math. A later takeover may also elect to wait.
    // All attackers take part in every rollout. Aim alternatives need only include targets
    // reachable within the search horizon, plus the closest opponent to approach.
    const reach = Math.max(self.kit.lightCombo[self.comboIndex % self.kit.lightCombo.length]!.reach,
      choices.includes('ultimatePressed') ? this.moveForChoice(self, 'ultimatePressed')!.reach : 0,
      choices.includes('skillPressed') ? self.kit.resolveSkillMove(self.weaponState).reach : 0,
      choices.includes('specialPressed') ? self.kit.resolveSpecialMove(self.weaponState, chainStep(self)).reach : 0);
    const aims = targets.filter((e, j) => j === 0 || Math.hypot(e.x-self.x,e.z-self.z) <= reach + self.stats.moveSpeed * horizon);
    for (const target of aims.slice(0, 1 + Math.floor(self.stats.attributes.intelligence / 14))) {
      const ti = view.fighters.indexOf(target);
      for (const choice of choices) {
        const candidate = this.moveForChoice(self, choice);
        if (candidate?.kinematic.hitWindows.length && view.attackAim(self, target, candidate) === undefined) continue;
        const run = (delay: number): number => {
          let total = 0;
          const values: number[] = [];
          const responses: number[] = [];
          for (const replies of beliefs) {
            const w = view.fork();
            let dispatched = false;
            let approachTime = 0;
            let effectTime: number | null = null;
            for (let elapsed = 0; elapsed < horizon; elapsed += 0.05) {
              const commands = w.fighters.map((g, j) => {
                if (j !== index || (dispatched && elapsed >= delay + 0.36)) return w.referenceInput(g, replies[j]!);
                if (elapsed + 1e-6 < delay) {
                  const e = w.fighters.find(enemy => enemy.config.id === f.choiceTarget) ?? w.fighters[ti]!;
                  return { ...this.directedIntent(f.choice,g,e,elapsed === 0), instinct: true };
                }
                const e = w.fighters[ti]!;
                const cmd = this.directedIntent(choice,g,e,!dispatched);
                if (!dispatched) {
                  if (candidate?.kinematic.hitWindows.length) w.contactProbe = { actor: g.config.id, target: e.config.id, move: candidate };
                }
                dispatched = true;
                cmd.instinct = true;
                return cmd;
              });
              w.advanceCombat(commands, 0.05);
              const actor = w.fighters[index]!, opponent = w.fighters[ti]!;
              const gap = Math.hypot(actor.x - opponent.x, actor.z - opponent.z) - actor.kit.lightCombo[0]!.reach;
              approachTime += 0.05 * Math.max(0, gap) / actor.stats.moveSpeed;
              if (!dispatched || effectTime !== null) continue;
              const g = w.fighters[index]!;
              const cmd = commands[index]!;
              const moving = ['left','right','approach','retreat'].includes(choice) && g.state === 'move';
              const attacking = w.contactProbe?.touched;
              const utility = (choice === 'weaponSwitchPressed' || choice === 'weaponReloadPressed') &&
                Object.keys(g.weaponState).some(key => g.weaponState[key] !== self.weaponState[key]);
              if (dispatched && effectTime === null && (moving || attacking || utility ||
                (choice === 'guardHeld' && g.state === 'guard') || (choice.startsWith('evade') && g.state === 'evade') ||
                (choice === 'wait' && !g.activeMove && !cmd.guardHeld))) effectTime = elapsed + 0.05;

            }
            const contact = w.contactProbe?.touched ? 1 - clamp01((effectTime ?? horizon) / horizon) : 0;
            // Prefer earlier contact and less time outside striking distance when outcomes are similar.
            const value = w.teamValue(self.config.team) + 0.01 * contact - 0.012 * approachTime / horizon;
            total += value;
            values.push(value);
            if (effectTime !== null) responses.push(effectTime);
          }
          if (!delay) plans.push({ choice, target: target.config.id, values, responseRate: responses.length / beliefs.length,
            firstEffectSec: responses.length ? Math.min(...responses) : null });
          return total / beliefs.length;
        };
        const now = run(0);
        if (now > best) { best = now; f.choice = choice; f.choiceTarget = target.config.id; }
        delayed.push({ run, score: now });
        yield;
      }
    }
    f.alternatives = plans;
    for (const candidate of delayed.sort((a, b) => b.score - a.score).slice(0, 3)) {
      deferred = Math.max(deferred, candidate.run(0.25));
      yield;
    }
    f.takeover = { now: clamp01(Math.max(best, deferred)), delayed: clamp01(deferred), delaySec: 0.25 };
    live.valleyScore = 1 - f.takeover.delayed;
    live.takeover = f.takeover;
    live.choice = f.choice;
    live.choiceTarget = f.choiceTarget;
    live.alternatives = f.alternatives;
    live.replyModels = f.replyModels;
  }

  // Local policy approximation for interventions. Reweight the saved first-action values
  // against the branch observation; never invoke a nested search while attributing a strike.
  private followRecordedPolicy(index: number, recorded: ArenaWorld, frames: DecisionFrame[]): void {
    const f = this.fighters[index]!, factual = recorded.fighters[index]!;
    f.choice = factual.choice;
    f.choiceTarget = factual.choiceTarget;
    const plans = factual.alternatives;
    if (!plans.length) return;
    f.alternatives = plans;
    const logLikelihood = [0, 0];
    for (let j = 0; j < this.fighters.length; j++) {
      if (j === index) continue;
      const offset = Math.max(0.045, 0.15 + (this.fighters[j]!.stats.attributes.charisma - f.stats.attributes.perception) * 0.008);
      const view = this.observationAt(this.worldTime - offset) ?? this;
      const original = this.observationAt(this.worldTime - offset, frames) ?? recorded;
      const g = view.fighters[j]!, observed = this.visibleChoice(g), actual = this.visibleChoice(original.fighters[j]!);
      if (observed === actual) continue;
      const paired = Number(view.fighters.some(o => o !== g && o.config.team === g.config.team && o.state === 'attack'));
      for (let k = 0; k < 2; k++) {
        const predicted = factual.replyModels[k]?.[j]?.[paired];
        logLikelihood[k]! += Math.log(3) * (Number(observed === predicted) - Number(actual === predicted));
      }
    }
    if (logLikelihood[0] === logLikelihood[1]) return;
    const mass = 1 / (1 + Math.exp(logLikelihood[0]! - logLikelihood[1]!));
    let best = -Infinity;
    for (const plan of plans) {
      const enemy = this.fighters.find(e => e.config.id === plan.target);
      if (!enemy || enemy.state === 'dead') continue;
      const score = plan.values[0]! * (1 - mass) + plan.values[1]! * mass;
      if (score > best) { best = score; f.choice = plan.choice; f.choiceTarget = plan.target; }
    }
  }

  private advancePlanning(dt: number): void {
    if (this.winnerTeam !== null || (this.terrain && this.fighters.length === 1)) { this.planningJobs.length = 0; return; }
    let count = 0;
    this.fighters.forEach((f, index) => {
      if (!f.controller.useInstinct || f.state === 'dead') return;
      count++;
      const untilOpen = f.activeMove ? Math.min(f.activeMove.evadeCancelAt, f.activeMove.comboCancelAt) - f.moveTime : 0;
      if (untilOpen > 0.26 || f.immobilizedTimer > 0.26) return;
      if (this.worldTime >= (this.reviewAt.get(index) ?? 0) && !this.planningJobs.some(j => j.index === index)) {
        this.planningJobs.push({ index, job: this.plan(index) });
      }
    });
    this.planClock += dt * (120 * count);
    let units = Math.floor(this.planClock);
    this.planClock -= units;
    while (units-- > 0 && this.planningJobs.length) {
      const entry = this.planningJobs.shift()!;
      if (entry.job.next().done) this.reviewAt.set(entry.index, this.worldTime + 0.23);
      else this.planningJobs.push(entry);
    }
  }

  /** Reconsider a commitment against visible attacks between full tactical searches.
   * All candidates pay the actual turn, cancel, travel and contact costs of this exchange. */
  private threatResponse(index: number, visible: ArenaWorld, planned: FighterInput): FighterInput {
    const f = this.fighters[index]!;
    const old = f.defensiveReply;
    if (this.worldTime < (f.nextThreatReview ?? 0)) {
      return old ? intent(old.choice, Math.sin(old.yaw), Math.cos(old.yaw), false) : planned;
    }
    f.defensiveReply = undefined;
    const interval = Math.max(.055, .15 - .005 * f.stats.attributes.dexterity);
    f.nextThreatReview = this.worldTime + interval / injuryPace(f.scars, f.tearRemaining);
    const horizon = .30 + .008 * f.stats.attributes.perception + .008 * f.stats.attributes.intelligence;
    const incoming = visible.enemies(f).find(e => {
      const move = visibleMove(e);
      return move && Math.hypot(e.x-f.x, e.z-f.z) <= move.reach + f.stats.moveSpeed * horizon + e.stats.radius &&
        move.kinematic.hitWindows.some(hw => {
          const span = isVectorAttack(move) ? hw : resolveEffectiveHitWindowSpan(move.kinematic, hw);
          return span.tEnd >= e.moveTime && span.tStart <= e.moveTime + horizon;
        });
    });
    const projectile = visible.projectiles.find(p => p.ownerTeam !== f.config.team && !p.hitTargetIds.has(f.config.id) &&
      Math.hypot(p.x-f.x, p.z-f.z) <= Math.hypot(p.vx, p.vz) * horizon + f.stats.radius + p.radius);
    const threat = incoming ?? visible.fighters.find(e => e.config.id === projectile?.ownerId);
    if (!threat) return planned;
    // Model only what was visible at the cue, including feints and already airborne shots.
    const view = visible.fork();
    for (const other of view.fighters) {
      other.buffered = null;
      if (other.config.team !== f.config.team) other.activeMove = visibleMove(other);
    }
    // Project the observed windup and airborne objects to the decision beat.
    // Never give a response the observation latency as extra execution time.
    const continuing = view.fighters.map(actor => ({
      ...rest(actor.yaw), guardHeld: actor.state === 'guard',
      moveX: actor.state === 'move' ? actor.vx / actor.stats.moveSpeed : 0,
      moveZ: actor.state === 'move' ? actor.vz / actor.stats.moveSpeed : 0,
      instinct: true,
    }));
    while (this.worldTime - view.worldTime > 1e-6) {
      view.advanceCombat(continuing, Math.min(1 / 60, this.worldTime - view.worldTime));
    }
    // Each candidate forks this view before taking a step, so the live actor is read-only.
    view.fighters[index] = f;
    const yaw = Math.atan2(threat.x-f.x, threat.z-f.z);
    const evaluate = (first: FighterInput, choice?: Choice, cutoff = Infinity) => {
      const w = view.fork();
      const actor = w.fighters[index]!;
      let cost = 0;
      let firstLoss = Infinity, firstEffect = Infinity;
      const commands = w.fighters.map(g => rest(g.yaw));
      const hold = { ...rest(first.aimYaw), hasAim: first.hasAim, moveX: first.moveX, moveZ: first.moveZ,
        guardHeld: first.guardHeld, instinct: true };
      for (let t = 0; t < horizon; t += 1/30) {
        commands[index] = t === 0 ? { ...first, instinct: true } : hold;
        w.advanceCombat(commands, 1/30);
        const lost = Math.max(0, f.hp - actor.hp) / f.stats.maxHp +
          Math.max(0, f.armor - actor.armor) / Math.max(1, f.stats.maxArmor) +
          Math.max(0, f.shield - actor.shield) / Math.max(1, f.stats.maxShield) +
          Math.max(0, f.poise - actor.poise) / f.stats.maxPoise;
        cost = Math.max(cost, lost);
        if (lost > .001 && firstLoss === Infinity) firstLoss = t;
        if (choice && firstEffect === Infinity) {
          const effective = choice === 'guardHeld' ? actor.state === 'guard' :
            choice.startsWith('evade') ? actor.state === 'evade' :
            choice === 'lightPressed' ? actor.activeMove?.slot === 'light' && actor.startFrame !== f.startFrame :
            actor.state === 'move' && (actor.x - f.x) * first.moveX + (actor.z - f.z) * first.moveZ > .01;
          if (effective) firstEffect = t;
        }
        if (cost >= cutoff) break;
      }
      return { cost, firstLoss, firstEffect };
    };
    const baseline = evaluate(planned);
    if (baseline.cost < .001) return planned;
    let best = baseline.cost;
    let result = planned;
    // Training broadens the search at a cue. The same inputs and cancel windows
    // remain physically available at every level and to a player taking over.
    const replies: Choice[] = ['guardHeld', 'retreat', 'evadeBack', 'left', 'right', 'evadePressed', 'evadeRight', 'lightPressed'];
    const budget = 3 + Math.floor((f.stats.level - 1) * (replies.length - 3) / 24);
    const considered: Choice[] = [], viable: Choice[] = [];
    for (const choice of replies) {
      if (choice.startsWith('evade') && f.evadeCd > 0) continue;
      const response = choice === 'lightPressed' ? this.directedIntent(choice, f, threat, true)
        : intent(choice, Math.sin(yaw), Math.cos(yaw), true);
      if (choice === 'lightPressed' && !response.lightPressed) continue;
      considered.push(choice);
      const trial = evaluate(response, choice, baseline.cost);
      const helpsInTime = trial.firstEffect <= baseline.firstLoss && trial.cost < baseline.cost - .001;
      if (helpsInTime) {
        viable.push(choice);
        // Given equally safe paths, keep the dodge available for the next beat.
        const savesDodge = result.evadePressed && !response.evadePressed && trial.cost <= best;
        if (trial.cost < best - .001 || savesDodge) {
          result = response;
          best = trial.cost;
          f.defensiveReply = { choice, yaw };
        }
      }
      if (considered.length >= budget || (this.branch && best === 0 && !result.evadePressed)) break;
    }
    if (!this.branch) f.lastThreatReview = { time: this.worldTime, considered, viable, selected: f.defensiveReply?.choice };
    return result;
  }

  private chooseInputs(raw: FighterInput[], recordedPlan?: ArenaWorld, frames = this.history): FighterInput[] {
    return this.fighters.map((f, index) => {
      const command = raw[index]!;
      const cmd = command.validUntil !== undefined && command.validUntil < this.worldTime ? rest(f.yaw) : command;
      if (!f.controller.useInstinct || direct(cmd) || f.playerAction || f.defenseAction || f.buffered?.manual || this.winnerTeam !== null || f.state === 'dead') return cmd;
      const open = !f.activeMove || f.moveTime >= Math.min(f.activeMove.comboCancelAt, f.activeMove.evadeCancelAt);
      const visible = this.observationAt(this.worldTime - Math.max(0.06, 0.22 - 0.006 * f.stats.attributes.perception));
      const event = [f.state, open, ...(visible?.fighters.filter(g => g.config.team !== f.config.team)
        .map(g => g.startFrame) ?? [])].join('/');
      const policy = recordedPlan?.fighters[index] ?? f;
      const decide = policy.alternatives.length > 0 && !f.buffered && open && this.worldTime >= f.nextDecision - (event !== f.decisionEvent ? 0.08 : 0) &&
        f.state !== 'hitstun' && f.state !== 'stagger' && f.immobilizedTimer <= 0;
      if (recordedPlan && (decide || f.alternatives !== policy.alternatives)) this.followRecordedPolicy(index, recordedPlan, frames);
      if (decide) {
        f.nextDecision = this.worldTime + Math.max(0.12, 0.32 - 0.006 * f.stats.attributes.dexterity) / injuryPace(f.scars, f.tearRemaining);
      }
      f.decisionEvent = event;
      const enemy = this.fighters.find(e => e.config.id === f.choiceTarget);
      if (!enemy || enemy.state === 'dead') return cmd;
      const seenEnemy = f.choice === 'guardHeld' ? visible?.fighters.find(g => g.config.id === enemy.config.id) : undefined;
      let auto = this.directedIntent(f.choice,f,seenEnemy ?? enemy,decide);
      if (visible && open && f.state !== 'hitstun' && f.state !== 'stagger' && f.state !== 'evade' && f.immobilizedTimer <= 0) {
        const opponent = visible.enemies(f)[0];
        if (opponent && this.needsDistance(f, opponent)) {
          const dx = opponent.x - f.x, dz = opponent.z - f.z;
          const probe = (choice: 'retreat' | 'left' | 'right') => {
            const cmd = intent(choice, dx, dz, true);
            const point = this.moveOnFloor(f, cmd.moveX * f.stats.moveSpeed * .4, cmd.moveZ * f.stats.moveSpeed * .4);
            return { cmd, distance: Math.hypot(point.x - opponent.x, point.z - opponent.z) + Math.min(1, point.wallDist) };
          };
          const steps = [probe('retreat'), probe('left'), probe('right')];
          auto = steps.reduce((a, b) => a.distance >= b.distance ? a : b).cmd;
        }
        // Carry the blade in guard while in the opponent's striking measure.
        if (opponent && !f.activeMove && !direct({ ...auto, moveX: 0, moveZ: 0 }) &&
            Math.hypot(opponent.x - f.x, opponent.z - f.z) <= opponent.kit.lightCombo[0]!.reach + opponent.stats.radius) {
          auto.guardHeld = true;
        }
        auto = this.threatResponse(index, visible, auto);
      }
      if (auto.targetId && cmd.hasAim && this.bulletTimeActive &&
          Math.abs(normalizeAngle(cmd.aimYaw - auto.aimYaw)) > Math.atan2(enemy.stats.radius, Math.hypot(enemy.x - f.x, enemy.z - f.z))) return cmd;
      return { ...auto, instinct: true, bulletTimeToggle: cmd.bulletTimeToggle,
        aimYaw: cmd.hasAim && this.bulletTimeActive ? cmd.aimYaw : auto.aimYaw };
    });
  }

  /** Trade space for time to bring the weapon back on line after a bad exchange. */
  private needsDistance(f: FighterRuntime, opponent: FighterRuntime): boolean {
    if (opponent.state === 'stagger' || opponent.state === 'hitstun') return false;
    const readiness = combatReadiness(f);
    const theirReadiness = combatReadiness(opponent);
    const strikingDistance = Math.max(opponent.activeMove?.reach ?? 0, opponent.kit.lightCombo[0]!.reach);
    return readiness < .80 && readiness < theirReadiness &&
      Math.hypot(opponent.x - f.x, opponent.z - f.z) < strikingDistance + f.stats.moveSpeed * .55;
  }

  step(rawDt: number): ArenaFrameOutput {
    const clampedRawDt = Math.min(0.05, Math.max(0.001, rawDt));

    const preSnapshots = this.getSnapshots();
    const hasCue = preSnapshots.some(s => visibleMove(s) !== s.activeMove);
    const inputs = new Map<string, FighterInput>();
    for (let i = 0; i < this.fighters.length; i++) {
      const f = this.fighters[i]!;
      const snap = preSnapshots[i]!;
      const sightings = hasCue ? preSnapshots.map(s => {
        const move = visibleMove(s);
        return s.team === snap.team || move === s.activeMove ? s : { ...s, activeMove: move };
      }) : preSnapshots;
      const inp = f.controller.update(snap, sightings, this.arenaRadius, clampedRawDt);
      inputs.set(f.config.id, inp);

      // 随时无惩罚开关子弹时间（核心设计红线：不耗能、无惩罚！）
      if (inp.bulletTimeToggle && f.config.controllerKind === 'player' && this.winnerTeam === null) {
        this.bulletTimeActive = !this.bulletTimeActive;
      }
    }

    if (this.winnerTeam !== null) {
      this.bulletTimeActive = false;
    }
    const btScaleDt = clampedRawDt * (this.bulletTimeActive ? 0.26 : 1.0);
    if (this.perfectEvadeSlowTimer > 0) {
      this.perfectEvadeSlowTimer = Math.max(0, this.perfectEvadeSlowTimer - btScaleDt);
    }
    if (this.echoSlowTimer > 0) {
      this.echoSlowTimer = Math.max(0, this.echoSlowTimer - btScaleDt);
      if (this.echoSlowTimer <= 0) {
        this.echoConvergencePoint = null;
      }
    }
    this.telegraphGlobalCooldown = Math.max(0, this.telegraphGlobalCooldown - btScaleDt);

    if (this.telegraphSlowTimer > 0) {
      const playerRuntime = this.fighters.find((f) => f.config.controllerKind === 'player');
      const playerInp = playerRuntime ? inputs.get(playerRuntime.config.id) : undefined;
      const reacted = Boolean(playerInp?.evadePressed || (playerInp?.guardHeld && !playerRuntime?.lastGuardHeld));
      this.telegraphSlowTimer = Math.max(0, this.telegraphSlowTimer - btScaleDt * (reacted ? 2.6 : 1.0));
    }
    if (this.telegraphCue) {
      this.telegraphCue.age += btScaleDt;
      if (this.telegraphCue.age >= this.telegraphCue.duration) {
        this.telegraphCue = null;
      }
    }

    let timeScale = 1.0;
    let echoSlowFactor = 0;
    if (this.winnerTeam !== null) {
      timeScale = 0.35;
    } else if (this.perfectEvadeSlowTimer > 0) {
      timeScale = 0.28;
    } else if (this.bulletTimeActive) {
      timeScale = 0.26;
    } else if (this.telegraphSlowTimer > 0) {
      const p = clamp01(1 - this.telegraphSlowTimer / Math.max(0.01, this.telegraphSlowDuration));
      const minScale = this.telegraphSlowHeavy ? 0.30 : 0.38;
      if (p < 0.14) {
        const k = p / 0.14;
        timeScale = 1.0 - (1.0 - minScale) * (1 - Math.pow(1 - k, 2.2));
      } else if (p < 0.58) {
        timeScale = minScale;
      } else {
        const k = (p - 0.58) / 0.42;
        const ease = k * k * (3 - 2 * k);
        timeScale = minScale + (1.0 - minScale) * ease;
      }
    }

    if (this.echoSlowTimer > 0) {
      const ep = clamp01(1 - this.echoSlowTimer / Math.max(0.01, this.echoSlowDuration));
      const minEcho = this.echoSlowMinScale;
      let echoCurve: number;
      if (ep < 0.12) {
        const k = ep / 0.12;
        echoCurve = 1.0 - (1.0 - minEcho) * (1 - Math.pow(1 - k, 2.4));
      } else if (ep < 0.68) {
        echoCurve = minEcho;
      } else {
        const k = (ep - 0.68) / 0.32;
        echoCurve = minEcho + (1.0 - minEcho) * (k * k * (3 - 2 * k));
      }
      echoSlowFactor = clamp01((1.0 - echoCurve) / Math.max(0.05, 1.0 - minEcho));
      if (!this.bulletTimeActive) {
        timeScale = Math.min(timeScale, echoCurve);
      }
    }

    const dt = clampedRawDt * timeScale;
    if (this.winnerTeam === null) {
      this.matchStats.elapsedSec += dt;
    }

    // Keep at least the longest role memory represented by a replay checkpoint.
    for (let i = this.intentPool.length - 1; i >= 0; i--) {
      if (this.worldTime - this.intentPool[i]!.time > 10.5) {
        this.intentPool.splice(i, 1);
      }
    }

    // 子弹时间开启时统一缩放全局特效、残影、飘字与顿帧/震屏节奏；仅非子弹时间下的「残影归一」慢动作保持光影接近常速流动对比
    const fxDt = this.bulletTimeActive ? dt : clampedRawDt;
    const echoDt = !this.bulletTimeActive && this.echoSlowTimer > 0 ? clampedRawDt : fxDt;
    this.cameraShake = Math.max(0, this.cameraShake - fxDt * 1.45);
    for (let i = this.pulses.length - 1; i >= 0; i--) {
      const p = this.pulses[i]!;
      p.age += fxDt;
      if (p.age >= p.duration) this.pulses.splice(i, 1);
    }
    for (let i = this.echoFlashes.length - 1; i >= 0; i--) {
      const e = this.echoFlashes[i]!;
      e.age += echoDt;
      if (e.age >= e.duration) this.echoFlashes.splice(i, 1);
    }
    for (let i = this.callouts.length - 1; i >= 0; i--) {
      const c = this.callouts[i]!;
      c.age += fxDt;
      c.worldY += fxDt * 0.72;
      if (c.age >= c.duration) this.callouts.splice(i, 1);
    }

    const raw = this.fighters.map(f => inputs.get(f.config.id)!);
    this.advancePlanning(dt);
    const before = this.fork();
    const resolved = this.chooseInputs(raw);
    this.history.push({ before, raw, dt, fxDt, rawDt: clampedRawDt,
      externalEnergy: this.externalEnergy.length ? this.externalEnergy.splice(0) : undefined });
    while (this.history.length > 1500 || this.worldTime - this.history[0]!.before.worldTime > 10.5) this.history.shift();
    this.advanceCombat(resolved, dt, fxDt, clampedRawDt);
    this.resolveEchoes();

    for (const f of this.fighters) {
      this.evaluateFighterVisualPose(f);
    }

    if (this.winnerTeam === null) {
      const aliveTeams = new Set<number>();
      for (const f of this.fighters) {
        if (f.state !== 'dead') aliveTeams.add(f.config.team);
      }
      if (this.terrain ? !this.fighters.some(f => f.config.controllerKind === 'player' && f.state !== 'dead') : aliveTeams.size <= 1) {
        this.winnerTeam = aliveTeams.size === 1 ? Array.from(aliveTeams)[0]! : -1;
        this.matchEndElapsed = 0;
      }
    } else {
      this.matchEndElapsed += clampedRawDt;
    }

    const playerForIntent = this.fighters.find((f) => f.config.controllerKind === 'player');
    const intentDisplayMem = playerForIntent?.stats.intentMemorySec ?? 6.4;
    const liveIntents: LiveIntentMarker[] = this.intentPool.filter(n => n.consumedCount > 0).map((n) => ({
      id: n.id,
      actorId: n.actorId,
      team: n.team,
      targetId: n.targetId,
      worldX: n.worldX,
      worldZ: n.worldZ,
      yaw: n.yaw,
      colorHex: n.echoColorHex,
      ageRatio: clamp01((this.worldTime - n.time) / intentDisplayMem),
      strength: 1,
      outcome: n.outcome,
      echoArcPoints: n.echoArcPoints,
    }));

    return {
      fighters: this.getSnapshots(),
      pulses: this.pulses.slice(),
      projectiles: this.getProjectileSnapshots(),
      echoFlashes: this.echoFlashes.slice(),
      liveIntents,
      bulletTimePreview: this.computeBulletTimePreview(inputs),
      callouts: this.callouts.slice(),
      cameraShake: this.cameraShake,
      bulletTimeActive: this.bulletTimeActive,
      echoSlowActive: this.echoSlowTimer > 0,
      echoSlowFactor,
      echoConvergencePoint: this.echoConvergencePoint ? { ...this.echoConvergencePoint } : null,
      timeScale,
      telegraphCue: this.telegraphCue ? { ...this.telegraphCue } : null,
      arenaRadius: this.arenaRadius,
      winnerTeam: this.winnerTeam,
      matchEndElapsed: this.matchEndElapsed,
      hpLocked: this.hpLocked,
      matchStats: { ...this.matchStats },
    };
  }

  /** 子弹时间开启时：针对玩家当前目标推演 4 个槽位的真实因果倍率与破防结果 */
  private computeBulletTimePreview(inputs: Map<string, FighterInput>): BulletTimePreview | null {
    if (!this.bulletTimeActive) return null;
    const player = this.fighters.find((f) => f.config.controllerKind === 'player' && f.state !== 'dead');
    if (!player) return null;
    const targetId = this.resolveLockedTargetId(player);
    const target = targetId ? this.fighters.find((f) => f.config.id === targetId && f.state !== 'dead') : undefined;
    if (!target) return null;

    const inp = inputs.get(player.config.id);
    const evalYaw = inp?.hasAim ? inp.aimYaw : player.yaw;
    const targetView = this.buildFiveDimView(target);


    const previewMove = (move: CombatMoveDef): BulletTimeSlotPreview => {
      const credit = this.contactContext(player, target, move);

      const guardRes = evaluateFrontalGuardExchange({
        move,
        credit,
        target: targetView,
        offenseImpulseMult: player.stats.clashImpulseMult * player.stats.weaponHandlingRatio,
        offensePenetrationMult: player.stats.penetrationMult,
      });
      const isRanged = (move.delivery ?? 'melee') !== 'melee';
      const forecast = player.alternatives.find(a => a.choice === move.slot + 'Pressed' && a.target === targetId);
      return {
        instinctChoice: player.choice === move.slot + 'Pressed' && player.choiceTarget === targetId,
        responseRate: forecast?.responseRate,
        echoTier: 0,
        aftermathMult: credit.preparationMult,
        guardOutcome: isRanged ? 'breaks_through' : guardRes.outcome,
      };
    };

    const lightMove = this.moveForChoice(player, 'lightPressed')!;

    return {
      targetId: target.config.id,
      light: previewMove(lightMove),
      special: previewMove(player.kit.resolveSpecialMove(player.weaponState, chainStep(player))),
      skill: previewMove(player.kit.resolveSkillMove(player.weaponState)),
      ultimate: previewMove(this.moveForChoice(player, 'ultimatePressed')!),
      activeIntentIds: [],
    };
  }

  private freedom(f: FighterRuntime): number {
    return computeSpatialFreedom(f.x, f.z, this.arenaRadius,
      this.fighters.filter(o => o.state !== 'dead').map(o => ({ id: o.config.id, x: o.x, z: o.z })), f.config.id, this.terrain);
  }

  private updateSpatialAndValleyMetrics(): void {
    const alivePos = this.fighters
      .filter((f) => f.state !== 'dead')
      .map((f) => ({ id: f.config.id, x: f.x, z: f.z }));

    for (const f of this.fighters) {
      if (f.state === 'dead') {
        f.spatialFreedom = 0;
        f.valleyScore = 1;
        continue;
      }
      f.spatialFreedom = computeSpatialFreedom(f.x, f.z, this.arenaRadius, alivePos, f.config.id, this.terrain);

    }
  }

  private updateFighter(f: FighterRuntime, inp: FighterInput, dt: number, fxDt: number, rawDt: number): void {
    f.tearRemaining = Math.max(0, f.tearRemaining - dt);
    const pace = injuryPace(f.scars, f.tearRemaining);
    // Planning branches can supply reference inputs directly, bypassing chooseInputs.
    if (f.playerAction && inp.instinct) inp = rest(f.yaw);
    if (f.hpTrail > f.hp) {
      f.hpTrail = Math.max(f.hp, f.hpTrail - fxDt * 42);
    } else {
      f.hpTrail = f.hp;
    }

    f.hitFlashTimer = Math.max(0, f.hitFlashTimer - fxDt);
    f.perfectEvadeFlash = Math.max(0, f.perfectEvadeFlash - fxDt);

    if (f.state !== 'dead') {
      if (f.cooldownOnEnd?.slot !== 'ultimate' && f.ultimateEnergy < 100) {
        const seconds = f.ultimateRecoverySec;
        this.gainEnergy(f, 'ultimate', 100 * dt / Math.max(0.001, seconds));
      }
      if (!f.defenseAction && f.defenseEnergy < 100) {
        this.gainEnergy(f, 'defense', getWeaponDefense(f.defenseRecoveryWeaponId).recoveryPerSecond * dt);
      }
    }
    if (f.hitstopTimer > 0) {
      f.hitstopTimer = Math.max(0, f.hitstopTimer - fxDt);
      this.captureInputBuffer(f, inp);
      return;
    }

    f.specialCd = Math.max(0, f.specialCd - dt);
    f.skillCd = Math.max(0, f.skillCd - dt);
    if (f.defenseAction === 'waiting' || f.defenseAction === 'guard') {
      f.defenseRemaining -= dt;
      if (f.defenseRemaining <= 0) {
        if (f.defenseAction === 'guard') this.enterState(f, 'idle');
        else this.endDefense(f);
      }
    }
    f.evadeCd = Math.max(0, f.evadeCd - dt);
    f.parryWindowTimer = Math.max(0, f.parryWindowTimer - dt);
    f.invulnTimer = Math.max(0, f.invulnTimer - dt);

    f.poiseRegenDelay = Math.max(0, f.poiseRegenDelay - dt);
    f.forcedRetreatTimer = Math.max(0, f.forcedRetreatTimer - dt);
    const wasImmobilized = f.immobilizedTimer > 0;
    f.immobilizedTimer = Math.max(0, f.immobilizedTimer - dt);
    if (wasImmobilized && f.immobilizedTimer === 0) {
      const shCol = f.immobilizedColorHex ?? '#38B6FF';
      f.immobilizedDuration = 0;
      f.immobilizedColorHex = undefined;
      if (f.state !== 'dead') {
        this.pushPulse('shock_ring', new THREE.Vector3(f.x, 0.92, f.z), 0.36, shCol, 1.15);
      }
    }
    f.recoveryRemaining = Math.max(0, f.recoveryRemaining - dt);
    f.clashChainTimer = Math.max(0, f.clashChainTimer - dt);
    if (f.clashChainTimer <= 0) {
      f.clashChainCount = 0;
    }
    if (f.state !== 'evade') {
      f.comboResetTimer = Math.max(0, f.comboResetTimer - dt);
    }
    if (f.comboResetTimer <= 0 && f.state !== 'attack' && f.state !== 'evade') {
      f.comboIndex = 0;
      f.comboStep = 0;
    }

    // 预备计时器递减
    for (let i = f.preparations.length - 1; i >= 0; i--) {
      f.preparations[i]!.remaining -= dt;
      if (f.preparations[i]!.remaining <= 0) {
        f.preparations.splice(i, 1);
      }
    }

    // 制式偏转护盾过载宕机与重启循环（纯装备参数，与形态韧性无关）
    if (f.shieldOverloadTimer > 0) {
      f.shieldOverloadTimer = Math.max(0, f.shieldOverloadTimer - dt);
      if (f.shieldOverloadTimer === 0 && f.state !== 'dead') {
        f.shield = Math.round(f.stats.maxShield * f.stats.shieldRebootRatio);
        this.pushPulse('shock_ring', new THREE.Vector3(f.x, 0.08, f.z), 0.36, '#5BE6FF', 0.95);
      }
    } else {
      f.shieldRegenDelay = Math.max(0, f.shieldRegenDelay - dt);
      if (f.shieldRegenDelay <= 0 && f.shield < f.stats.maxShield && f.state !== 'dead') {
        f.shield = Math.min(f.stats.maxShield, f.shield + f.stats.shieldRegenRate * dt);
      }
    }

    // 防线完整度与兵器在位度自然回复
    if (f.state !== 'stagger' && f.state !== 'hitstun') {
      f.guardIntegrity = Math.min(1, f.guardIntegrity + 0.24 * dt);
      f.weaponInPosition = Math.min(1, f.weaponInPosition + 0.34 * dt);
    }

    if (f.buffered) {
      // 缓冲有效期随逻辑时间 dt 同步缩放，避免子弹时间/余波慢动作下动作尚未推进到取消帧缓冲就先过期
      const action = f.buffered;
      const cancelAt = action.kind === 'evade' ? f.activeMove?.evadeCancelAt : f.activeMove?.comboCancelAt;
      const locked = f.immobilizedTimer > 0 || f.state === 'hitstun' || f.state === 'stagger' || f.state === 'evade' ||
        (f.state === 'attack' && (f.moveTime < (cancelAt ?? 0) || f.defenseAction === 'clash' || f.defenseAction === 'followup'));
      if (!action.manual || !locked) action.ttl -= dt;
      if ((f.buffered.expiresAt ?? Infinity) < this.worldTime) f.buffered.ttl = 0;
      if (f.buffered.ttl <= 0) f.buffered = null;
    }

    if (f.state === 'dead') {
      f.stateTime += dt;
      f.vx *= Math.exp(-8 * dt);
      f.vz *= Math.exp(-8 * dt);
      this.integratePosition(f, dt);
      return;
    }

    // 强控禁锢（如枪刃「斜斩·四方蓝晶封锁」0.50s 晶刺锁死）：原地彻底钉死，不可移动/攻击/闪避/格挡
    if (f.immobilizedTimer > 0) {
      this.captureInputBuffer(f, inp);
      f.vx *= Math.exp(-18 * dt);
      f.vz *= Math.exp(-18 * dt);
      this.integratePosition(f, dt);
      return;
    }

    this.captureInputBuffer(f, inp);
    if (f.foldCast) {
      const cast = f.foldCast;
      if (!cast.activated && this.worldTime >= cast.activateAt) {
        f.x = cast.x; f.z = cast.z; f.yaw = cast.yaw;
        f.foldCast = { ...cast, activated: true };
        this.pushPulse('shock_ring', new THREE.Vector3(f.x, 0.2, f.z), 0.36, '#bdabff', 1.3);
      }
      if (this.worldTime < cast.finishAt) return;
      f.foldCast = undefined;
    }

    const guardJustPressed = inp.guardHeld && !f.lastGuardHeld;
    f.lastGuardHeld = inp.guardHeld;

    if (f.poiseRegenDelay <= 0 && f.state !== 'stagger') {
      f.poise = Math.min(f.stats.maxPoise, f.poise + f.stats.balanceRegenRate * dt);
    }

    f.stateTime += dt;

    if (f.state === 'hitstun') {
      f.vx *= Math.exp(-8.5 * dt);
      f.vz *= Math.exp(-8.5 * dt);
      this.integratePosition(f, dt);
      if (f.stateTime >= f.hitstunDuration) {
        this.enterState(f, 'idle');
      }
      return;
    }

    if (f.state === 'stagger') {
      f.vx *= Math.exp(-6.5 * dt);
      f.vz *= Math.exp(-6.5 * dt);
      this.integratePosition(f, dt);
      const staggerDur = 1.15 * f.stats.controlDurationScale;
      if (f.stateTime >= staggerDur) {
        f.poise = f.stats.maxPoise * 0.65;
        f.guardIntegrity = 0.72;
        f.weaponInPosition = 0.78;
        this.enterState(f, 'idle');
      }
      return;
    }

    if (f.state === 'evade') {
      const evadeDur = f.defenseAction === 'evade' ? getWeaponDefense(f.kit.weaponId).durationSec : 0.28;
      if (f.kit.weaponId === VECTOR_DUALS && f.defenseAction === 'evade') {
        // The preview returns to its display origin after braking. Keep the gained flank in play.
        const curve = VECTOR_MOVES.evade.kinematic;
        const prev = curve.evalFrame(Math.min(.66, Math.max(0, f.stateTime - dt))).rootPos;
        const cur = curve.evalFrame(Math.min(.66, f.stateTime)).rootPos;
        const side = (prev.x - cur.x) * pace;
        const forward = (cur.z - prev.z) * pace;
        const p = this.moveOnFloor(f, f.evadeDirX * side + Math.sin(f.yaw) * forward,
          f.evadeDirZ * side + Math.cos(f.yaw) * forward);
        f.x = p.x; f.z = p.z; f.vx = 0; f.vz = 0;
        f.invulnTimer = isEvadingContact(f) ? .56 - f.stateTime : 0;
        if (f.stateTime >= evadeDur) {
          this.enterState(f, 'idle');
          this.tryConsumeBufferedAction(f, inp);
        }
        return;
      }
      const speedCurve = Math.sin(clamp01(f.stateTime / evadeDur) * Math.PI * 0.85 + 0.15);
      const speed = pace * f.stats.evadeSpeed * (f.defenseAction === 'evade' ? 1.3 : 1);
      f.vx = f.evadeDirX * speed * speedCurve;
      f.vz = f.evadeDirZ * speed * speedCurve;
      this.integratePosition(f, dt);
      if (inp.hasAim) {
        f.yaw = approachAngle(f.yaw, inp.aimYaw, 9.0 * dt);
      }
      if (f.stateTime >= evadeDur) {
        this.enterState(f, 'idle');
        this.tryConsumeBufferedAction(f, inp);
      }
      return;
    }

    if (f.state === 'attack' && f.activeMove) {
      const move = f.activeMove;
      f.moveTimePrev = f.moveTime;
      // 非玩家角色在前摇起手式阶段微幅拉长读招窗口（0.72×），进入挥砍/突刺帧后恢复 1.0× 锐利爆发
      const npcWindup = f.config.controllerKind !== 'player' && f.moveTime < windupBoundary(move);
      const startupPace = f.moveTime < move.startupSec ? pace : 1;
      const moveDt = dt * (npcWindup ? 0.72 : 1) * startupPace;
      f.moveTime = Math.min(move.kinematic.dur, f.moveTime + moveDt);

      // 持续记录招式收招复位窗口（供通道③同点节奏压缩评估）
      if (f.moveTime > move.startupSec) {
        f.recoveryRemaining = Math.max(0, move.kinematic.dur - f.moveTime);
      }

      if (!isVectorAttack(move) && f.moveTime < move.startupSec * 0.65 && inp.hasAim && (!inp.instinct || this.bulletTimeActive)) {
        const turnDt = f.config.controllerKind === 'player' ? rawDt : dt;
        f.yaw = approachAngle(f.yaw, inp.aimYaw, 18.0 * turnDt);
      }

      if (!this.branch && !f.telegraphTriggered && f.config.controllerKind !== 'player' && this.winnerTeam === null) {
        const triggerT = Math.max(0.02, move.startupSec - 0.22);
        if (f.moveTime >= triggerT && f.moveTime < move.startupSec) {
          this.checkAndTriggerEnemyTelegraph(f, move);
        }
      }

      if (!f.endPatchApplied && f.moveTime >= move.comboCancelAt) {
        this.applyMoveEndEffects(f, move);
      }

      const evalTPrev = Math.min(f.moveTimePrev, move.lungeEndAt);
      const evalTCur = Math.min(f.moveTime, move.lungeEndAt);
      if (isVectorAttack(move)) {
        let previous = vectorRootPosition(move, f.weaponState, f.moveTimePrev);
        if (move.id === 'vd_catch' && f.moveTimePrev < PICKUP && f.moveTime >= PICKUP) {
          const anchor = { x: Number(f.weaponState.vdAnchorX), z: Number(f.weaponState.vdAnchorZ) };
          const arrival = this.moveOnFloor(f, anchor.x - previous.x, anchor.z - previous.z);
          f.x = arrival.x; f.z = arrival.z;
          if (Math.hypot(f.x-anchor.x, f.z-anchor.z) > .85 ||
              (this.terrain && !this.terrain.lineOpen(f.x, f.z, anchor.x, anchor.z))) {
            f.weaponState.offhandX = anchor.x; f.weaponState.offhandZ = anchor.z;
            f.weaponState.offhandPhase = 'pinned';
            this.enterState(f, 'idle');
            return;
          }
          previous = anchor;
          this.updateVectorAim(f, move, PICKUP);
        }
        if (move.id === 'vd_catch' && f.moveTimePrev < BRAKE_END && f.moveTime >= BRAKE_END) {
          const stop = catchRun(f.weaponState, BRAKE_END);
          const arrival = this.moveOnFloor(f, stop.x - previous.x, stop.z - previous.z);
          f.x = arrival.x; f.z = arrival.z;
          previous = stop;
          this.updateVectorAim(f, move, BRAKE_END);
        }
        if (move.id === 'vd_ultimate') {
          for (const phase of ULTIMATE_AIM_PHASES) {
            if (f.moveTimePrev < phase && phase <= f.moveTime) this.updateVectorAim(f, move, phase);
          }
        }
        const current = vectorRootPosition(move, f.weaponState, f.moveTime);
        const next = this.moveOnFloor(f, current.x - previous.x, current.z - previous.z);
        f.x = next.x;
        f.z = next.z;
      } else if (evalTCur > evalTPrev) {
        const zPrev = rootOffset(move, evalTPrev);
        const zCur = rootOffset(move, evalTCur);
        let dz = (zCur - zPrev) * move.lungeScale;
        if (dz > 0) {
          const sinY = Math.sin(f.yaw);
          const cosY = Math.cos(f.yaw);
          for (const other of this.fighters) {
            if (other === f || other.config.team === f.config.team || other.state === 'dead') continue;
            const toX = other.x - f.x;
            const toZ = other.z - f.z;
            const fwdDist = toX * sinY + toZ * cosY;
            const lateralDist = Math.abs(toX * cosY - toZ * sinY);
            const minGap = f.stats.radius + other.stats.radius + 0.08;
            if (fwdDist > 0 && lateralDist < minGap && fwdDist < minGap + dz + 0.35) {
              dz = Math.min(dz, Math.max(0, fwdDist - minGap));
            }
          }
        }
        if (this.terrain) {
          const p = this.moveOnFloor(f, Math.sin(f.yaw)*dz, Math.cos(f.yaw)*dz);
          f.x=p.x; f.z=p.z;
        } else {
          f.x+=Math.sin(f.yaw)*dz; f.z+=Math.cos(f.yaw)*dz;
        }
      }

      // A manual step in the cancellable recovery layers onto the ending pose.
      // Contact and mandatory root travel still use the authored attack trajectory.
      const stepping = f.config.controllerKind === 'player' && !inp.instinct && !f.defenseAction &&
        f.moveTime >= move.comboCancelAt && (inp.moveX || inp.moveZ);
      if (stepping) {
        const speed = f.stats.moveSpeed * pace / Math.max(1, Math.hypot(inp.moveX, inp.moveZ));
        f.vx = inp.moveX * speed;
        f.vz = inp.moveZ * speed;
      } else {
        f.vx *= Math.exp(-10 * dt);
        f.vz *= Math.exp(-10 * dt);
      }
      this.integratePosition(f, dt);

      if (f.kit.weaponId === VECTOR_DUALS) {
        const state = f.weaponState;
        const returning = state.offhandDeployed;
        advanceVectorBlade(move, state, f.moveTime, f);
        if (!this.branch && returning && !state.offhandDeployed && move.id === 'vd_recall') {
          const grip = vectorBladePose(move, state, f.moveTime, f, 'left');
          this.pushPulse('vector_grip', new THREE.Vector3().setFromMatrixPosition(grip), .16, '#A8FFE8', .32, undefined, 'grip');
        }
        if (move.id === 'vd_catch' && f.moveTime >= move.kinematic.dur - .001) {
          f.yaw = Number(state.vdCutYaw ?? state.vdDriveYaw ?? pickupApproachYaw(state));
        }
      }

      if (f.defenseAction === 'clash' && f.moveTime >= move.kinematic.dur - 0.001 && f.defenseRefund === 0) {
        this.tryStartMove(f, getCounterFollowup(f.kit, f.weaponState), rest(f.yaw), 'followup');
        return;
      }
      if ((f.defenseAction === 'clash' || f.defenseAction === 'followup') && f.moveTime < move.kinematic.dur - 0.001) return;
      if (f.buffered?.kind === 'evade' && f.moveTime >= move.evadeCancelAt) {
        if (this.tryConsumeBufferedAction(f, inp)) return;
      }

      if (f.buffered && f.buffered.kind !== 'evade' && f.moveTime >= move.comboCancelAt) {
        if (this.tryConsumeBufferedAction(f, inp)) return;
      }

      if (inp.guardHeld && f.moveTime >= move.comboCancelAt) {
        f.activeMove = null;
        f.recoveryRemaining = 0;
        f.parryWindowTimer = f.stats.parryWindowSec;
        this.enterState(f, 'guard');
        f.manualGuard = !inp.instinct && f.config.controllerKind === 'player';
        f.instinctGuardYaw = inp.instinct && inp.hasAim ? inp.aimYaw : undefined;
        return;
      }

      if (f.moveTime >= move.kinematic.dur - 0.001) {
        if (!f.endPatchApplied) {
          this.applyMoveEndEffects(f, move);
        }
        f.activeMove = null;
        f.comboResetTimer = Math.max(f.comboResetTimer, 0.85);
        this.enterState(f, 'idle');
        this.tryConsumeBufferedAction(f, inp);
      }
      return;
    }

    if (f.defenseAction === 'guard') {
      f.vx = inp.moveX * f.stats.moveSpeed * pace * 0.42;
      f.vz = inp.moveZ * f.stats.moveSpeed * pace * 0.42;
      this.integratePosition(f, dt);
      return;
    }
    if (this.tryConsumeBufferedAction(f, inp)) return;

    if (inp.guardHeld) {
      if (f.defenseAction === 'waiting') this.endDefense(f);
      f.manualGuard = !inp.instinct && f.config.controllerKind === 'player';
      if (f.state !== 'guard') {
        this.enterState(f, 'guard');
        f.instinctGuardYaw = inp.instinct && inp.hasAim ? inp.aimYaw : undefined;
        if (guardJustPressed) {
          f.parryWindowTimer = f.stats.parryWindowSec;
        }
      }
      if (inp.hasAim) {
        const turnDt = f.config.controllerKind === 'player' ? rawDt : dt;
        const guardAim = inp.instinct && f.stateTime < f.stats.parryWindowSec ? f.instinctGuardYaw ?? inp.aimYaw : inp.aimYaw;
        f.yaw = approachAngle(f.yaw, guardAim, 15.0 * turnDt);
      }
      const guardMoveSpd = f.stats.moveSpeed * pace * 0.42;
      f.vx = inp.moveX * guardMoveSpd;
      f.vz = inp.moveZ * guardMoveSpd;
      this.integratePosition(f, dt);
      return;
    }

    const moveMag = Math.min(1, Math.hypot(inp.moveX, inp.moveZ));
    if (moveMag > 0.04) {
      if (f.state !== 'move') this.enterState(f, 'move');
      const nx = inp.moveX / Math.max(1e-4, Math.hypot(inp.moveX, inp.moveZ));
      const nz = inp.moveZ / Math.max(1e-4, Math.hypot(inp.moveX, inp.moveZ));
      f.vx = nx * f.stats.moveSpeed * pace * moveMag;
      f.vz = nz * f.stats.moveSpeed * pace * moveMag;

      const targetYaw = inp.hasAim ? inp.aimYaw : Math.atan2(nx, nz);
      const turnDt = f.config.controllerKind === 'player' ? rawDt : dt;
      f.yaw = approachAngle(f.yaw, targetYaw, 16.0 * turnDt);

      const sinY = Math.sin(f.yaw);
      const cosY = Math.cos(f.yaw);
      f.moveLocalZ = nx * sinY + nz * cosY;
      f.moveLocalX = nx * cosY - nz * sinY;
      f.moveSpeedNorm = moveMag;
    } else {
      if (f.state !== 'idle') this.enterState(f, 'idle');
      f.vx *= Math.exp(-14 * dt);
      f.vz *= Math.exp(-14 * dt);
      f.moveSpeedNorm = Math.max(0, f.moveSpeedNorm - dt * 8);
      if (inp.hasAim) {
        const turnDt = f.config.controllerKind === 'player' ? rawDt : dt;
        f.yaw = approachAngle(f.yaw, inp.aimYaw, 15.0 * turnDt);
      }
    }

    this.integratePosition(f, dt);
  }

  private captureInputBuffer(f: FighterRuntime, inp: FighterInput): void {
    const pending = f.buffered;
    if (inp.instinct && f.buffered?.manual) return;
    if (!inp.instinct && ((inp.guardHeld && !f.lastGuardHeld && !pending?.aim?.guardHeld) ||
        (inp.holdInstinct && !pending?.manual))) f.buffered = null;
    if (!inp.instinct && direct(inp) && !f.buffered?.manual) f.buffered = null;
    if (inp.resonancePressed && f.resonanceCharges > 0 && !inp.instinct) {
      f.buffered = { kind: 'resonance', ttl: 0.3 };
    } else if (inp.defensePressed) {
      f.buffered = { kind: 'defense', ttl: 0.30 };
    } else if (inp.cycleWeaponPressed) {
      f.buffered = { kind: 'cycle', ttl: 0.30 };
    } else if (inp.evadePressed) {
      f.buffered = { kind: 'evade', ttl: 0.24 };
    } else if (f.kit.weaponId === VECTOR_DUALS && (inp.specialPressed || (inp.ultimatePressed && f.weaponState.offhandDeployed))) {
      const vectorSpecial = f.weaponState.offhandDeployed ? 'recall' : chainStep(f) === 4 ? 'cross' : 'throw';
      if (vectorSpecial === 'recall' && inp.ultimatePressed && f.activeMove?.id === 'vd_recall') f.weaponState.vdRecallByE = true;
      f.buffered = { kind: 'special', vectorSpecial, ttl: 0.28 };
    } else if (inp.ultimatePressed) {
      // Repeated E while the recall is seating the hilt must not pre-book an ultimate.
      if (f.activeMove?.id === 'vd_recall' && f.weaponState.vdRecallByE && f.moveTime < f.activeMove.comboCancelAt) return;
      f.buffered = { kind: 'ultimate', ttl: 0.30 };
    } else if (inp.skillPressed) {
      const pinnedSkill = !inp.instinct && f.kit.weaponId === VECTOR_DUALS && f.weaponState.offhandPhase === 'pinned'
        ? (f.kit.resolveSkillMove(f.weaponState) === VECTOR_MOVES.catch ? 'catch' : 'overload') : undefined;
      f.buffered = { kind: 'skill', pinnedSkill, ttl: 0.28 };
    } else if (inp.specialPressed) {
      f.buffered = { kind: 'special', ttl: 0.28 };
    } else if (inp.lightPressed) {
      f.buffered = { kind: 'light', ttl: 0.28 };
    } else if (inp.weaponReloadPressed) {
      f.buffered = { kind: 'utility_reload', ttl: 0.26 };
    } else if (inp.weaponSwitchPressed) {
      f.buffered = { kind: 'utility_switch', ttl: 0.26 };
    } else return;
    f.buffered.targetId = inp.targetId;
    if (!inp.instinct) {
      f.buffered.manual = true;
      if ((f.buffered.kind === 'light' || f.buffered.kind === 'special') && f.activeMove && chainStep(f)) {
        f.buffered.chain = { startFrame: f.startFrame, nextIndex: f.comboIndex, step: f.comboStep };
      }
      f.buffered.expiresAt = inp.validUntil;
      f.buffered.aim = { ...inp };
      const sameCommand = pending?.manual && pending.kind === f.buffered.kind &&
        pending.vectorSpecial === f.buffered.vectorSpecial && pending.pinnedSkill === f.buffered.pinnedSkill && pending.targetId === inp.targetId;
      f.buffered.readyAt = sameCommand ? pending.readyAt : this.worldTime +
        (f.controller.useInstinct ? 0.12 / ((1 + f.stats.attributes.dexterity / 10) * injuryPace(f.scars, f.tearRemaining)) : 0);
    }
  }

  private startWardenFold(f: FighterRuntime): boolean {
    const target = this.enemies(f)[0];
    if (!target || !f.resonanceCharges || f.config.encounterRole !== 'warden') return false;
    const yaw = Math.atan2(target.x - f.x, target.z - f.z);
    for (const angle of [yaw, yaw + Math.PI / 2, yaw - Math.PI / 2]) {
      const p = this.bound(target.x + 1.55 * Math.sin(angle), target.z + 1.55 * Math.cos(angle), f.stats.radius);
      if (p.hitWall || Math.hypot(p.x - f.x, p.z - f.z) > foldDistance ||
          (this.terrain && !this.terrain.lineOpen(f.x, f.z, p.x, p.z))) continue;
      this.enterState(f, 'idle');
      f.vx = f.vz = 0;
      f.resonanceCharges--;
      const activateAt = this.worldTime + foldStep.phases.startup;
      f.foldCast = { x: p.x, z: p.z, yaw: Math.atan2(target.x - p.x, target.z - p.z),
        activateAt, finishAt: activateAt + foldStep.phases.active + foldStep.phases.recovery, activated: false };
      this.pushCallout(f.x, 1.6, f.z, '共鸣 · 空间折跃', '#d5beff', 1);
      this.pushPulse('shock_ring', new THREE.Vector3(p.x, 0.1, p.z), 0.32, '#bdabff', 1.1);
      return true;
    }
    return false;
  }

  private tryConsumeBufferedAction(f: FighterRuntime, inp: FighterInput): boolean {
    if (!f.buffered) return false;
    if ((f.buffered.expiresAt ?? Infinity) < this.worldTime) { f.buffered = null; return false; }
    if ((f.buffered.readyAt ?? 0) > this.worldTime) return false;
    inp = f.buffered.aim ?? inp;
    const kind = f.buffered.kind;
    const chain = f.buffered.chain;
    const reservedChain = chain && chain.startFrame === f.startFrame && f.comboStep > 0;
    const comboIndex = reservedChain ? chain.nextIndex : chainStep(f) ? f.comboIndex : 0;
    if (getCreatureProfile(f.kit.weaponId) && kind !== 'light') {
      f.buffered = null;
      return false;
    }
    if (f.config.encounterRole && (kind === 'defense' || kind === 'cycle' ||
      (f.config.encounterRole === 'patrol' && kind !== 'light' && kind !== 'evade'))) {
      f.buffered = null;
      return false;
    }
    if (kind === 'resonance') {
      f.buffered = null;
      return this.startWardenFold(f);
    }
    if (kind === 'cycle') {
      const order = f.config.weaponOrder!;
      if (order.length < 2) { f.buffered = null; return false; }
      this.enterState(f, 'idle');
      if (f.defenseAction === 'waiting') this.endDefense(f);
      this.equip(f, getWeaponKit(order[(order.indexOf(f.kit.weaponId) + 1) % order.length]!));
      f.buffered = null;
      return true;
    }
    if (kind === 'defense') {
      if (f.defenseEnergy < 100 || f.defenseAction) return false;
      const defense = getWeaponDefense(f.kit.weaponId);
      f.defenseRecoveryWeaponId = f.kit.weaponId;
      f.manualGuard = false;
      if (defense.kind === 'evade') return this.tryStartEvade(f, inp, true);
      this.enterState(f, defense.kind === 'guard' ? 'guard' : 'idle');
      f.buffered = null;
      f.defenseEnergy = 0;
      f.defenseRemaining = defense.durationSec;
      f.defenseAction = defense.kind === 'guard' ? 'guard' : 'waiting';
      if (defense.kind === 'guard') f.parryWindowTimer = defense.durationSec;
      return true;
    }
    if (kind === 'evade') return this.tryStartEvade(f, inp);
    if (kind === 'ultimate') {
      if (f.kit.weaponId === VECTOR_DUALS && f.weaponState.offhandDeployed) { f.buffered = null; return false; }
      return this.tryStartMove(f, f.kit.resolveUltimateMove(f.weaponState), inp);
    }
    if (kind === 'skill') {
      const reserved = f.buffered.pinnedSkill;
      if (reserved && (f.kit.weaponId !== VECTOR_DUALS || f.weaponState.offhandPhase !== 'pinned')) {
        f.buffered = null;
        return false;
      }
      return this.tryStartMove(f, reserved ? VECTOR_MOVES[reserved] : f.kit.resolveSkillMove(f.weaponState), inp);
    }
    if (kind === 'special') {
      const variant = f.buffered.vectorSpecial;
      if (variant && ((variant === 'recall') !== Boolean(f.weaponState.offhandDeployed)
        || (variant === 'cross' && !(reservedChain && f.comboStep === 4) && chainStep(f) !== 4))) {
        f.buffered = null;
        return false;
      }
      const step = variant === 'throw' ? 0 : reservedChain ? chain.step : chainStep(f);
      return this.tryStartMove(f, f.kit.resolveSpecialMove(f.weaponState, step), inp);
    }
    if (kind === 'utility_switch' || kind === 'utility_reload') {
      const utilMove = f.kit.resolveUtilityMove?.(
        kind === 'utility_switch' ? 'switch' : 'reload',
        f.weaponState,
      );
      if (!utilMove) {
        f.buffered = null;
        return false;
      }
      return this.tryStartMove(f, utilMove, inp);
    }
    if (kind === 'light') {
      if (f.kit.resolveLightMove) {
        const resolved = f.kit.resolveLightMove(comboIndex, f.weaponState);
        // Empty-magazine attacks can resolve to a reload. Leave that choice to the player.
        if (!f.buffered.manual && resolved.move.slot !== 'light') {
          f.buffered = null;
          return false;
        }
        const nextStep =
          resolved.comboStep ?? (resolved.nextComboIndex === 0 ? comboIndex + 1 : resolved.nextComboIndex);
        const started = this.tryStartMove(f, resolved.move, inp);
        if (started) {
          f.comboIndex = resolved.nextComboIndex;
          f.comboStep = nextStep;
          f.comboResetTimer = Math.max(0.78, resolved.move.kinematic.dur + 0.42);
        }
        return started;
      }
      const combo = f.kit.lightCombo;
      const move = combo[comboIndex % combo.length]!;
      const nextComboIndex = (comboIndex + 1) % combo.length;
      const nextStep = nextComboIndex === 0 ? comboIndex + 1 : nextComboIndex;
      const started = this.tryStartMove(f, move, inp);
      if (started) {
        f.comboIndex = nextComboIndex;
        f.comboStep = nextStep;
        f.comboResetTimer = Math.max(0.72, move.kinematic.dur + 0.42);
      }
      return started;
    }
    return false;
  }

  private tryStartEvade(f: FighterRuntime, inp: FighterInput, defense = false): boolean {
    if (!defense && f.evadeCd > 0) return false;
    if (this.suppressed.has(this.frameNo + '|' + f.config.id + '|@evade')) {
      f.buffered = null;
      return false;
    }
    const prevMove = f.activeMove;
    f.buffered = null;

    if (f.defenseAction === 'waiting') this.endDefense(f);
    this.endCooldown(f);
    f.evadedRegistry.clear();
    f.invulnTimer = defense ? getWeaponDefense(f.kit.weaponId).durationSec : f.stats.evadeInvulnSec;
    f.activeMove = null;
    // 闪避保留当前普攻连段计数（Dodge Offset），确保垫步躲招后可顺势续出下一段连击
    if (f.comboStep > 0 || f.comboIndex > 0 || prevMove?.slot === 'light') {
      f.comboResetTimer = Math.max(f.comboResetTimer, 1.25);
    }

    const moveMag = Math.hypot(inp.moveX, inp.moveZ);
    if (defense && f.kit.weaponId === VECTOR_DUALS) {
      if (inp.hasAim) f.yaw = inp.aimYaw;
      const rightX = Math.cos(f.yaw), rightZ = -Math.sin(f.yaw);
      const side = inp.moveX * rightX + inp.moveZ * rightZ > .1 ? 1 : -1;
      f.evadeDirX = side * rightX;
      f.evadeDirZ = side * rightZ;
      f.invulnTimer = 0;
    } else if (moveMag > 0.1) {
      f.evadeDirX = inp.moveX / moveMag;
      f.evadeDirZ = inp.moveZ / moveMag;
    } else {
      f.evadeDirX = Math.sin(f.yaw);
      f.evadeDirZ = Math.cos(f.yaw);
    }

    // 主动闪避授予「退势预备」（被动保命预备：后续险境/拼刀吃败可自动触发急闪救场！）
    this.grantPreparation(f, {
      id: 'evade_poise',
      label: '退势预备',
      duration: f.stats.reactivePrepDuration,
      potency: 0.45,
      reactive: true,
      colorHex: '#7DE8FF',
    });

    this.enterState(f, 'evade');
    f.playerAction = f.config.controllerKind === 'player' && !inp.instinct;
    if (defense) {
      f.defenseAction = 'evade';
      f.defenseEnergy = 0;
    } else {
      f.manualEvade = f.config.controllerKind === 'player' && !inp.instinct;
      f.cooldownOnEnd = { slot: 'evade', seconds: f.stats.evadeCooldown };
    }
    this.pushPulse('shock_ring', new THREE.Vector3(f.x, 0.08, f.z), 0.28, '#9BE7FF', 0.55);
    return true;
  }

  private tryStartMove(f: FighterRuntime, move: CombatMoveDef, inp: FighterInput, defense?: 'clash' | 'followup'): boolean {
    if (move.id === 'vd_recall' && (!f.weaponState.offhandDeployed || (this.terrain &&
      !this.terrain.lineOpen(f.x, f.z, Number(f.weaponState.offhandX), Number(f.weaponState.offhandZ))))) {
      f.buffered = null;
      return false;
    }
    if (!defense && f.buffered?.targetId && move.kinematic.hitWindows.length && move.id !== 'vd_catch' && move.id !== 'vd_recall') {
      const target = this.fighters.find(e => e.config.id === f.buffered!.targetId && e.state !== 'dead');
      const yaw = target && this.attackAim(f, target, move);
      if (yaw === undefined) { f.buffered = null; return false; }
      inp = { ...inp, hasAim: true, aimYaw: yaw };
    }
    const throwIntoRecall = f.activeMove?.id === 'vd_throw' && move.id === 'vd_recall';
    if (!defense && ((f.cooldownOnEnd?.slot === move.slot && f.cooldownOnEnd.seconds > 0 && !throwIntoRecall) ||
      (move.slot === 'special' && f.specialCd > 0) || (move.slot === 'skill' && f.skillCd > 0) ||
      (move.slot === 'ultimate' && f.ultimateEnergy < 100))) return false;
    const suppressed = this.suppressed.has(this.frameNo + '|' + f.config.id + '|' + move.id);
    if (suppressed) { f.buffered = null; return false; }
    const previousYaw = f.yaw;
    // Ordinary melee uses authored volumes in rollouts. Only blade-sampled attacks
    // need their rendered transition pose for contact in a headless branch.
    const needsPose = !this.branch || isVectorAttack(move);
    const outgoingPose = needsPose && f.state === 'attack' && f.activeMove
      ? attackPose(f.activeMove, f.weaponState, f.moveTime, f) : undefined;
    f.startFrame = this.frameNo;
    const probe = this.contactProbe;
    if (probe && probe.start === undefined && probe.actor === f.config.id && probe.move.id === move.id) probe.start = f.startFrame;
    if (!this.branch) this.starts.push({ actor: f, move, x: f.x, z: f.z, yaw: inp.hasAim ? inp.aimYaw : f.yaw });

    f.activeInstinctTargetId = !defense && !f.buffered?.manual ? f.buffered?.targetId ?? inp.targetId : undefined;
    f.buffered = null;

    this.endCooldown(f);
    if (f.defenseAction && !defense) this.endDefense(f);
    if (defense) f.defenseAction = defense;
    else if (move.slot === 'light') this.energyEvent(f, 'light');
    else {
      f.cooldownOnEnd = { slot: move.slot,
        seconds: move.cooldown * (move.slot === 'skill' ? f.stats.skillCooldownScale : 1) };
      if (move.slot === 'ultimate') {
        f.ultimateEnergy = 0;
        f.ultimateRecoverySec = move.cooldown;
      }
    }
    if (move.slot !== 'light') {
      f.comboIndex = 0;
      f.comboStep = 0;
    }

    if (inp.hasAim) {
      f.yaw = inp.aimYaw;
    }

    if (f.kit.weaponId === VECTOR_DUALS) this.startVectorAction(f, move, inp);
    this.applyStatePatch(f, move.onStartStatePatch);
    move.applyStartState?.(f.weaponState);
    f.attackTransition = undefined;
    if (outgoingPose) {
      const opening = attackPose(move, f.weaponState, 0, f);
      f.attackTransition = captureAttackTransition(outgoingPose, opening, previousYaw - f.yaw);
    }
    f.activeMove = move;
    f.comboInputUntil = move.comboInputUntil;
    f.endPatchApplied = false;
    f.telegraphTriggered = false;
    f.clankedThisMove = false;
    f.clashResolvedThisMove = false;
    f.moveTime = 0;
    f.moveTimePrev = 0;
    f.hitRegistry.clear();
    this.enterState(f, 'attack');
    f.playerAction = f.config.controllerKind === 'player' && !inp.instinct;
    return true;
  }

  private updateVectorAim(f: FighterRuntime, move: CombatMoveDef, phase: number): void {
    const s = f.weaponState;
    const fromSword = move.id === 'vd_ultimate' && phase >= .86;
    const eye = fromSword ? { x: Number(s.offhandX ?? f.x), z: Number(s.offhandZ ?? f.z) } : f;
    const visible = this.enemies(f).filter(e => !this.terrain || this.terrain.lineOpen(eye.x, eye.z, e.x, e.z));
    const tracked = visible.find(e => e.config.id === s.vdTrackId);
    const target = move.id === 'vd_catch' && phase === BRAKE_END ? tracked : tracked ?? visible.sort((a,b) =>
      Math.hypot(a.x-eye.x,a.z-eye.z) - Math.hypot(b.x-eye.x,b.z-eye.z))[0];
    if (target) s.vdTrackId = target.config.id;
    aimVectorPhase(move.id, s, phase, target, f);
  }

  private startVectorAction(f: FighterRuntime, move: CombatMoveDef, inp: FighterInput): void {
    const s = f.weaponState;
    const targetId = inp.targetId ?? this.resolveLockedTargetId(f);
    resetVectorAim(s);
    if (move.id === 'vd_recall') s.vdRecallByE = inp.ultimatePressed;
    if (move.id === 'vd_catch') s.vdCleaveFelt = false;
    s.vdTrackId = targetId ?? '';
    s.vdHasTarget = false;
    s.vdStartX = f.x;
    s.vdStartZ = f.z;
    s.vdStartYaw = f.yaw;
    if (move.id === 'vd_throw') {
      const aim = inp.groundAim;
      const range = aim ? Math.min(VECTOR_THROW_RANGE, Math.hypot(aim.x - f.x, aim.z - f.z)) : VECTOR_THROW_RANGE;
      const yaw = aim ? Math.atan2(aim.x - f.x, aim.z - f.z) : f.yaw;
      const dx = range * Math.sin(yaw);
      const dz = range * Math.cos(yaw);
      // Stop at the first wall along the cast; never slide an anchor around a corner.
      let landing = { x: f.x, z: f.z };
      const steps = Math.max(1, Math.ceil(range / .15));
      for (let i = 1; i <= steps; i++) {
        const x = f.x + dx * i / steps, z = f.z + dz * i / steps;
        const clamped = this.bound(x, z, .12);
        if (Math.hypot(clamped.x - x, clamped.z - z) > .015 || (this.terrain && !this.terrain.lineOpen(landing.x, landing.z, x, z))) break;
        landing = { x, z };
      }
      s.offhandX = landing.x; s.offhandZ = landing.z;
      s.offhandYaw = yaw;
    }
    s.vdAnchorX = s.offhandX ?? f.x;
    s.vdAnchorZ = s.offhandZ ?? f.z;
  }

  /** 执行招式结束/取消点的状态补丁与蓄势预备授予 */
  private applyMoveEndEffects(f: FighterRuntime, move: CombatMoveDef): void {
    if (f.endPatchApplied) return;
    f.endPatchApplied = true;
    this.applyStatePatch(f, move.onEndStatePatch);
    move.applyEndState?.(f.weaponState);
    if (move.grantsPrep?.onComplete) {
      this.grantPreparation(f, {
        id: move.grantsPrep.id,
        label: move.grantsPrep.label,
        duration: move.grantsPrep.duration,
        potency: move.grantsPrep.potency,
        reactive: false,
        colorHex: move.grantsPrep.colorHex,
      });
    }
  }

  /** 拼刀后立即解锁连招与闪避取消点，允许高速连拼或零帧抢攻变招 */
  private unlockPostClashCancel(f: FighterRuntime, move: CombatMoveDef): void {
    const unlockAt = Math.max(move.comboCancelAt, move.evadeCancelAt);
    f.moveTime = Math.max(f.moveTime, unlockAt);
    f.moveTimePrev = f.moveTime;
    f.recoveryRemaining = 0;
    f.comboResetTimer = Math.max(f.comboResetTimer, 0.95);
    this.applyMoveEndEffects(f, move);
  }

  /** 拼刀高光瞬间微慢动作与微拉镜 */
  private triggerClashSlowMo(duration: number, minScale: number, hitPoint: THREE.Vector3, colorHex: string): void {
    if (this.bulletTimeActive) return;
    if (this.echoSlowTimer < duration * 0.85) {
      this.echoSlowDuration = duration;
      this.echoSlowTimer = duration;
      this.echoSlowMinScale = minScale;
    }
    this.echoConvergencePoint = {
      x: hitPoint.x,
      y: hitPoint.y,
      z: hitPoint.z,
      colorHex,
    };
  }

  private checkAndTriggerEnemyTelegraph(attacker: FighterRuntime, move: CombatMoveDef): void {
    const player = this.fighters.find(
      (other) => other.config.controllerKind === 'player' && other.config.team !== attacker.config.team && other.state !== 'dead',
    );
    if (!player) return;

    const dx = player.x - attacker.x;
    const dz = player.z - attacker.z;
    const dist = Math.hypot(dx, dz);
    if (dist > move.reach + 1.45) return;

    const toPlayerYaw = Math.atan2(dx, dz);
    const angleDiff = Math.abs(normalizeAngle(toPlayerYaw - attacker.yaw));
    if (angleDiff > move.arcHalfRad + 0.65) return;

    attacker.telegraphTriggered = true;

    const isUltimate = move.slot === 'ultimate';
    const isHeavy = Boolean(move.heavyBreak || move.slot === 'skill' || isUltimate);
    const colorHex = isUltimate ? '#D946EF' : isHeavy ? '#FF4D4D' : '#FFE45E';

    const fxX = attacker.x + Math.sin(attacker.yaw) * 0.42;
    const fxY = 1.06;
    const fxZ = attacker.z + Math.cos(attacker.yaw) * 0.42;
    const cueDur = isUltimate ? 0.48 : isHeavy ? 0.36 : 0.29;

    this.pushPulse('telegraph_flash', new THREE.Vector3(fxX, fxY, fxZ), cueDur, colorHex, isUltimate ? 1.72 : isHeavy ? 1.38 : 1.08);
    if (isUltimate) {
      this.pushPulse('shock_ring', new THREE.Vector3(attacker.x, 0.06, attacker.z), cueDur, '#FFD866', 1.42);
    }
    this.telegraphCue = {
      worldX: fxX,
      worldY: fxY,
      worldZ: fxZ,
      age: 0,
      duration: cueDur,
      heavy: isHeavy,
      isUltimate,
      colorHex,
    };

    if (this.telegraphGlobalCooldown <= 0 && !this.bulletTimeActive && this.perfectEvadeSlowTimer <= 0) {
      this.telegraphSlowDuration = isUltimate ? 0.34 : isHeavy ? 0.28 : 0.22;
      this.telegraphSlowTimer = this.telegraphSlowDuration;
      this.telegraphSlowHeavy = isHeavy;
      this.telegraphGlobalCooldown = 1.15;
    }
  }

  private endCooldown(f: FighterRuntime): void {
    const cooldown = f.cooldownOnEnd;
    if (!cooldown) return;
    if (cooldown.slot === 'special') f.specialCd = cooldown.seconds;
    if (cooldown.slot === 'skill') f.skillCd = cooldown.seconds;
    if (cooldown.slot === 'evade') f.evadeCd = cooldown.seconds;
    f.cooldownOnEnd = null;
  }

  private endDefense(f: FighterRuntime): void {
    f.defenseAction = null;
    this.gainEnergy(f, 'defense', f.defenseRefund);
    f.defenseRefund = f.defenseRemaining = 0;
  }

  private gainEnergy(f: FighterRuntime, pool: 'defense' | 'ultimate', points: number): number {
    if (!Number.isFinite(points) || points <= 0 || f.state === 'dead') return 0;
    if (pool === 'defense' ? f.defenseAction !== null : f.cooldownOnEnd?.slot === 'ultimate') return 0;
    const key = pool === 'defense' ? 'defenseEnergy' : 'ultimateEnergy';
    const added = Math.min(points, 100 - f[key]);
    f[key] += added;
    return added;
  }

  private energyEvent(f: FighterRuntime, event: 'light' | 'manualGuard' | 'manualEvade'): void {
    this.gainEnergy(f, 'ultimate', BASIC_ULTIMATE_GAINS[event]);
    if (!f.defenseAction && f.defenseEnergy < 100) {
      const gain = getWeaponDefense(f.defenseRecoveryWeaponId).recoveryOn;
      if (gain?.event === event) this.gainEnergy(f, 'defense', gain.amount);
    }
  }

  private canAutoEvade(f: FighterRuntime): boolean {
    if (f.config.controllerKind === 'player' && (f.playerAction || f.buffered?.manual ||
        f.defenseAction || (f.previousInput && !f.previousInput.instinct && direct(f.previousInput)))) return false;
    return f.preparations.some(p => p.id === 'evade_poise' && p.remaining > 0);
  }

  private enterState(f: FighterRuntime, next: FighterStateKind): void {
    f.playerAction = false;
    if (next !== 'attack' && f.kit.weaponId === VECTOR_DUALS) {
      if (next === 'dead') holdVectorBlades(f.weaponState);
      else if (f.weaponState.offhandPhase === 'outbound' || f.weaponState.offhandPhase === 'returning') {
        f.weaponState.offhandPhase = 'pinned';
      }
    }
    if (next === 'dead' && f.stowedWeaponStates[VECTOR_DUALS]) {
      f.stowedWeaponStates = { ...f.stowedWeaponStates, [VECTOR_DUALS]: { ...f.stowedWeaponStates[VECTOR_DUALS] } };
      holdVectorBlades(f.stowedWeaponStates[VECTOR_DUALS]!);
    }
    if ((f.state === 'attack' && next !== 'attack') || (f.state === 'evade' && next !== 'evade')) this.endCooldown(f);
    if (next !== 'guard') { f.manualGuard = false; f.instinctGuardYaw = undefined; }
    if (next !== 'evade') f.manualEvade = false;
    const action = f.defenseAction;
    if ((action === 'waiting' && (next === 'stagger' || next === 'dead' || next === 'hitstun')) ||
        (action === 'guard' && next !== 'guard') || (action === 'evade' && next !== 'evade') ||
        ((action === 'clash' || action === 'followup') && next !== 'attack') ||
        (action === 'loss' && (next === 'idle' || next === 'dead'))) this.endDefense(f);
    f.state = next;
    f.stateTime = 0;
    if (next !== 'attack') {
      f.attackTransition = undefined;
      f.activeMove = null;
    }
    if (next === 'hitstun' || next === 'stagger' || next === 'dead') {
      f.foldCast = undefined;
      f.comboIndex = 0;
      f.comboStep = 0;
      f.comboResetTimer = 0;
    }
  }

  private moveOnFloor(f: FighterRuntime, dx: number, dz: number) {
    if (!this.terrain) return this.bound(f.x + dx, f.z + dz, f.stats.radius);
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / .24));
    if (steps === 1) return this.bound(f.x + dx, f.z + dz, f.stats.radius);
    let x = f.x, z = f.z, wall = this.bound(x, z, f.stats.radius);
    for (let i = 0; i < steps; i++) {
      wall = this.bound(x + dx / steps, z + dz / steps, f.stats.radius);
      x = wall.x; z = wall.z;
    }
    return wall;
  }

  private integratePosition(f: FighterRuntime, dt: number): void {
    const c = this.moveOnFloor(f, f.vx * dt, f.vz * dt);
    f.x = c.x;
    f.z = c.z;
    f.wallDist = c.wallDist;

    if (c.hitWall) {
      const vn = f.vx * c.wallNx + f.vz * c.wallNz;
      if (vn < 0) {
        if (f.state === 'hitstun' && Math.abs(vn) > 3.2) {
          f.poise = Math.max(0, f.poise - 16);
          f.guardIntegrity = Math.max(0, f.guardIntegrity - 0.18);
          this.pushPulse('hit_spark', new THREE.Vector3(f.x, 0.72, f.z), 0.25, '#FFD479', 0.75);
        }
        f.vx -= c.wallNx * vn;
        f.vz -= c.wallNz * vn;
      }
    }
  }

  private resolveFighterSeparation(): void {
    for (let i = 0; i < this.fighters.length; i++) {
      for (let j = i + 1; j < this.fighters.length; j++) {
        const a = this.fighters[i]!;
        const b = this.fighters[j]!;
        if (a.state === 'dead' || b.state === 'dead') continue;
        // Piercing root motion crosses bodies; the floor and weapon contacts still resolve.
        if ((a.state === 'attack' && passingThroughFighters(a.activeMove?.id, a.moveTime)) ||
            (b.state === 'attack' && passingThroughFighters(b.activeMove?.id, b.moveTime))) continue;
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const dist = Math.hypot(dx, dz);
        const minDist = a.stats.radius + b.stats.radius;
        if (dist < minDist) {
          const nx = dist > 1e-4 ? dx / dist : 1;
          const nz = dist > 1e-4 ? dz / dist : 0;
          const push = (minDist - dist) * 0.5;
          a.x -= nx * push;
          a.z -= nz * push;
          b.x += nx * push;
          b.z += nz * push;
          const ca = this.bound(a.x, a.z, a.stats.radius);
          a.x = ca.x;
          a.z = ca.z;
          a.wallDist = ca.wallDist;
          const cb = this.bound(b.x, b.z, b.stats.radius);
          b.x = cb.x;
          b.z = cb.z;
          b.wallDist = cb.wallDist;
        }
      }
    }
  }

  private testHitWindow(
    attacker: Pick<FighterRuntime, 'x' | 'z' | 'yaw'>,
    target: Pick<FighterRuntime, 'x' | 'z' | 'stats'>,
    hw: HitWindowSpec,
    extraReach = 0,
  ): { hit: boolean; isSweetSpot: boolean; efficiency: number } {
    const dx = target.x - attacker.x;
    const dz = target.z - attacker.z;
    const dist = Math.hypot(dx, dz);
    const sinY = Math.sin(attacker.yaw);
    const cosY = Math.cos(attacker.yaw);
    const fwd = dx * sinY + dz * cosY;
    const side = dx * cosY - dz * sinY;

    const g = hw.geometry;
    let hit = false;

    if (g.shape === 'transverse_line') {
      const fwdCenter = g.offsetForward ?? (g.minReach + g.maxReach) * 0.5;
      const halfSpan = (g.width ?? g.maxReach * 2) * 0.5 + target.stats.radius * 0.85;
      const halfThick = (g.radius ?? 0.24) + target.stats.radius;
      hit = Math.abs(fwd - fwdCenter) <= halfThick && Math.abs(side) <= halfSpan;
    } else if (g.shape === 'capsule_sweep') {
      const halfW = (g.width ?? 0.42) * 0.5 + target.stats.radius;
      hit =
        fwd >= g.minReach - target.stats.radius &&
        fwd <= g.maxReach + extraReach + target.stats.radius &&
        Math.abs(side) <= halfW;
    } else {
      const maxR = g.maxReach + extraReach + target.stats.radius * 0.85;
      const minR = Math.max(0, g.minReach - target.stats.radius * 0.6);
      if (dist <= maxR && dist >= minR) {
        const relAngle = Math.atan2(side, fwd);
        const a0 = g.arcStartRad ?? -1.1;
        const a1 = g.arcEndRad ?? 1.1;
        const pad = Math.atan2(target.stats.radius * 0.75, Math.max(0.45, dist));
        const lo = Math.min(a0, a1) - pad;
        const hi = Math.max(a0, a1) + pad;
        hit = relAngle >= lo && relAngle <= hi;
      }
    }

    if (!hit) return { hit: false, isSweetSpot: false, efficiency: 0 };

    const ss = hw.sweetSpot;
    const metricDist = g.shape === 'transverse_line' ? Math.abs(side) : dist;
    if (metricDist >= ss.idealMin && metricDist <= ss.idealMax) {
      return { hit: true, isSweetSpot: true, efficiency: ss.sweetBonus };
    }
    if (metricDist < ss.idealMin) {
      return { hit: true, isSweetSpot: false, efficiency: ss.innerEfficiency };
    }
    return { hit: true, isSweetSpot: false, efficiency: 1.0 };
  }

  private getActiveHitWindows(f: FighterRuntime): HitWindowSpec[] {
    if (f.state !== 'attack' || !f.activeMove) return [];
    const kin = f.activeMove.kinematic;
    if (isVectorAttack(f.activeMove)) {
      return kin.hitWindows.filter(hw => f.moveTime >= hw.tStart && f.moveTimePrev <= hw.tEnd);
    }
    return kin.hitWindows.filter((hw) => {
      const span = resolveEffectiveHitWindowSpan(kin, hw);
      return f.moveTime >= span.tStart && f.moveTime <= span.tEnd;
    });
  }

  /** 检查贴墙死角面墙宽弧挥砍是否刮壁弹刀（直刺与正常身位免疫） */
  private tryTriggerWallClank(attacker: FighterRuntime, move: CombatMoveDef, activeWindows: HitWindowSpec[]): boolean {
    const allowsClank = activeWindows.some((hw) => resolveHitWindowMath(move, hw).checkWallClank);
    if (!allowsClank || attacker.clankedThisMove || attacker.wallDist > 0.24) return false;
    const limit = Math.max(1.0, this.arenaRadius - attacker.stats.radius);
    let nearestNx = 0;
    let nearestNz = 0;
    let bestD = Infinity;
    if (this.terrain) {
      const wall = this.bound(attacker.x, attacker.z, attacker.stats.radius);
      bestD = wall.wallDist; nearestNx = -wall.wallNx; nearestNz = -wall.wallNz;
    } else for (const n of OCTAGON_NORMALS) {
      const d = limit - (attacker.x * n.nx + attacker.z * n.nz);
      if (d < bestD) {
        bestD = d;
        nearestNx = n.nx;
        nearestNz = n.nz;
      }
    }
    if (bestD > 0.24) return false;
    // 只有真正面朝墙壁（dot >= 0.70）近贴挥宽弧时才触发弹刀
    const atkDirX = Math.sin(attacker.yaw);
    const atkDirZ = Math.cos(attacker.yaw);
    const facingIntoWall = atkDirX * nearestNx + atkDirZ * nearestNz;
    if (facingIntoWall < 0.70) return false;

    attacker.clankedThisMove = true;
    attacker.weaponInPosition = 0.25;
    attacker.guardIntegrity = Math.max(0.35, attacker.guardIntegrity - 0.24);
    attacker.recoveryRemaining = Math.max(attacker.recoveryRemaining, 0.44);
    attacker.hitstunDuration = 0.34;
    attacker.vx = -nearestNx * 3.2;
    attacker.vz = -nearestNz * 3.2;
    attacker.hitstopTimer = 0.075;
    this.enterState(attacker, 'hitstun');
    this.addCameraShake(0.16);
    const sparkPos = new THREE.Vector3(
      attacker.x + nearestNx * 0.52,
      0.86,
      attacker.z + nearestNz * 0.52,
    );
    this.pushPulse('clash_spark', sparkPos, 0.32, '#FFE082', 1.1);
    this.pushCallout(attacker.x, 1.72, attacker.z, '弹刀', '#FFD166', 1.08);
    return true;
  }

  /** 点亮所有对本次关键攻击做出真实贡献的旧招残影，按贡献呈不同深度并在记忆窗内可反复触发 */
  private triggerEchoFlashes(credit: EchoCredit, hitPoint: THREE.Vector3): void {
    const maxContrib = Math.max(0.01, ...credit.links.map((l) => l.contribution));
    const sumContrib = Math.max(0.01, credit.links.reduce((s, l) => s + l.contribution, 0));
    const tierNum: 1 | 2 | 3 = credit.isConvergence ? 3 : credit.echoTier === 2 ? 2 : 1;
    const echoDur = credit.isConvergence ? 0.96 : credit.echoTier >= 2 ? 0.72 : 0.56;

    credit.links.forEach((link, idx) => {
      link.intent.consumedCount += 1;
      const srcActor = this.fighters.find((x) => x.config.id === link.intent.actorId);
      const relRatio = clamp01(link.contribution / maxContrib);
      const absRatio = clamp01(link.contribution / 0.55);
      const share = clamp01(link.contribution / sumContrib);
      const contributionDepth = clamp01(0.18 + 0.82 * (0.58 * relRatio + 0.42 * absRatio));

      this.echoFlashes.push({
        id: this.nextEventId++,
        attackerId: link.intent.actorId,
        weaponId: link.intent.weaponId,
        bodyTintHex: srcActor?.config.bodyTintHex,
        worldX: link.intent.worldX,
        worldZ: link.intent.worldZ,
        yaw: link.intent.yaw,
        kinematicSnapshot: link.intent.kinematicSnapshot,
        echoArcPoints: link.intent.echoArcPoints,
        // 保留各旧招自身代表色，使「残影归一」时能清晰分辨不同前序攻击共同汇成终结一击
        colorHex: link.intent.echoColorHex,
        targetX: hitPoint.x,
        targetY: hitPoint.y,
        targetZ: hitPoint.z,
        age: 0,
        duration: echoDur,
        isConvergence: credit.isConvergence,
        echoTier: tierNum,
        stationaryEcho: (link.intent.delivery ?? 'melee') !== 'melee',
        contribution: link.contribution,
        contributionShare: share,
        contributionDepth,
        rankIndex: idx,
        totalLinks: credit.links.length,
        channel: link.channel,
        label: link.intent.moveName,
      });
    });

    const slowDur = credit.isConvergence ? 0.76 : credit.echoTier >= 2 ? 0.50 : 0.34;
    const slowScale = credit.isConvergence ? 0.12 : credit.echoTier >= 2 ? 0.18 : 0.26;
    if (this.echoSlowTimer < slowDur * 0.85) {
      this.echoSlowDuration = slowDur;
      this.echoSlowTimer = slowDur;
      this.echoSlowMinScale = slowScale;
    }
    this.echoConvergencePoint = {
      x: hitPoint.x,
      y: hitPoint.y,
      z: hitPoint.z,
      colorHex: credit.isConvergence ? '#FFD866' : credit.links[0]!.intent.echoColorHex,
    };
    if (credit.isConvergence) {
      this.matchStats.convergences += 1;
    }
  }

  /** 第 2 / 3 / 4 层防御结算：先计算破盾/破势结果，再判断是否为真正「关键一击」唤醒残影归一 */
  private contactFeedback(attacker: FighterRuntime, target: FighterRuntime, window: HitWindowSpec | undefined,
    kind: WorldVfxPulse['kind'], point: THREE.Vector3, color: string, scale: number, duration: number,
    attackerStop: number, targetStop: number, shake: number): void {
    let sound: WorldVfxPulse['sound'];
    switch (window?.id) {
      case 'vd_catch_advance_R':
        sound = 'graze';
        attackerStop = 0; targetStop = .008; shake = 0; scale *= .32; duration = .12;
        break;
      case 'vd_catch_cleave_R':
      case 'vd_catch_cleave_L':
        if (attacker.weaponState.vdCleaveFelt) {
          attackerStop = 0; shake = 0; scale *= .52;
        } else {
          sound = 'twin_cut';
          attackerStop = Math.max(.05, attackerStop); shake = Math.max(.18, shake);
          attacker.weaponState.vdCleaveFelt = true;
        }
        break;
      case 'vd_flank_flank_R': sound = 'flank_right'; break;
      case 'vd_flank_flank_L': sound = 'flank_left'; break;
    }
    attacker.hitstopTimer = Math.max(attacker.hitstopTimer, attackerStop);
    target.hitstopTimer = Math.max(target.hitstopTimer, targetStop);
    this.addCameraShake(shake);
    this.pushPulse(kind, point, duration, color, scale, undefined, sound);
  }

  private applyBreachDamage(params: {
    attacker: FighterRuntime;
    target: FighterRuntime;
    move: CombatMoveDef;
    hitWindow?: HitWindowSpec;
    credit: ContactContext;
    hitPoint: THREE.Vector3;
    dirX: number;
    dirZ: number;
    efficiency: number;
    isSweetSpot: boolean;
    pushAngleRad?: number;
  }): void {
    const {
      attacker,
      target,
      move,
      hitWindow,
      credit,
      hitPoint,
      dirX,
      dirZ,
      efficiency,
      isSweetSpot,
      pushAngleRad = 0,
    } = params;

    const hwMath = resolveHitWindowMath(move, hitWindow);

    if (move.ultimateGainOnHit) this.gainEnergy(attacker, 'ultimate', move.ultimateGainOnHit);
    const previousState = target.state;
    const previousBind = target.immobilizedTimer;
    const preHp = target.hp;

    const defense = resolveFourLayerDefense({
      rawPower: hwMath.damage * contactHandling(attacker) * efficiency,
      penetration: hwMath.penetration * attacker.stats.penetrationMult,
      shieldOverloadMult: hwMath.shieldOverloadMult,
      preparationMult: credit.preparationMult,
      isSweetSpot,
      targetShield: target.shield,
      targetMaxShield: target.stats.maxShield,
      targetShieldOverloadTimer: target.shieldOverloadTimer,
      targetArmor: target.armor,
      targetMaxArmor: target.stats.maxArmor,
      targetHp: target.hp,
      targetMaxHp: target.stats.maxHp,
      rangedShieldPenetration:
        hwMath.rangedShieldPenetration ?? ((move.delivery ?? 'melee') !== 'melee' ? 0.35 : 0),
      nullifiesShield: hwMath.nullifiesShield,
      ignoreShield: hwMath.ignoreShield,
      bruteBypassBonus: hwMath.bruteBypassBonus + attacker.stats.bruteBypassBonus,
      armorWearMult: hwMath.armorWearMult * attacker.stats.armorWearBonus,
      sweetSpotBonusAdd: attacker.stats.sweetSpotBonusAdd,
      constitutionFactor: target.stats.constitutionFactor,
      scarThreshold: target.stats.scarThreshold,
      scars: target.scars,
    });

    const sweetPoiseMult = isSweetSpot ? Math.max(1.05, 1.15 + attacker.stats.sweetSpotBonusAdd) : 1.0;
    const poiseDmg =
      hwMath.poiseDamage *
      contactHandling(attacker) *
      sweetPoiseMult *
      Math.min(1.5, credit.preparationMult);
    for (const id of credit.consumedPrepIds) this.consumePreparation(attacker, id);

    target.shield = Math.max(0, target.shield - defense.shieldDamage);
    if (defense.shieldDamage > 0) {
      target.shieldRegenDelay = 2.6;
    }
    if (defense.shieldOverloadedNow) {
      target.shieldOverloadTimer = target.stats.shieldOverloadSec;
      this.matchStats.shieldOverloads += 1;
    }
    target.armor = Math.max(0, target.armor - defense.armorDamage);
    if (!this.hpLocked) {
      target.hp = Math.max(0, target.hp - defense.fleshDamage);
    } else {
      target.hp = Math.max(1, target.hp);
    }
    target.woundLevel = computeWoundLevel(target.hp, target.stats.maxHp);

    const cosP = Math.cos(pushAngleRad);
    const sinP = Math.sin(pushAngleRad);
    const pushX = dirX * cosP - dirZ * sinP;
    const pushZ = dirX * sinP + dirZ * cosP;
    const isInwardPull = Math.abs(normalizeAngle(pushAngleRad)) > Math.PI * 0.65;
    let knockMult = 1.0;
    if (isInwardPull) {
      // 勾月曳拉：将远处目标干脆拽回身前约 1.60m 外圈甜点距，绝不穿模飞过背后
      const curDist = Math.hypot(target.x - attacker.x, target.z - attacker.z);
      const pullSpan = clamp01((curDist - 1.35) / 1.55);
      knockMult = 0.28 + 0.96 * pullSpan;
    }

    if (defense.injury === 'scar') {
      target.scars++;
      this.pushCallout(target.x, 2.08, target.z, `伤痕 ×${target.scars}`, '#ffce92', 1);
    } else if (defense.injury === 'tear') {
      target.tearRemaining = TEAR_SECONDS;
      target.poise = Math.max(0, target.poise - target.stats.maxPoise * TEAR_BALANCE_FRACTION);
      this.pushCallout(target.x, 2.08, target.z, '伤痕撕裂', '#ff8078', 1.3);
    }
    target.poise = Math.max(0, target.poise - poiseDmg);
    target.poiseRegenDelay = 1.9;
    target.guardIntegrity = Math.max(0, target.guardIntegrity - 0.34);
    target.weaponInPosition = Math.max(0.18, target.weaponInPosition - 0.36);
    target.forcedRetreatTimer = Math.max(
      target.forcedRetreatTimer,
      hwMath.forcedRetreatSec ?? (move.heavyBreak ? 1.15 : 0.78),
    );
    target.forcedRetreatDirX = pushX;
    target.forcedRetreatDirZ = pushZ;
    target.recoveryRemaining = Math.max(target.recoveryRemaining, 0.48);
    target.hitFlashTimer = Math.max(target.hitFlashTimer, hitWindow?.id === 'vd_catch_advance_R' ? .035 : .11);
    const dashArmor = inPickupDash(target) && move.slot === 'light' && !move.heavyBreak;
    if (!dashArmor) {
      target.vx = pushX * hwMath.knockback * knockMult;
      target.vz = pushZ * hwMath.knockback * knockMult;
    }

    if (move.grantsPrep && !move.grantsPrep.onComplete) {
      this.grantPreparation(attacker, {
        id: move.grantsPrep.id,
        label: move.grantsPrep.label,
        duration: move.grantsPrep.duration,
        potency: move.grantsPrep.potency,
        reactive: false,
        colorHex: move.grantsPrep.colorHex,
      });
    }

    if (hwMath.immobilizeSec && hwMath.immobilizeSec > 0 && target.hp > 0) {
      const lockCol = hwMath.immobilizeColorHex ?? '#38B6FF';
      const scaledLockSec = hwMath.immobilizeSec * target.stats.controlDurationScale;
      target.immobilizedTimer = Math.max(target.immobilizedTimer, scaledLockSec);
      target.immobilizedDuration = Math.max(target.immobilizedDuration, scaledLockSec);
      target.immobilizedColorHex = lockCol;
      target.activeMove = null;
      target.vx = 0;
      target.vz = 0;
      if (target.state !== 'dead' && target.state !== 'stagger') {
        this.enterState(target, 'idle');
      }
      this.pushPulse('shock_ring', new THREE.Vector3(target.x, 0.08, target.z), scaledLockSec, lockCol, 1.45);
      this.pushCallout(target.x, 2.08, target.z, '封锁', '#7DE8FF', 1.24);
    }

    const stop =
      move.hitstop *
      (defense.shieldOverloadedNow || defense.bruteBypassed ? 1.32 : 1.0);

    if (attacker.config.controllerKind === 'player') this.matchStats.hitsLanded += 1;
    if (target.config.controllerKind === 'player') this.matchStats.hitsTaken += 1;

    const isBigMoment = defense.shieldOverloadedNow || defense.bruteBypassed;
    this.contactFeedback(attacker, target, hitWindow,
      isVectorAttack(move) ? 'vector_hit' : 'hit_spark',
      hitPoint,
      defense.outcomeTag === 'shield_deflect'
          ? '#5CE1FF'
          : attacker.kit.accentColorHex,
      isBigMoment ? 1.25 : 0.95, .34, stop, stop, isBigMoment ? .26 : .15,
    );

    const targetCastSlot = target.state === 'attack' ? target.activeMove?.slot : undefined;
    const resistsStagger = targetCastSlot === 'ultimate' || dashArmor;
    const targetHasSkillArmor =
      targetCastSlot === 'skill' &&
      !move.heavyBreak &&
      move.slot !== 'skill' &&
      move.slot !== 'ultimate' &&
      !defense.shieldOverloadedNow &&
      target.poise > 0;

    if (target.hp <= 0) {
      this.enterState(target, 'dead');
      this.addCameraShake(0.45);
      this.pushPulse('shock_ring', new THREE.Vector3(target.x, 0.08, target.z), 0.72, '#FFD166', 2.3);
      this.pushCallout(target.x, 1.72, target.z, `-${Number(defense.fleshDamage.toFixed(2))}`, '#FF595E', 1.48);
    } else if (defense.shieldOverloadedNow) {
      if (target.state !== 'stagger' && !resistsStagger) {
        this.enterState(target, 'stagger');
        this.matchStats.guardBreaks += 1;
      }
      this.pushPulse('shock_ring', new THREE.Vector3(target.x, 0.08, target.z), 0.56, '#5BE6FF', 1.85);
      this.pushCallout(
        target.x,
        1.88,
        target.z,
        defense.fleshDamage > 0 ? `破盾 -${Number(defense.fleshDamage.toFixed(2))}` : '破盾',
        '#5BE6FF',
        1.30,
      );
    } else if (defense.bruteBypassed) {
      if (!resistsStagger && !targetHasSkillArmor) {
        target.hitstunDuration = 0.34 * target.stats.hitstunScale;
        this.enterState(target, 'hitstun');
      }
      this.pushPulse('shock_ring', new THREE.Vector3(target.x, 0.08, target.z), 0.42, '#FF9F1C', 1.45);
      if (defense.fleshDamage > 0) this.pushCallout(target.x, 1.82, target.z, `-${Number(defense.fleshDamage.toFixed(2))}`, '#FF9F1C', 1.28);
    } else if (defense.outcomeTag === 'shield_deflect') {
      if (target.poise <= 0 && target.state !== 'stagger' && !resistsStagger) {
        this.enterState(target, 'stagger');
        this.matchStats.guardBreaks += 1;
        this.pushCallout(target.x, 1.80, target.z, '破防', '#FFB703', 1.22);
      } else {
        if (target.state !== 'stagger' && !resistsStagger && !targetHasSkillArmor) {
          target.hitstunDuration = (move.heavyBreak ? 0.26 : 0.16) * target.stats.hitstunScale;
          this.enterState(target, 'hitstun');
        }
        if (defense.shieldDamage > 0) {
          this.pushCallout(target.x, 1.66, target.z, `-${defense.shieldDamage}`, '#7DE8FF', 1.02);
        }
      }
    } else {
      if (target.poise <= 0 && target.state !== 'stagger' && !resistsStagger) {
        this.enterState(target, 'stagger');
        this.matchStats.guardBreaks += 1;
      } else if (target.state !== 'stagger' && !resistsStagger && !targetHasSkillArmor) {
        target.hitstunDuration = (move.heavyBreak ? 0.36 : 0.25) * target.stats.hitstunScale;
        this.enterState(target, 'hitstun');
      }
      if (defense.fleshDamage > 0) {
        this.pushCallout(
          target.x,
          1.76,
          target.z,
          `-${Number(defense.fleshDamage.toFixed(2))}`,
          defense.fleshDamage >= 35 ? '#FF595E' : '#FFD166',
          defense.fleshDamage >= 35 ? 1.32 : 1.16,
        );
      }
    }
    this.strikes.push({ actor: attacker.config.id, target: target.config.id, move: move.id,
      start: this.projectileOrigin ?? attacker.startFrame, window: hitWindow?.id ?? move.id, point: hitPoint,
      effect: target.state === 'dead' ? 'kill' : defense.shieldOverloadedNow ? 'overload'
        : target.state === 'stagger' && previousState !== 'stagger' ? 'stagger'
        : target.immobilizedTimer > previousBind ? 'bind' : target.hp < preHp ? 'wound' : 'contact' });

  }

  private getProjectileSnapshots(): ProjectileSnapshot[] {
    return this.projectiles.map((p) => {
      const spd = Math.hypot(p.vx, p.vy, p.vz);
      return {
        id: p.id,
        ownerId: p.ownerId,
        ownerTeam: p.ownerTeam,
        weaponId: p.weaponId,
        moveId: p.move.id,
        x: p.x,
        y: p.y,
        z: p.z,
        vx: p.vx,
        vy: p.vy,
        vz: p.vz,
        radius: p.radius,
        colorHex: p.colorHex,
        age: p.age,
        maxLifetime: p.maxLifetime,
        trailLen: Math.max(0.45, Math.min(2.2, spd * 0.055)),
        visualStyle: p.spec.visualStyle,
        rollRad: p.rollRad,
        waveRadius: p.spec.waveRadius,
        waveSpanRad: p.spec.waveSpanRad,
      };
    });
  }

  private spawnProjectile(
    attacker: FighterRuntime,
    move: CombatMoveDef,
    hitWindow?: HitWindowSpec,
  ): void {
    const spec = projectileSpec(move, hitWindow);
    const sinY = Math.sin(attacker.yaw);
    const cosY = Math.cos(attacker.yaw);
    const sideX = cosY;
    const sideZ = -sinY;
    const fwd = spec.spawnForward ?? 0.85;
    const lat = spec.spawnSide ?? 0;
    const spawnY = spec.spawnHeight ?? 1.08;
    const speed = Math.max(1.5, spec.speed);
    const maxLifetime = spec.lifetimeSec ?? spec.maxRange / speed;
    const effectiveMove =
      spec.rangedShieldPenetration !== undefined
        ? { ...move, rangedShieldPenetration: spec.rangedShieldPenetration, delivery: 'projectile' as const }
        : { ...move, delivery: 'projectile' as const };
    const fanAngles = spec.fanAnglesRad && spec.fanAnglesRad.length > 0 ? spec.fanAnglesRad : [0];

    for (let idx = 0; idx < fanAngles.length; idx++) {
      const fanYaw = attacker.yaw + fanAngles[idx]!;
      const fSin = Math.sin(fanYaw);
      const fCos = Math.cos(fanYaw);
      this.projectiles.push({
        id: this.nextEventId++,
        startFrame: attacker.startFrame,
        ownerId: attacker.config.id,
        ownerTeam: attacker.config.team,
        weaponId: attacker.kit.weaponId,
        move: effectiveMove,
        hitWindow,
        spec,
        x: attacker.x + sinY * fwd + sideX * lat + fSin * 0.16,
        y: spawnY,
        z: attacker.z + cosY * fwd + sideZ * lat + fCos * 0.16,
        vx: fSin * speed,
        vy: 0,
        vz: fCos * speed,
        radius: spec.radius,
        colorHex: spec.colorHex ?? move.kinematic.echoColorHex,
        age: 0,
        rollRad: spec.fanRollsRad?.[idx] ?? 0,
        maxLifetime,
        hitTargetIds: new Set(),
      });
    }
  }

  private resolveTargetEvade(params: {
    attacker: FighterRuntime;
    target: FighterRuntime;
    move: CombatMoveDef;
    hitWindow?: HitWindowSpec;
    credit: ContactContext;
    dirX: number;
    dirZ: number;
    evadeKey: string;
  }): 'evaded' {
    const { attacker, target, move, hitWindow, credit, dirX, dirZ, evadeKey } = params;
    if (target.evadedRegistry.has(evadeKey)) return 'evaded';
    target.evadedRegistry.add(evadeKey);
    if (inPickupDash(target)) target.weaponState.vdDashEvaded = true;
    if (target.manualEvade) {
      this.energyEvent(target, 'manualEvade');
      target.manualEvade = false;
    }

    const hwMath = resolveHitWindowMath(move, hitWindow);
    const imp = hwMath.impulse;
    const isCleanEvade = !hwMath.forcesRetreat && imp < 0.58;

    if (isCleanEvade) {

      target.perfectEvadeFlash = 0.40;
      this.grantPreparation(target, {
        id: 'evade_poise',
        label: '退势预备',
        duration: 4.0,
        potency: 0.60,
        reactive: true,
        colorHex: '#7DE8FF',
      });
      if (target.config.controllerKind === 'player') {
        this.perfectEvadeSlowTimer = 0.22;
        this.matchStats.perfectEvades += 1;
      }
      this.pushPulse('perfect_evade', new THREE.Vector3(target.x, 0.78, target.z), 0.34, '#7DE8FF', 1.1);
      this.pushCallout(target.x, 1.78, target.z, '闪避', '#7DE8FF', 1.05);
      return 'evaded';
    }

    // 重技迫使仓促后撤：未能从容避开，清除任何即时产生的退势预备以免白嫖无敌保命
    this.consumePreparation(target, 'evade_poise');
    const balDrop = clamp01(0.24 + imp * 0.16);
    target.poise = Math.max(target.stats.maxPoise * 0.14, target.poise - target.stats.maxPoise * balDrop);
    target.poiseRegenDelay = 1.2;
    target.weaponInPosition = Math.max(0.45, target.weaponInPosition - 0.26);
    target.guardIntegrity = Math.max(0.42, target.guardIntegrity - 0.22);
    target.forcedRetreatTimer = Math.max(target.forcedRetreatTimer, 1.38);
    target.forcedRetreatDirX = dirX;
    target.forcedRetreatDirZ = dirZ;
    target.recoveryRemaining = Math.max(target.recoveryRemaining, 0.42);
    target.vx = dirX * Math.max(4.8, hwMath.knockback * 1.15);
    target.vz = dirZ * Math.max(4.8, hwMath.knockback * 1.15);

    this.pushPulse('shock_ring', new THREE.Vector3(target.x, 0.08, target.z), 0.32, '#FFD479', 1.05);
    this.pushCallout(target.x, 1.76, target.z, '闪避', '#FFD479', 1.05);
    return 'evaded';
  }

  /**
   * 远程统一结算管线（projectile / ray / cast）：
   * - 不触发近战拼刀，不吃常规正面防线格挡与精准弹反；
   * - 仅当攻击为 'projectile' 且受击方正执行明确声明 blocksProjectile: true 的招式时可击落拦截；
   * - 命中健在偏转护盾时仍保留 rangedShieldPenetration 穿透比例。
   */
  private meetCounter(
    attacker: FighterRuntime, target: FighterRuntime, move: CombatMoveDef,
    hw: HitWindowSpec | undefined, point: THREE.Vector3,
  ): 'win' | 'draw' | 'loss' | undefined {
    if (target.defenseAction !== 'waiting') return;
    const facing = { ...rest(Math.atan2(attacker.x - target.x, attacker.z - target.z)), hasAim: true };
    if (!this.tryStartMove(target, GLOBAL_COUNTER_CLASH, facing, 'clash')) return;
    target.moveTime = GLOBAL_COUNTER_CLASH.startupSec;
    // Resolve the incoming contact exactly once. The bind's animation has no separate damage pass.
    const clash = evaluateClashExchange({
      moveA: move, hitWindowA: hw, weightA: attacker.kit.weight,
      stabilityA: attacker.poise / attacker.stats.maxPoise,
      aftermathMultA: this.contactContext(attacker, target, move).preparationMult,
      impulseMultA: attacker.stats.clashImpulseMult * attacker.stats.weaponHandlingRatio,
      moveB: GLOBAL_COUNTER_CLASH, hitWindowB: GLOBAL_COUNTER_CLASH.kinematic.hitWindows[0],
      weightB: target.kit.weight, stabilityB: target.poise / target.stats.maxPoise, aftermathMultB: 1,
      impulseMultB: 1.16 * target.stats.clashImpulseMult * target.stats.weaponHandlingRatio,
    });
    this.matchStats.clashes++;
    const melee = (move.delivery ?? 'melee') === 'melee' && !hw?.spawnProjectiles;
    target.hitstopTimer = 0.075;
    if (melee) attacker.hitstopTimer = 0.075;
    this.pushPulse('clash_spark', point, 0.36, '#FFE98A', 1.35);
    const result = clash.outcome === 'draw' ? 'draw' : clash.outcome === 'attacker_wins' ? 'loss' : 'win';
    this.pushCallout(point.x, 1.82, point.z, result === 'draw' ? '拼平' : result === 'win' ? '反击得势' : '反击失手', '#FFE98A', 1.15);
    if (result === 'draw') {
      target.defenseRefund = 25;
      if (melee) this.unlockPostClashCancel(attacker, move);
    } else if (result === 'loss') {
      target.defenseRefund = 50;
      target.defenseAction = 'loss';
      target.hitstunDuration = 0.46;
      this.enterState(target, 'hitstun');
    } else if (melee) {
      attacker.hitstunDuration = 0.46;
      this.enterState(attacker, 'hitstun');
    }
    return result;
  }

  private resolveRangedAttackHit(params: {
    attacker: FighterRuntime;
    target: FighterRuntime;
    move: CombatMoveDef;
    hitWindow?: HitWindowSpec;
    hitPoint: THREE.Vector3;
    dirX: number;
    dirZ: number;
    efficiency: number;
    isSweetSpot: boolean;
    delivery: AttackDeliveryKind;
    sourceKey: string;
  }): 'hit' | 'evaded' | 'blocked_projectile' {
    const { attacker, target, move, hitWindow, hitPoint, dirX, dirZ, efficiency, isSweetSpot, delivery, sourceKey } = params;

    const credit = this.contactContext(attacker, target, move);
    const counter = this.meetCounter(attacker, target, move, hitWindow, hitPoint);
    if (counter === 'win' || counter === 'draw') return 'blocked_projectile';

    if (isEvadingContact(target)) {
      this.resolveTargetEvade({
        attacker,
        target,
        move,
        hitWindow,
        credit,
        dirX,
        dirZ,
        evadeKey: sourceKey,
      });
      return 'evaded';
    } else if (delivery === 'projectile') {
      // 仅主动声明 blocksProjectile: true 的技能在有效窗口朝向来袭方向时可击落实体弹丸
      const toIncomingYaw = Math.atan2(-dirX, -dirZ);
      const facingIncoming = Math.abs(normalizeAngle(toIncomingYaw - target.yaw)) <= 1.22;
      const canIntercept =
        target.state === 'attack' &&
        target.activeMove?.blocksProjectile === true &&
        target.moveTime >= Math.max(0.02, target.activeMove.startupSec * 0.25) &&
        target.moveTime <= target.activeMove.comboCancelAt + 0.12 &&
        facingIncoming;
      if (canIntercept) {
        target.hitstopTimer = 0.045;

        this.addCameraShake(0.10);
        this.pushPulse('parry_spark', hitPoint, 0.34, '#A5F3FC', 1.15);
        this.pushCallout(hitPoint.x, hitPoint.y + 0.72, hitPoint.z, '截击', '#A5F3FC', 1.0);
        return 'blocked_projectile';
      }
    }

    this.applyBreachDamage({
      attacker,
      target,
      move,
      hitWindow,
      credit,
      hitPoint,
      dirX,
      dirZ,
      efficiency,
      isSweetSpot,
    });
    return 'hit';
  }

  private stepProjectiles(dt: number): void {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i]!;
      p.age += dt;
      if (p.age >= p.maxLifetime) {
        this.projectiles.splice(i, 1);
        continue;
      }

      const prevX = p.x;
      const prevZ = p.z;
      if (p.spec.gravity) {
        p.vy -= p.spec.gravity * dt;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;

      const wallCheck = this.bound(p.x, p.z, p.radius);
      if (wallCheck.hitWall || (this.terrain && !this.terrain.lineOpen(prevX, prevZ, p.x, p.z)) || p.y <= 0.05) {
        this.pushPulse('guard_spark', new THREE.Vector3(wallCheck.x, Math.max(0.12, p.y), wallCheck.z), 0.24, p.colorHex, 0.85);
        this.projectiles.splice(i, 1);
        continue;
      }

      if (this.winnerTeam !== null) continue;

      const owner = this.fighters.find((f) => f.config.id === p.ownerId);
      if (!owner) {
        this.projectiles.splice(i, 1);
        continue;
      }

      const segDx = p.x - prevX;
      const segDz = p.z - prevZ;
      const segLenSq = segDx * segDx + segDz * segDz;
      const travelLen = Math.hypot(p.vx, p.vz) || 1;
      const dirX = p.vx / travelLen;
      const dirZ = p.vz / travelLen;

      let consumed = false;
      for (const target of this.fighters) {
        if (target.config.team === p.ownerTeam || target.state === 'dead') continue;
        if (p.hitTargetIds.has(target.config.id)) continue;
        if (p.y < 0.05 || p.y > 1.85) continue;

        const u =
          segLenSq > 1e-6
            ? clamp01(((target.x - prevX) * segDx + (target.z - prevZ) * segDz) / segLenSq)
            : 1;
        const cx = prevX + segDx * u;
        const cz = prevZ + segDz * u;
        const hitDist = Math.hypot(target.x - cx, target.z - cz);
        if (hitDist > target.stats.radius + p.radius + 0.12) continue;

        p.hitTargetIds.add(target.config.id);
        this.noteContact(owner, target, p.startFrame);
        owner.lastAttackedTargetId = target.config.id;
        this.projectileOrigin = p.startFrame;
        const outcome = this.resolveRangedAttackHit({
          attacker: owner,
          target,
          move: p.move,
          hitWindow: p.hitWindow,
          hitPoint: new THREE.Vector3(cx, Math.max(0.72, Math.min(1.55, p.y)), cz),
          dirX,
          dirZ,
          efficiency: 1.0,
          isSweetSpot: false,
          delivery: 'projectile',
          sourceKey: `proj:${p.id}`,
        });
        this.projectileOrigin = undefined;
        if (outcome === 'hit' || outcome === 'blocked_projectile') {
          consumed = true;
          break;
        }
      }

      if (consumed) {
        this.projectiles.splice(i, 1);
      }
    }
  }

  private noteContact(actor: FighterRuntime, target: FighterRuntime, start: number): void {
    const probe = this.contactProbe;
    if (probe && probe.actor === actor.config.id && probe.target === target.config.id && probe.start === start) probe.touched = true;
  }

  private resolveCombatHits(): void {
    for (const attacker of this.fighters) {
      if (attacker.state !== 'attack' || !attacker.activeMove || attacker.hitstopTimer > 0 || attacker.activeMove === GLOBAL_COUNTER_CLASH) continue;
      const move = attacker.activeMove;
      const delivery = move.delivery ?? 'melee';
      const activeWindows = this.getActiveHitWindows(attacker);
      if (activeWindows.length === 0) continue;

      // 弹丸类攻击到达释放窗后脱离母体独立飞行，不走近战接触判定
      if (delivery === 'projectile') {
        for (const hw of activeWindows) {
          const spawnKey = `proj_spawn:${hw.id}`;
          if (attacker.hitRegistry.has(spawnKey)) continue;
          attacker.hitRegistry.set(spawnKey, new Set());
          this.spawnProjectile(attacker, move, hw);
        }
        continue;
      }

      // 1. 窄地宽弧贴墙弹刀检查（仅近战挥砍）
      if (delivery === 'melee' && this.tryTriggerWallClank(attacker, move, activeWindows)) continue;

      // Freeze geometry before settling this frame. The two simultaneous piercing
      // contacts can then use opposite blade origins even if the first causes recoil.
      const bladeHits = isVectorAttack(move) ? new Map<string, Map<string, VectorContact>>() : undefined;
      if (bladeHits) {
        for (const window of activeWindows) {
          const contacts = new Map<string, VectorContact>();
          for (const victim of this.fighters) {
            if (victim.config.team === attacker.config.team || victim.state === 'dead' ||
                attacker.hitRegistry.get(window.id)?.has(victim.config.id)) continue;
            const contact = vectorContact(move, attacker.weaponState, window, attacker.moveTimePrev,
              attacker.moveTime, attacker, attacker.moveTime, victim, victim.stats.radius);
            if (!contact) continue;
            if (this.terrain) {
              const fromCast = move.id === 'vd_ultimate' && window.id.endsWith('_L');
              const originX = fromCast ? Number(attacker.weaponState.vdStartX) : attacker.x;
              const originZ = fromCast ? Number(attacker.weaponState.vdStartZ) : attacker.z;
              if (!this.terrain.lineOpen(originX, originZ, contact.hilt.x, contact.hilt.z) ||
                  !this.terrain.lineOpen(contact.hilt.x, contact.hilt.z, victim.x, victim.z)) continue;
            }
            contacts.set(victim.config.id, contact);
          }
          bladeHits.set(window.id, contacts);
        }
      }
      for (const hw of activeWindows) {
        if (hw.spawnProjectiles) {
          const spawnKey = `proj_spawn:${hw.id}`;
          if (!attacker.hitRegistry.has(spawnKey)) {
            attacker.hitRegistry.set(spawnKey, new Set());
            this.spawnProjectile(attacker, move, hw);
          }
          continue;
        }

        const hwMath = resolveHitWindowMath(move, hw);
        let hitSet = attacker.hitRegistry.get(hw.id);
        if (!hitSet) {
          hitSet = new Set();
          attacker.hitRegistry.set(hw.id, hitSet);
        }

        for (const target of this.fighters) {
          if (target === attacker || target.config.team === attacker.config.team || target.state === 'dead') continue;
          if (hitSet.has(target.config.id)) continue;

          // 对正在闪避的目标，重招/迫退技享有后撤压迫容差（以便正确结算“重劈迫使仓促后退” vs “轻砍从容闪开”）
          const targetIsEvading = isEvadingContact(target);
          const evadeExtraReach =
            targetIsEvading && (hwMath.forcesRetreat || hwMath.impulse >= 0.58) ? 0.92 : 0;

          const blade = bladeHits?.get(hw.id)?.get(target.config.id);
          if (bladeHits && !blade) continue;
          const res = blade ? { hit: true, ...blade } : this.testHitWindow(attacker, target, hw, evadeExtraReach);
          if (!res.hit || (!blade && this.terrain && !this.terrain.lineOpen(attacker.x, attacker.z, target.x, target.z))) continue;
          this.noteContact(attacker, target, attacker.startFrame);

          attacker.lastAttackedTargetId = target.config.id;

          const source = blade?.hilt ?? attacker;
          const pushDirX = target.x - source.x;
          const pushDirZ = target.z - source.z;
          const pushLen = Math.hypot(pushDirX, pushDirZ) || 1;
          const dirX = pushDirX / pushLen;
          const dirZ = pushDirZ / pushLen;
          const distToTarget = pushLen;
          const toAttackerYaw = Math.atan2(-pushDirX, -pushDirZ);
          const targetFacingDiff = Math.abs(normalizeAngle(toAttackerYaw - target.yaw));

          if (delivery !== 'melee') {
            const rangedHitPoint = blade?.point ?? new THREE.Vector3(target.x, 0.96, target.z);
            const outcome = this.resolveRangedAttackHit({
              attacker,
              target,
              move,
              hitWindow: hw,
              hitPoint: rangedHitPoint,
              dirX,
              dirZ,
              efficiency: res.efficiency,
              isSweetSpot: res.isSweetSpot,
              delivery,
              sourceKey: `${attacker.config.id}:${move.id}:${hw.id}:${attacker.startFrame}`,
            });
            if (outcome !== 'evaded' || inPickupDash(target)) {
              hitSet.add(target.config.id);
            }
            if (blade && hw.id === 'vd_ultimate_crescent_L' && outcome === 'hit') {
              this.pushPulse('vector_cleave', blade.point, .45, '#9cffe0', 1, blade.tangentYaw);
            }
            continue;
          }

          const hitPoint = blade?.point ?? new THREE.Vector3(
            (attacker.x + target.x) * 0.5,
            0.88,
            (attacker.z + target.z) * 0.5,
          );

          const counter = this.meetCounter(attacker, target, move, hw, hitPoint);
          if (counter) {
            hitSet.add(target.config.id);
            if (counter === 'loss') {
              this.applyBreachDamage({ attacker, target, move, hitWindow: hw, credit: this.contactContext(attacker, target, move),
                hitPoint, dirX, dirZ, efficiency: res.efficiency, isSweetSpot: res.isSweetSpot });
            }
            if (attacker.state !== 'attack') break;
            continue;
          }

          // 2. 常态双向拼刀（Clash）：双方同在近战交锋段且正面互覆盖即触发拼刀（放宽后手起手门槛以便看清抬手迎击）
          const targetInMeleeExchange =
            move.slot !== 'skill' &&
            move.slot !== 'ultimate' &&
            target.state === 'attack' &&
            target.activeMove !== null &&
            target.activeMove !== GLOBAL_COUNTER_CLASH &&
            target.activeMove.slot !== 'skill' &&
            target.activeMove.slot !== 'ultimate' &&
            (target.activeMove.delivery ?? 'melee') === 'melee' &&
            !target.clashResolvedThisMove &&
            !attacker.clashResolvedThisMove &&
            target.moveTime >= 0.02 &&
            target.moveTime <= target.activeMove.comboCancelAt + 0.08 &&
            targetFacingDiff <= 1.48 &&
            distToTarget <= Math.max(move.reach, target.activeMove.reach) + 0.80;

          if (targetInMeleeExchange && target.activeMove) {
            this.noteContact(target, attacker, target.startFrame);
            const targetMove = target.activeMove;
            attacker.clashResolvedThisMove = true;
            target.clashResolvedThisMove = true;
            hitSet.add(target.config.id);
            for (const tw of targetMove.kinematic.hitWindows) {
              let tSet = target.hitRegistry.get(tw.id);
              if (!tSet) {
                tSet = new Set();
                target.hitRegistry.set(tw.id, tSet);
              }
              tSet.add(attacker.config.id);
            }

            const targetActiveHw = this.getActiveHitWindows(target)[0];
            const creditA = this.contactContext(attacker, target, move);
            const creditB = this.contactContext(target, attacker, targetMove);

            const chainLevel = Math.min(4, Math.max(attacker.clashChainCount, target.clashChainCount));
            const timingBonusA =
              (target.moveTime < targetMove.startupSec * 0.85 ? 1.12 : 1.0) *
              (chainLevel >= 1 && (attacker.comboStep >= 2 || Boolean(move.heavyBreak)) ? 1.06 : 1.0);
            const timingBonusB =
              (targetMove.heavyBreak && target.moveTime >= targetMove.startupSec * 0.45 && move.slot === 'light' && !move.heavyBreak ? 1.08 : 1.0) *
              (chainLevel >= 1 && (target.comboStep >= 2 || Boolean(targetMove.heavyBreak)) ? 1.06 : 1.0);

            const clash = evaluateClashExchange({
              moveA: move,
              hitWindowA: hw,
              weightA: attacker.kit.weight,
              stabilityA: clamp01(attacker.poise / Math.max(1, attacker.stats.maxPoise)),
              aftermathMultA: creditA.preparationMult,
              timingBonusA,
              impulseMultA: attacker.stats.clashImpulseMult * attacker.stats.weaponHandlingRatio,
              moveB: targetMove,
              hitWindowB: targetActiveHw,
              weightB: target.kit.weight,
              stabilityB: clamp01(target.poise / Math.max(1, target.stats.maxPoise)),
              aftermathMultB: creditB.preparationMult,
              timingBonusB,
              impulseMultB: target.stats.clashImpulseMult * target.stats.weaponHandlingRatio,
            });

            const fxScale = 1.48 + chainLevel * 0.18;
            this.matchStats.clashes += 1;
            this.addCameraShake(Math.min(0.38, 0.24 + chainLevel * 0.04));
            this.pushPulse('clash_spark', hitPoint, 0.42, '#FFE98A', fxScale);
            this.pushPulse('shock_ring', new THREE.Vector3(hitPoint.x, 0.08, hitPoint.z), 0.36, '#FFE28A', fxScale * 0.92);

            if (clash.outcome === 'draw') {
              // 势均力敌：高速连拼节奏——弹回一点步距、返还体力、解锁双方立即取消变招并叠加连拼势能
              const nextChain = Math.min(5, Math.max(attacker.clashChainCount, target.clashChainCount) + 1);
              attacker.clashChainCount = nextChain;
              target.clashChainCount = nextChain;
              attacker.clashChainTimer = 1.9;
              target.clashChainTimer = 1.9;

              attacker.vx = -dirX * 3.1;
              attacker.vz = -dirZ * 3.1;
              target.vx = dirX * 3.1;
              target.vz = dirZ * 3.1;
              attacker.hitstopTimer = 0.105;
              target.hitstopTimer = 0.105;
              this.unlockPostClashCancel(attacker, move);
              this.unlockPostClashCancel(target, targetMove);
              if (nextChain >= 2) {
                this.triggerClashSlowMo(0.15, 0.32, hitPoint, '#FFE98A');
              }

              const drawLabel = nextChain >= 3 ? `激斗 ×${nextChain}` : nextChain === 2 ? '拼刀 ×2' : '拼刀';
              this.pushCallout(hitPoint.x, 1.76, hitPoint.z, drawLabel, '#FFF099', 1.24 + Math.min(0.24, (nextChain - 1) * 0.08));
              continue;
            }

            const winner = clash.outcome === 'attacker_wins' ? attacker : target;
            const loser = clash.outcome === 'attacker_wins' ? target : attacker;
            const winMove = clash.outcome === 'attacker_wins' ? move : targetMove;
            const winCredit = clash.outcome === 'attacker_wins' ? creditA : creditB;
            const winDirX = clash.outcome === 'attacker_wins' ? dirX : -dirX;
            const winDirZ = clash.outcome === 'attacker_wins' ? dirZ : -dirZ;

            // 拼刀吃败时的「退势预备」保命检查：有预备则借力快速闪开！
            if (this.canAutoEvade(loser)) {
              this.consumePreparation(loser, 'evade_poise');
              loser.clashChainCount = 0;
              loser.clashChainTimer = 0;
              winner.clashChainCount = 0;
              winner.clashChainTimer = 0;

              this.unlockPostClashCancel(winner, winMove);
              loser.invulnTimer = 0.24;
              loser.perfectEvadeFlash = 0.42;
              loser.vx = (winDirX * 0.65 - winDirZ * 0.76) * 7.8;
              loser.vz = (winDirZ * 0.65 + winDirX * 0.76) * 7.8;
              loser.poise = Math.max(
                loser.stats.maxPoise * 0.35,
                loser.poise - Math.round(loser.stats.maxPoise * 0.16),
              );
              loser.recoveryRemaining = 0.20;
              loser.hitstopTimer = 0.075;
              winner.hitstopTimer = 0.075;
              this.enterState(loser, 'evade');
              this.matchStats.prepSaves += 1;

              this.pushPulse('perfect_evade', new THREE.Vector3(loser.x, 0.78, loser.z), 0.36, '#7DE8FF', 1.15);
              this.pushCallout(loser.x, 1.82, loser.z, '闪避', '#7DE8FF', 1.12);
              continue;
            }

            // 破招压制胜出：胜方立即解锁取消+返还体力+获得「胜势」主动预备；败方兵器大偏并受挫
            const clashStreak = Math.max(attacker.clashChainCount, target.clashChainCount);
            winner.clashChainCount = 0;
            winner.clashChainTimer = 0;
            loser.clashChainCount = 0;
            loser.clashChainTimer = 0;

            this.unlockPostClashCancel(winner, winMove);
            this.grantPreparation(winner, {
              id: 'clash_dominance',
              label: '胜势',
              duration: 3.0,
              potency: 0.50,
              reactive: false,
              colorHex: '#FFE066',
            });

            const balDrop = clamp01(0.42 + Math.abs(clash.diff) * 0.30 + Math.min(0.16, clashStreak * 0.05));
            loser.poise = Math.max(0, loser.poise - loser.stats.maxPoise * balDrop);
            loser.poiseRegenDelay = 2.0;
            loser.weaponInPosition = 0.12;
            loser.guardIntegrity = Math.max(0.08, loser.guardIntegrity - 0.54);
            loser.forcedRetreatTimer = 1.38;
            loser.forcedRetreatDirX = winDirX;
            loser.forcedRetreatDirZ = winDirZ;
            loser.recoveryRemaining = 0.62;
            loser.vx = winDirX * 6.0;
            loser.vz = winDirZ * 6.0;
            loser.hitstopTimer = 0.115;
            winner.hitstopTimer = 0.095;

            const winHw = clash.outcome === 'attacker_wins' ? hw : targetActiveHw;
            const breach = clash.overwhelming;

            if (breach || Math.abs(clash.diff) >= 0.22) {
              this.triggerClashSlowMo(breach ? 0.18 : 0.14, 0.30, hitPoint, winner.kit.accentColorHex);
            }

            if (breach) {
              // 动量碾压、2阶余波、或高阶战技/大招拼刀取胜：震开兵器后直接顺势斩入防线！
              this.pushCallout(hitPoint.x, 1.98, hitPoint.z, '拼刀碾压', '#FFE066', 1.36);
              this.applyBreachDamage({
                attacker: winner,
                target: loser,
                move: winMove,
                hitWindow: winHw,
                credit: winCredit,
                hitPoint,
                dirX: winDirX,
                dirZ: winDirZ,
                efficiency: 1.0,
                isSweetSpot: true,
              });
            } else {
              loser.hitstunDuration = 0.46;
              this.enterState(loser, loser.poise <= 0 ? 'stagger' : 'hitstun');
              this.pushCallout(
                loser.x,
                1.84,
                loser.z,
                loser.poise <= 0 ? '拼刀破防' : '拼刀压制',
                loser.poise <= 0 ? '#FFE066' : '#FFD166',
                loser.poise <= 0 ? 1.34 : 1.26,
              );
            }
            continue;
          }

          // ===== 四通道因果归因评估（Credit Assignment）=====
          const credit = this.contactContext(attacker, target, move, source);

          // 3. 对抗闪避：区分「从容闪开（零贡献）」与「重招迫退（未命中肉身但失稳进意图池）」
          if (targetIsEvading) {
            if (inPickupDash(target)) hitSet.add(target.config.id);
            this.resolveTargetEvade({
              attacker,
              target,
              move,
              hitWindow: hw,
              credit,
              dirX,
              dirZ,
              evadeKey: `${attacker.config.id}:${move.id}:${hw.id}:${attacker.startFrame}`,
            });
            continue;
          }

          hitSet.add(target.config.id);

          if (inPickupDash(target)) {
            this.applyBreachDamage({ attacker, target, move, hitWindow: hw, credit, hitPoint, dirX, dirZ,
              efficiency: res.efficiency, isSweetSpot: res.isSweetSpot, pushAngleRad: hw.math.shaping.pushAngleRad });
            continue;
          }

          // 4. 主动按格挡键起手瞬间的精准弹反（战技可被完整弹反打断；大招仅触发招架卸力减伤，不打断施法）
          const isFacingFront = targetFacingDiff <= 1.18;
          if (target.state === 'guard' && isFacingFront && target.parryWindowTimer > 0) {
            if (target.manualGuard) this.energyEvent(target, 'manualGuard');
            if (move.slot === 'ultimate') {

              if (target.config.controllerKind === 'player') {
                this.matchStats.perfectParries += 1;
              }
              this.addCameraShake(0.18);
              this.pushPulse('parry_spark', hitPoint, 0.36, '#FFE88A', 1.28);
              this.pushCallout(hitPoint.x, 1.92, hitPoint.z, '招架减伤', '#FFE875', 1.16);
              this.applyBreachDamage({
                attacker,
                target,
                move,
                hitWindow: hw,
                credit,
                hitPoint,
                dirX,
                dirZ,
                efficiency: res.efficiency * damageMultiplier(0.58),
                isSweetSpot: res.isSweetSpot,
                pushAngleRad: hw.math.shaping.pushAngleRad,
              });
              continue;
            }
            attacker.poise = Math.max(0, attacker.poise - Math.round(attacker.stats.maxPoise * 0.52));
            attacker.poiseRegenDelay = 2.0;
            attacker.weaponInPosition = 0.20;
            attacker.guardIntegrity = Math.max(0, attacker.guardIntegrity - 0.45);
            attacker.forcedRetreatTimer = 0.95;
            attacker.forcedRetreatDirX = -dirX;
            attacker.forcedRetreatDirZ = -dirZ;
            attacker.vx = -dirX * 6.0;
            attacker.vz = -dirZ * 6.0;
            attacker.hitstopTimer = 0.10;
            target.hitstopTimer = 0.08;

            this.grantPreparation(target, {
              id: 'counter_tempo',
              label: '预备',
              duration: 3.5,
              potency: 0.65,
              reactive: false,
              colorHex: '#FFE875',
            });
            if (attacker.poise <= 0) {
              this.enterState(attacker, 'stagger');
              this.matchStats.guardBreaks += 1;
            } else {
              attacker.hitstunDuration = 0.42;
              this.enterState(attacker, 'hitstun');
            }
            if (target.config.controllerKind === 'player') {
              this.matchStats.perfectParries += 1;
            }
            this.addCameraShake(0.26);
            this.pushPulse('parry_spark', hitPoint, 0.42, '#FFE88A', 1.48);
            this.pushPulse('shock_ring', new THREE.Vector3(hitPoint.x, 0.06, hitPoint.z), 0.38, '#FFD466', 1.45);
            this.pushCallout(hitPoint.x, 1.85, hitPoint.z, '弹反', '#FFE875', 1.25);
            continue;
          }

          // 5. 第 1 层默认正面兵器防线三档结算（从容架开 / 受迫硬架 / 撕开防线）
          const guardRes = evaluateFrontalGuardExchange({
            move,
            hitWindow: hw,
            credit,
            target: this.buildFiveDimView(target),
            offenseImpulseMult: attacker.stats.clashImpulseMult * attacker.stats.weaponHandlingRatio,
            offensePenetrationMult: attacker.stats.penetrationMult,
          });

          if (target.manualGuard && isFacingFront && guardRes.outcome !== 'breaks_through') this.energyEvent(target, 'manualGuard');
          if (guardRes.outcome === 'clean_guarded') {
            // 裸放轻招打在稳固正面防线上：金属护刃溅起清晰火花，稳守零伤并震微退
            target.vx = dirX * 2.1;
            target.vz = dirZ * 2.1;
            this.grantPreparation(target, {
              id: 'counter_tempo',
              label: '预备',
              duration: 3.0,
              potency: 0.48,
              reactive: false,
              colorHex: '#A5F3FC',
            });
            this.contactFeedback(attacker, target, hw, 'guard_spark', hitPoint, '#A5F3FC', 1.08, .30, .052, .044, .08);
            this.pushCallout(hitPoint.x, 1.62, hitPoint.z, '格挡', '#A5F3FC', 0.92);
            continue;
          }

          if (guardRes.outcome === 'forced_guard') {
            // 受迫硬架：护刃震开、稳态与防线受损、记录有效意图供关键一击爆发；自身不点亮残影与慢动作
            if (credit.consumedPrepIds.length > 0) {
              for (const id of credit.consumedPrepIds) this.consumePreparation(attacker, id);
            }
            const guardLoss =
              hwMath.guardDamage *
              (hwMath.guardBreakBias > 0.1 || move.heavyBreak ? 1.22 : 1.0) *
              Math.min(1.4, credit.preparationMult);
            const poiseLoss =
              hwMath.poiseDamage *
              contactHandling(attacker) *
              0.78 *
              Math.min(1.4, credit.preparationMult);

            target.poise = Math.max(0, target.poise - poiseLoss);
            target.poiseRegenDelay = 1.75;
            target.weaponInPosition = Math.max(0.20, target.weaponInPosition - 0.30);
            target.guardIntegrity = Math.max(0.18, target.guardIntegrity - clamp01(guardLoss / 105));
            target.forcedRetreatTimer = Math.max(target.forcedRetreatTimer, 0.95);
            target.forcedRetreatDirX = dirX;
            target.forcedRetreatDirZ = dirZ;
            target.recoveryRemaining = Math.max(target.recoveryRemaining, 0.38);
            target.vx = dirX * hwMath.knockback * 0.96;
            target.vz = dirZ * hwMath.knockback * 0.96;
            this.contactFeedback(attacker, target, hw, 'guard_spark', hitPoint, '#8CE8FF', 1.22, .34,
              move.hitstop * .90, move.hitstop * .90, .15);

            if (move.grantsPrep && !move.grantsPrep.onComplete) {
              this.grantPreparation(attacker, {
                id: move.grantsPrep.id,
                label: move.grantsPrep.label,
                duration: move.grantsPrep.duration,
                potency: move.grantsPrep.potency,
                reactive: false,
                colorHex: move.grantsPrep.colorHex,
              });
            }

            if (target.poise <= 0) {
              target.poise = 0;
              target.guardIntegrity = 0;
              target.weaponInPosition = 0.15;
              this.enterState(target, 'stagger');
              this.matchStats.guardBreaks += 1;
              this.pushPulse('shock_ring', new THREE.Vector3(target.x, 0.08, target.z), 0.42, '#FF6B4A', 1.45);
              this.pushCallout(target.x, 1.82, target.z, '破防', '#FF7B54', 1.22);
            } else {
              this.pushCallout(hitPoint.x, 1.66, hitPoint.z, '格挡', '#7DE8FF', 0.96);
            }
            continue;
          }

          // 6. 防线已撕开（breaks_through）：先检查目标非谷底收束时的「退势预备」保命急闪
          const canReactiveSave =
            target.state !== 'stagger' &&
            this.freedom(target) > 0.45 &&
            this.canAutoEvade(target);
          if (canReactiveSave) {
            this.consumePreparation(target, 'evade_poise');
            target.invulnTimer = 0.24;
            target.perfectEvadeFlash = 0.42;
            const sideX = -dirZ;
            const sideZ = dirX;
            target.vx = (dirX * 0.55 + sideX * 0.85) * 8.2;
            target.vz = (dirZ * 0.55 + sideZ * 0.85) * 8.2;
            target.hitstopTimer = 0.05;
            this.enterState(target, 'evade');
            this.matchStats.prepSaves += 1;

            this.pushPulse('perfect_evade', new THREE.Vector3(target.x, 0.78, target.z), 0.38, '#7DE8FF', 1.2);
            this.pushCallout(target.x, 1.84, target.z, '闪避', '#7DE8FF', 1.12);
            continue;
          }

          // 真正穿透第 1 层防线 → 进入第 2/3/4 层（偏转护盾 → 物理护甲 → 血肉创伤）
          if (blade && hw.id === 'vd_ultimate_crescent_L') {
            this.pushPulse('vector_cleave', blade.point, .45, '#9cffe0', 1, blade.tangentYaw);
          }
          this.applyBreachDamage({
            attacker,
            target,
            move,
            hitWindow: hw,
            credit,
            hitPoint,
            dirX,
            dirZ,
            efficiency: res.efficiency,
            isSweetSpot: res.isSweetSpot,
            pushAngleRad: hw.math.shaping.pushAngleRad,
          });
        }
      }
    }
  }

  private evaluateFighterVisualPose(f: FighterRuntime): void {
    // On a loss the clash has already imposed hitstun. Show its contact pose during hitstop before the recoil.
    if (f.defenseAction === 'loss' && f.hitstopTimer > 0 && f.state !== 'dead') {
      f.kinematicFrame = GLOBAL_COUNTER_CLASH.kinematic.evalFrame(GLOBAL_COUNTER_CLASH.startupSec);
      return;
    }
    if (f.state === 'attack' && f.activeMove) {
      f.kinematicFrame = attackPose(f.activeMove, f.weaponState, f.moveTime, f);
      f.y = f.kinematicFrame.rootPos.y;
      return;
    }

    const sinY = Math.sin(f.yaw);
    const cosY = Math.cos(f.yaw);
    const evadeLocalZ = f.evadeDirX * sinY + f.evadeDirZ * cosY;
    const evadeLocalX = f.evadeDirX * cosY - f.evadeDirZ * sinY;

    const frame = f.kit.evalLocomotionFrame({
      weaponDefense: f.defenseAction === 'evade',
      state: f.state === 'attack' ? 'idle' : f.state,
      weaponState: f.weaponState,
      time: this.worldTime,
      stateTime: f.stateTime,
      moveSpeedNorm: f.moveSpeedNorm,
      moveLocalX: f.moveLocalX,
      moveLocalZ: f.moveLocalZ,
      evadeDirLocalX: evadeLocalX,
      evadeDirLocalZ: evadeLocalZ,
    });
    f.y = frame.rootPos.y;
    if (f.kit.weaponId === 'vector_duals' && f.weaponState.offhandDeployed) {
      const inverse = new THREE.Matrix4().makeRotationY(f.yaw).setPosition(f.x, 0, f.z).invert();
      f.kinematicFrame = { ...frame, sheathMatrix: inverse.multiply(vectorPinnedMatrix(
        Number(f.weaponState.offhandX), Number(f.weaponState.offhandZ), Number(f.weaponState.offhandYaw ?? f.yaw))) };
      return;
    }
    f.kinematicFrame = frame;
  }
}
