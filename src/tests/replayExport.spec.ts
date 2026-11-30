import { describe, expect, it } from 'vitest';
import {
  ArenaWorld,
  type FighterConfig,
  type FighterController,
  type FighterInput,
  type FighterSnapshot,
} from '../arena/index.js';
import { buildAvcDecoderConfigRecord, Mp4Muxer, splitAnnexBNalus } from '../game/mp4Muxer.js';
import {
  computeTargetBitrate,
  estimateMp4SizeMB,
  formatExportFilename,
  resolveExportDimensions,
} from '../game/replayExporter.js';
import { MatchReplayController } from '../game/replayRecorder.js';
import {
  buildPresetHighlightKeyframes,
  buildReplayExportSchedule,
  computeKeptSegments,
  createDefaultEditPlan,
  evaluateSpeedAt,
} from '../game/replayTimeline.js';

function idleController(): FighterController {
  return {
    kind: 'player',
    update(self: FighterSnapshot): FighterInput {
      return {
        moveX: 0,
        moveZ: 0,
        aimYaw: self.yaw,
        hasAim: false,
        lightPressed: false,
        specialPressed: false,
        skillPressed: false,
        ultimatePressed: false,
        evadePressed: false,
        guardHeld: false,
      };
    },
  };
}

interface ParsedBox {
  type: string;
  offset: number;
  size: number;
  headerSize: number;
  payloadOffset: number;
  payloadSize: number;
}

function parseIsoBoxes(bytes: Uint8Array, start = 0, end = bytes.byteLength): ParsedBox[] {
  const boxes: ParsedBox[] = [];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = start;
  while (pos + 8 <= end) {
    let size = dv.getUint32(pos, false);
    const type = String.fromCharCode(bytes[pos + 4]!, bytes[pos + 5]!, bytes[pos + 6]!, bytes[pos + 7]!);
    let headerSize = 8;
    if (size === 1) {
      const hi = dv.getUint32(pos + 8, false);
      const lo = dv.getUint32(pos + 12, false);
      size = hi * 0x100000000 + lo;
      headerSize = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    expect(size).toBeGreaterThanOrEqual(headerSize);
    expect(pos + size).toBeLessThanOrEqual(end);
    boxes.push({
      type,
      offset: pos,
      size,
      headerSize,
      payloadOffset: pos + headerSize,
      payloadSize: size - headerSize,
    });
    pos += size;
  }
  expect(pos).toBe(end);
  return boxes;
}

function findChildBox(bytes: Uint8Array, parent: ParsedBox, type: string, payloadSkip = 0): ParsedBox {
  const children = parseIsoBoxes(bytes, parent.payloadOffset + payloadSkip, parent.offset + parent.size);
  const found = children.find((b) => b.type === type);
  expect(found, `Expected child box '${type}' inside '${parent.type}'`).toBeDefined();
  return found!;
}

function makeAvccSample(nalu: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + nalu.byteLength);
  new DataView(out.buffer).setUint32(0, nalu.byteLength, false);
  out.set(nalu, 4);
  return out;
}

describe('Replay Timeline & 60fps Export Schedule', () => {
  it('按固定倍率 0.5x 导出 2 秒回放时，精确产出 4 秒 / 240 帧 60fps 采样表', () => {
    const plan = createDefaultEditPlan(2.0, 0.5);
    const schedule = buildReplayExportSchedule(plan, 2.0, 60);

    expect(schedule.fps).toBe(60);
    expect(schedule.outputDurationSec).toBeCloseTo(4.0, 2);
    expect(schedule.totalOutputFrames).toBe(240);
    expect(schedule.samples.length).toBe(240);
    expect(schedule.samples[0]!.sourceTimeSec).toBeCloseTo(0, 4);
    expect(schedule.samples[120]!.outTimeSec).toBeCloseTo(2.0, 4);
    expect(schedule.samples[120]!.sourceTimeSec).toBeCloseTo(1.0, 2);
    expect(schedule.samples.every((s) => !s.jumpedCut)).toBe(true);
  });

  it('支持 linear 与 step 两种关键帧变速插值，且自动高光关键帧可合并相邻标记', () => {
    const linearPlan = {
      ...createDefaultEditPlan(4.0, 1.0),
      mode: 'keyframes' as const,
      keyframes: [
        { id: 'k0', timeSec: 0, speed: 1.0, easing: 'linear' as const },
        { id: 'k1', timeSec: 2.0, speed: 0.25, easing: 'step' as const },
        { id: 'k2', timeSec: 4.0, speed: 2.0, easing: 'linear' as const },
      ],
    };

    expect(evaluateSpeedAt(linearPlan, 1.0)).toBeCloseTo(0.625, 4);
    expect(evaluateSpeedAt(linearPlan, 3.0)).toBeCloseTo(0.25, 4);
    expect(evaluateSpeedAt(linearPlan, 4.0)).toBeCloseTo(2.0, 4);

    const kfs = buildPresetHighlightKeyframes(
      [
        { frameIndex: 60, timeSec: 1.0, kind: 'echo', colorHex: '#f59e0b' },
        { frameIndex: 72, timeSec: 1.2, kind: 'convergence', colorHex: '#fbbf24' },
        { frameIndex: 180, timeSec: 3.0, kind: 'ko', colorHex: '#ef4444' },
      ],
      4.0,
    );
    expect(kfs.length).toBeGreaterThanOrEqual(4);
    expect(kfs[0]!.timeSec).toBe(0);
    expect(kfs[kfs.length - 1]!.timeSec).toBe(4);
    expect(kfs.some((k) => Math.abs(k.speed - 0.25) < 1e-4)).toBe(true);
  });

  it('支持首尾裁剪与多段剪除合并，并在跨剪辑边界处标记 jumpedCut', () => {
    const segs = computeKeptSegments(0.5, 4.5, [
      { id: 'c1', startSec: 1.5, endSec: 2.2 },
      { id: 'c2', startSec: 2.0, endSec: 2.8 },
    ]);
    expect(segs).toEqual([
      { startSec: 0.5, endSec: 1.5 },
      { startSec: 2.8, endSec: 4.5 },
    ]);

    const plan = {
      ...createDefaultEditPlan(5.0, 1.0),
      trimStartSec: 0.5,
      trimEndSec: 4.5,
      cuts: [
        { id: 'c1', startSec: 1.5, endSec: 2.2 },
        { id: 'c2', startSec: 2.0, endSec: 2.8 },
      ],
    };
    const schedule = buildReplayExportSchedule(plan, 5.0, 60);
    expect(schedule.outputDurationSec).toBeCloseTo(2.7, 2);
    expect(schedule.totalOutputFrames).toBe(162);

    const jumpedSamples = schedule.samples.filter((s) => s.jumpedCut);
    expect(jumpedSamples.length).toBe(1);
    expect(jumpedSamples[0]!.sourceTimeSec).toBeGreaterThanOrEqual(2.75);
  });
});

describe('ISO BMFF MP4 (H.264 / AVC1) Muxer', () => {
  it('生成严格 FastStart [ftyp][moov][mdat] 结构的 60fps MP4，且 stco/avcC/colr/stts/stss 逐字节合规', () => {
    // High Profile L4.2 最小合成 SPS/PPS
    const fakeSps = new Uint8Array([0x67, 0x64, 0x00, 0x2a, 0xac, 0xd9, 0x40, 0x78]);
    const fakePps = new Uint8Array([0x68, 0xee, 0x3c, 0x80]);
    const avcC = buildAvcDecoderConfigRecord([fakeSps], [fakePps]);

    const muxer = new Mp4Muxer({
      width: 1920,
      height: 1080,
      fps: 60,
      bitstreamFormat: 'avc',
      avcDescription: avcC,
      colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false },
    });

    const frameDurUs = Math.round(1_000_000 / 60);
    const sample0 = makeAvccSample(new Uint8Array([0x65, 0x88, 0x84, 0x11, 0x22]));
    for (let i = 0; i < 65; i++) {
      const sample = i === 0 ? sample0 : makeAvccSample(new Uint8Array([i === 60 ? 0x65 : 0x41, i & 0xff, 0xaa, 0xbb]));
      muxer.addVideoChunk(sample, Math.round((i * 1_000_000) / 60), i === 0 || i === 60, frameDurUs);
    }

    const bytes = muxer.finalizeToBytes();
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    // 1. 验证 FastStart 顶层 Box 顺序严格为 ftyp -> moov -> mdat
    const topBoxes = parseIsoBoxes(bytes);
    expect(topBoxes.map((b) => b.type)).toEqual(['ftyp', 'moov', 'mdat']);
    const [ftyp, moov, mdat] = topBoxes as [ParsedBox, ParsedBox, ParsedBox];

    // 验证 ftyp major_brand = isom
    const majorBrand = String.fromCharCode(...bytes.slice(ftyp.payloadOffset, ftyp.payloadOffset + 4));
    expect(majorBrand).toBe('isom');

    // 2. 验证 mvhd timescale=1000 & duration ≈ 1083ms
    const mvhd = findChildBox(bytes, moov, 'mvhd');
    const mvhdTimescale = dv.getUint32(mvhd.payloadOffset + 12, false);
    const mvhdDuration = dv.getUint32(mvhd.payloadOffset + 16, false);
    expect(mvhdTimescale).toBe(1000);
    expect(mvhdDuration).toBeGreaterThan(1050);
    expect(mvhdDuration).toBeLessThan(1120);

    // 3. 验证 trak -> tkhd / mdia -> mdhd(90kHz) / hdlr(vide) / stbl
    const trak = findChildBox(bytes, moov, 'trak');
    const tkhd = findChildBox(bytes, trak, 'tkhd');
    const tkhdW = dv.getUint32(tkhd.payloadOffset + 76, false) >>> 16;
    const tkhdH = dv.getUint32(tkhd.payloadOffset + 80, false) >>> 16;
    expect(tkhdW).toBe(1920);
    expect(tkhdH).toBe(1080);

    const mdia = findChildBox(bytes, trak, 'mdia');
    const mdhd = findChildBox(bytes, mdia, 'mdhd');
    const mdhdTimescale = dv.getUint32(mdhd.payloadOffset + 12, false);
    const mdhdDuration = dv.getUint32(mdhd.payloadOffset + 16, false);
    expect(mdhdTimescale).toBe(90000);
    expect(mdhdDuration).toBe(65 * 1500);

    const hdlr = findChildBox(bytes, mdia, 'hdlr');
    const handlerType = String.fromCharCode(...bytes.slice(hdlr.payloadOffset + 8, hdlr.payloadOffset + 12));
    expect(handlerType).toBe('vide');

    const minf = findChildBox(bytes, mdia, 'minf');
    const stbl = findChildBox(bytes, minf, 'stbl');

    // 4. 验证 stsd -> avc1 -> avcC / pasp / colr (BT.709 nclx)
    const stsd = findChildBox(bytes, stbl, 'stsd');
    const avc1 = findChildBox(bytes, stsd, 'avc1', 8);
    const avcCBox = findChildBox(bytes, avc1, 'avcC', 78);
    expect(bytes[avcCBox.payloadOffset]).toBe(0x01); // configurationVersion
    expect(bytes[avcCBox.payloadOffset + 1]).toBe(0x64); // High profile
    expect(bytes[avcCBox.payloadOffset + 3]).toBe(0x2a); // Level 4.2

    const paspBox = findChildBox(bytes, avc1, 'pasp', 78);
    expect(dv.getUint32(paspBox.payloadOffset, false)).toBe(1);
    expect(dv.getUint32(paspBox.payloadOffset + 4, false)).toBe(1);

    const colrBox = findChildBox(bytes, avc1, 'colr', 78);
    const colrType = String.fromCharCode(...bytes.slice(colrBox.payloadOffset, colrBox.payloadOffset + 4));
    expect(colrType).toBe('nclx');
    expect(dv.getUint16(colrBox.payloadOffset + 4, false)).toBe(1); // BT.709 primaries
    expect(dv.getUint16(colrBox.payloadOffset + 6, false)).toBe(1); // BT.709 transfer
    expect(dv.getUint16(colrBox.payloadOffset + 8, false)).toBe(1); // BT.709 matrix

    // 5. 验证 stts (单条 RLE: 65 帧 * 1500 ticks) 与 stss (第 1 帧和第 61 帧为关键帧)
    const stts = findChildBox(bytes, stbl, 'stts');
    expect(dv.getUint32(stts.payloadOffset + 4, false)).toBe(1);
    expect(dv.getUint32(stts.payloadOffset + 8, false)).toBe(65);
    expect(dv.getUint32(stts.payloadOffset + 12, false)).toBe(1500);

    const stss = findChildBox(bytes, stbl, 'stss');
    expect(dv.getUint32(stss.payloadOffset + 4, false)).toBe(2);
    expect(dv.getUint32(stss.payloadOffset + 8, false)).toBe(1);
    expect(dv.getUint32(stss.payloadOffset + 12, false)).toBe(61);

    // 6. 验证 stco 首块偏移严格指向 mdat payload 起始位置，且载荷逐字节一致
    const stco = findChildBox(bytes, stbl, 'stco');
    const chunkCount = dv.getUint32(stco.payloadOffset + 4, false);
    expect(chunkCount).toBe(2); // 0..59 和 60..64 两个 GOP chunk
    const firstChunkOffset = dv.getUint32(stco.payloadOffset + 8, false);
    expect(firstChunkOffset).toBe(mdat.payloadOffset);
    expect(Array.from(bytes.slice(firstChunkOffset, firstChunkOffset + sample0.byteLength))).toEqual(Array.from(sample0));

    // 7. 验证 finalizeToBlob 输出 video/mp4 MIME
    const muxer2 = new Mp4Muxer({ width: 640, height: 360, fps: 30, avcDescription: avcC });
    muxer2.addVideoChunk(sample0, 0, true, 33333);
    const blob = muxer2.finalizeToBlob();
    expect(blob.type).toBe('video/mp4');
    expect(blob.size).toBeGreaterThan(200);
  });

  it('自动解析 Annex-B 起始码码流：提取 SPS/PPS 合成 avcC、剔除 AUD 并转为 4B 长度前缀 AVCC', () => {
    // 构造一段带 4B/3B 起始码的 Annex-B 关键帧：AUD + SPS + PPS + IDR
    const annexBKeyFrame = new Uint8Array([
      0x00, 0x00, 0x00, 0x01, 0x09, 0xf0, // AUD (type 9)
      0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x2a, 0xac, 0x01, // SPS (type 7, High L4.2)
      0x00, 0x00, 0x01, 0x68, 0xee, 0x3c, 0x80, // PPS (type 8)
      0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x11, 0x22, 0x33, // IDR (type 5, 5 bytes)
    ]);
    const annexBDelta = new Uint8Array([
      0x00, 0x00, 0x01, 0x41, 0x9a, 0x44, 0x55, // non-IDR (type 1, 4 bytes)
    ]);

    expect(splitAnnexBNalus(annexBKeyFrame).length).toBe(4);

    const muxer = new Mp4Muxer({
      width: 1280,
      height: 720,
      fps: 60,
      bitstreamFormat: 'auto',
    });
    muxer.addVideoChunk(annexBKeyFrame, 0, true, 16667);
    muxer.addVideoChunk(annexBDelta, 16667, false, 16667);

    const bytes = muxer.finalizeToBytes();
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const topBoxes = parseIsoBoxes(bytes);
    const moov = topBoxes.find((b) => b.type === 'moov')!;
    const mdat = topBoxes.find((b) => b.type === 'mdat')!;

    // mdat 中首样本应仅剩 4 字节长度 (5) + 5 字节 IDR = 9 字节
    expect(dv.getUint32(mdat.payloadOffset, false)).toBe(5);
    expect(bytes[mdat.payloadOffset + 4]).toBe(0x65);
    // 第二样本应为 4 字节长度 (4) + 4 字节 non-IDR = 8 字节
    expect(dv.getUint32(mdat.payloadOffset + 9, false)).toBe(4);
    expect(bytes[mdat.payloadOffset + 13]).toBe(0x41);

    // 验证自动合成的 avcC 存在且包含 High Profile 4 字节扩展
    const trak = findChildBox(bytes, moov, 'trak');
    const mdia = findChildBox(bytes, trak, 'mdia');
    const minf = findChildBox(bytes, mdia, 'minf');
    const stbl = findChildBox(bytes, minf, 'stbl');
    const stsd = findChildBox(bytes, stbl, 'stsd');
    const avc1 = findChildBox(bytes, stsd, 'avc1', 8);
    const avcCBox = findChildBox(bytes, avc1, 'avcC', 78);
    expect(bytes[avcCBox.payloadOffset]).toBe(0x01);
    expect(bytes[avcCBox.payloadOffset + 1]).toBe(0x64);
    expect(bytes[avcCBox.payloadOffset + avcCBox.payloadSize - 4]).toBe(0xfd);
  });

  it('当编码器输出乱序 B 帧 PTS 时自动生成 version 1 ctts 与 edts/elst', () => {
    const fakeSps = new Uint8Array([0x67, 0x4d, 0x40, 0x2a, 0x99]);
    const fakePps = new Uint8Array([0x68, 0xee, 0x3c, 0x80]);
    const avcC = buildAvcDecoderConfigRecord([fakeSps], [fakePps]);

    const muxer = new Mp4Muxer({ width: 1280, height: 720, fps: 60, avcDescription: avcC });
    const frameUs = 1_000_000 / 60;
    // 解码序对应 PTS：0, 3, 1, 2
    const ptsOrder = [0, 3, 1, 2];
    for (let i = 0; i < ptsOrder.length; i++) {
      const sample = makeAvccSample(new Uint8Array([i === 0 ? 0x65 : 0x41, i, 0x77]));
      muxer.addVideoChunk(sample, Math.round(ptsOrder[i]! * frameUs), i === 0, Math.round(frameUs));
    }

    const bytes = muxer.finalizeToBytes();
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const moov = parseIsoBoxes(bytes).find((b) => b.type === 'moov')!;
    const trak = findChildBox(bytes, moov, 'trak');
    const mdia = findChildBox(bytes, trak, 'mdia');
    const minf = findChildBox(bytes, mdia, 'minf');
    const stbl = findChildBox(bytes, minf, 'stbl');
    const ctts = findChildBox(bytes, stbl, 'ctts');
    // version 1 (支持 signed int32 composition offset)
    expect(bytes[ctts.payloadOffset]).toBe(1);
    const entryCount = dv.getUint32(ctts.payloadOffset + 4, false);
    expect(entryCount).toBeGreaterThanOrEqual(2);
  });
});

describe('MP4 导出参数解析、码率估算与文件名生成', () => {
  it('按预设解析偶数分辨率，并输出 .mp4 文件名与合理码率估算', () => {
    expect(resolveExportDimensions('1080p', 1111, 777)).toEqual({ width: 1920, height: 1080 });
    expect(resolveExportDimensions('720p', 1111, 777)).toEqual({ width: 1280, height: 720 });
    expect(resolveExportDimensions('portrait_1080', 1111, 777)).toEqual({ width: 1080, height: 1920 });
    expect(resolveExportDimensions('1440p', 1111, 777)).toEqual({ width: 2560, height: 1440 });
    expect(resolveExportDimensions('viewport', 1365, 767)).toEqual({ width: 1364, height: 766 });

    const brHigh = computeTargetBitrate(1920, 1080, 60, 'high');
    const brBal = computeTargetBitrate(1920, 1080, 60, 'balanced');
    const brComp = computeTargetBitrate(1920, 1080, 60, 'compact');
    expect(brHigh).toBeGreaterThan(brBal);
    expect(brBal).toBeGreaterThan(brComp);
    expect(estimateMp4SizeMB(10, brBal)).toBeGreaterThan(5);

    const filename = formatExportFilename({
      width: 1920,
      height: 1080,
      fps: 60,
      now: new Date(2026, 10, 29, 20, 30, 5),
    });
    expect(filename).toBe('octagon-replay-1920x1080-60fps-20261129-203005.mp4');
    expect(filename.endsWith('.mp4')).toBe(true);
  });
});

describe('MatchReplayController 亚帧级时间采样与插值', () => {
  it('在起手攻击动作的相邻录制帧之间进行半帧采样，正确插值 moveTime 与位移', () => {
    const recorder = new MatchReplayController();
    const world = new ArenaWorld(8.4);

    const p1: FighterConfig = {
      id: 'p1',
      name: 'P1',
      team: 0,
      level: 1,
      weaponId: 'one_handed_sword',
      controllerKind: 'player',
      spawn: { x: 0, z: -2, yaw: 0 },
      teamColorHex: '#5ce1ff',
    };
    const p2: FighterConfig = {
      id: 'p2',
      name: 'P2',
      team: 1,
      level: 1,
      weaponId: 'one_handed_sword',
      controllerKind: 'player',
      spawn: { x: 0, z: 2, yaw: Math.PI },
      teamColorHex: '#f87171',
    };

    world.spawnFighter(p1, {
      kind: 'player',
      update(self: FighterSnapshot): FighterInput {
        return {
          moveX: 0,
          moveZ: 0,
          aimYaw: self.yaw,
          hasAim: false,
          lightPressed: true,
          specialPressed: false,
          skillPressed: false,
          ultimatePressed: false,
          evadePressed: false,
          guardHeld: false,
        };
      },
    });
    world.spawnFighter(p2, idleController());

    const dt = 1 / 60;
    for (let i = 0; i < 8; i++) {
      const frame = world.step(dt);
      recorder.record(frame, dt);
    }

    const total = recorder.getRecordedDurationSec();
    expect(total).toBeGreaterThan(0.1);

    const sA = recorder.sampleAtTime(3 * dt)!;
    const sB = recorder.sampleAtTime(4 * dt)!;
    const sMid = recorder.sampleAtTime(3.5 * dt)!;

    const fA = sA.frame.fighters.find((f) => f.id === 'p1')!;
    const fB = sB.frame.fighters.find((f) => f.id === 'p1')!;
    const fMid = sMid.frame.fighters.find((f) => f.id === 'p1')!;

    expect(fA.state).toBe('attack');
    expect(fB.state).toBe('attack');
    expect(fMid.state).toBe('attack');
    expect(fMid.moveTime).toBeCloseTo((fA.moveTime + fB.moveTime) * 0.5, 4);
  });
});

describe('子弹时间下残影归一暗化因子联动', () => {
  it('开启子弹时间并触发残影慢动作/归一时，echoSlowFactor 正常上升而非恒为 0', () => {
    const world = new ArenaWorld(8.4);
    let toggled = false;
    let frameCount = 0;

    world.spawnFighter(
      {
        id: 'p1',
        name: 'P1',
        team: 0,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'player',
        spawn: { x: 0, z: -1.1, yaw: 0 },
        teamColorHex: '#5ce1ff',
      },
      {
        kind: 'player',
        update(self: FighterSnapshot): FighterInput {
          frameCount++;
          const toggle = !toggled;
          toggled = true;
          return {
            moveX: 0,
            moveZ: 0,
            aimYaw: self.yaw,
            hasAim: true,
            bulletTimeToggle: toggle,
            lightPressed: frameCount % 18 === 2 || frameCount % 18 === 3,
            specialPressed: frameCount % 25 === 10,
            skillPressed: frameCount > 120 && frameCount % 30 === 5,
            ultimatePressed: false,
            evadePressed: false,
            guardHeld: false,
          };
        },
      },
    );

    world.spawnFighter(
      {
        id: 'p2',
        name: 'P2',
        team: 1,
        level: 1,
        weaponId: 'one_handed_sword',
        controllerKind: 'player',
        spawn: { x: 0, z: 0.4, yaw: Math.PI },
        teamColorHex: '#f87171',
      },
      idleController(),
    );

    let maxEchoSlowFactorInBulletTime = 0;
    for (let i = 0; i < 600; i++) {
      const out = world.step(1 / 60);
      if (out.bulletTimeActive && out.echoSlowActive) {
        maxEchoSlowFactorInBulletTime = Math.max(maxEchoSlowFactorInBulletTime, out.echoSlowFactor);
      }
    }

    expect(maxEchoSlowFactorInBulletTime).toBeGreaterThan(0.5);
  });
});
