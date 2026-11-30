/**
 * 零依赖纯 TypeScript 标准 ISO BMFF MP4 (H.264 / AVC1) 封装器
 *
 * 严格遵循 ISO/IEC 14496-12 与 ISO/IEC 14496-15：
 * - FastStart 布局：[ftyp][moov][mdat]，所有播放器与社媒/网页 <video> 秒开可拖动；
 * - 同时兼容 WebCodecs `avc: { format: 'avc' }` 与 Annex-B 起始码码流（自动提取 SPS/PPS 合成 avcC 并转 4B 长度前缀）；
 * - 90kHz 黄金视频时基，60fps / 30fps / 24fps 帧间隔零舍入漂移；
 * - 若编码器产生乱序 B 帧自动计算单调 DTS 并生成 version 1 `ctts` 与 `edts`/`elst`；
 * - 写入 `pasp` (1:1 像素比) 与 `colr` (nclx BT.709/sRGB 色彩信息) 杜绝播放器发灰偏色；
 * - 大文件超过 4GB 自动升级 `co64` 64 位偏移与 64 位 `mdat`。
 */

export type H264BitstreamFormat = 'avc' | 'annexb' | 'auto';

export interface Mp4ColorSpaceConfig {
  primaries?: string | null;
  transfer?: string | null;
  matrix?: string | null;
  fullRange?: boolean | null;
}

export interface Mp4MuxerOptions {
  width: number;
  height: number;
  fps: number;
  bitstreamFormat?: H264BitstreamFormat;
  avcDescription?: Uint8Array | ArrayBufferLike | ArrayBufferView | null;
  colorSpace?: Mp4ColorSpaceConfig | null;
}

interface MuxedSample {
  data: Uint8Array;
  ptsTicks: number;
  dtsTicks: number;
  durationTicks: number;
  isKeyFrame: boolean;
}

interface ChunkGroup {
  firstSampleIndex: number;
  sampleCount: number;
  byteOffsetInMdat: number;
}

const MOVIE_TIMESCALE = 1000;
const TRACK_TIMESCALE = 90000;
const MAX_UINT32 = 0xffffffff;

function asciiBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    out[i] = str.charCodeAt(i) & 0x7f;
  }
  return out;
}

function toUint8Array(input: Uint8Array | ArrayBufferLike | ArrayBufferView): Uint8Array {
  if (input instanceof Uint8Array) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength).slice();
  }
  return new Uint8Array(input).slice();
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

function u16(val: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, val & 0xffff, false);
  return b;
}

function u32(val: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, val >>> 0, false);
  return b;
}

function i32(val: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setInt32(0, val | 0, false);
  return b;
}

function u64(val: number): Uint8Array {
  const b = new Uint8Array(8);
  const dv = new DataView(b.buffer);
  const hi = Math.floor(val / 0x100000000);
  const lo = val >>> 0;
  dv.setUint32(0, hi >>> 0, false);
  dv.setUint32(4, lo, false);
  return b;
}

function makeBox(type: string, payload: Uint8Array | readonly Uint8Array[]): Uint8Array {
  const body = payload instanceof Uint8Array ? payload : concatBytes(payload);
  const totalSize = 8 + body.byteLength;
  const out = new Uint8Array(totalSize);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, totalSize >>> 0, false);
  out.set(asciiBytes(type), 4);
  out.set(body, 8);
  return out;
}

function makeFullBox(
  type: string,
  version: number,
  flags: number,
  payload: Uint8Array | readonly Uint8Array[],
): Uint8Array {
  const header = new Uint8Array(4);
  header[0] = version & 0xff;
  header[1] = (flags >> 16) & 0xff;
  header[2] = (flags >> 8) & 0xff;
  header[3] = flags & 0xff;
  const body = payload instanceof Uint8Array ? [header, payload] : [header, ...payload];
  return makeBox(type, body);
}

/** 验证字节流是否符合 4 字节大端长度前缀的 AVCC NALU 链 */
function isValidAvccSample(data: Uint8Array): boolean {
  if (data.byteLength < 5) return false;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let offset = 0;
  let count = 0;
  while (offset + 4 <= data.byteLength) {
    const len = dv.getUint32(offset, false);
    if (len === 0 || offset + 4 + len > data.byteLength) {
      return false;
    }
    offset += 4 + len;
    count++;
  }
  return offset === data.byteLength && count > 0;
}

function hasAnnexBStartCode(data: Uint8Array): boolean {
  if (data.byteLength < 4) return false;
  return (
    (data[0] === 0 && data[1] === 0 && data[2] === 1) ||
    (data[0] === 0 && data[1] === 0 && data[2] === 0 && data[3] === 1)
  );
}

/** 从 Annex-B 码流拆分所有 NALU */
export function splitAnnexBNalus(data: Uint8Array): Uint8Array[] {
  const nalus: Uint8Array[] = [];
  const len = data.byteLength;
  let i = 0;

  const findStartCode = (from: number): { index: number; size: number } | null => {
    for (let p = from; p + 2 < len; p++) {
      if (data[p] === 0 && data[p + 1] === 0) {
        if (data[p + 2] === 1) {
          return { index: p, size: 3 };
        }
        if (p + 3 < len && data[p + 2] === 0 && data[p + 3] === 1) {
          return { index: p, size: 4 };
        }
      }
    }
    return null;
  };

  let cur = findStartCode(i);
  while (cur) {
    const start = cur.index + cur.size;
    const next = findStartCode(start);
    const end = next ? next.index : len;
    if (end > start) {
      nalus.push(data.subarray(start, end));
    }
    cur = next;
  }

  return nalus;
}

/** 从 4 字节长度前缀 AVCC 样本拆分所有 NALU */
function splitAvccNalus(data: Uint8Array): Uint8Array[] {
  const nalus: Uint8Array[] = [];
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let offset = 0;
  while (offset + 4 <= data.byteLength) {
    const naluLen = dv.getUint32(offset, false);
    if (naluLen === 0 || offset + 4 + naluLen > data.byteLength) break;
    nalus.push(data.subarray(offset + 4, offset + 4 + naluLen));
    offset += 4 + naluLen;
  }
  return nalus;
}

/** 将 NALU 列表封装为标准 4 字节大端长度前缀 AVCC 样本 */
function packNalusToAvcc(nalus: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const n of nalus) total += 4 + n.byteLength;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  let offset = 0;
  for (const n of nalus) {
    dv.setUint32(offset, n.byteLength >>> 0, false);
    out.set(n, offset + 4);
    offset += 4 + n.byteLength;
  }
  return out;
}

/** 按 ISO/IEC 14496-15 §5.3.3.1.2 从 SPS/PPS 构建标准 AVCDecoderConfigurationRecord (avcC) */
export function buildAvcDecoderConfigRecord(spsList: readonly Uint8Array[], ppsList: readonly Uint8Array[]): Uint8Array {
  if (spsList.length === 0 || ppsList.length === 0) {
    throw new Error('缺少 H.264 SPS/PPS 参数集，无法构建 avcC 配置记录');
  }
  const firstSps = spsList[0]!;
  if (firstSps.byteLength < 4) {
    throw new Error('H.264 SPS 长度异常，无法提取 Profile / Level');
  }

  const profileIdc = firstSps[1]!;
  const profileCompat = firstSps[2]!;
  const levelIdc = firstSps[3]!;

  const parts: Uint8Array[] = [
    new Uint8Array([
      0x01, // configurationVersion
      profileIdc,
      profileCompat,
      levelIdc,
      0xff, // 6 bits reserved (111111) + lengthSizeMinusOne (3 => 4-byte NALU length)
      0xe0 | (spsList.length & 0x1f),
    ]),
  ];

  for (const sps of spsList) {
    parts.push(u16(sps.byteLength), sps);
  }

  parts.push(new Uint8Array([ppsList.length & 0xff]));
  for (const pps of ppsList) {
    parts.push(u16(pps.byteLength), pps);
  }

  // High / High10 / High422 / High444 profile 扩展字段（默认 YUV 4:2:0 8-bit）
  if (profileIdc === 100 || profileIdc === 110 || profileIdc === 122 || profileIdc === 144) {
    parts.push(new Uint8Array([0xfd, 0xf8, 0xf8, 0x00]));
  }

  return concatBytes(parts);
}

function mapColorPrimaries(primaries?: string | null): number {
  switch (primaries) {
    case 'bt709':
      return 1;
    case 'bt470bg':
      return 5;
    case 'smpte170m':
      return 6;
    case 'bt2020':
      return 9;
    case 'smpte432':
      return 12;
    default:
      return 1; // Rec.709
  }
}

function mapTransferCharacteristics(transfer?: string | null): number {
  switch (transfer) {
    case 'bt709':
      return 1;
    case 'smpte170m':
      return 6;
    case 'linear':
      return 8;
    case 'iec61966-2-1':
      return 13; // sRGB
    case 'pq':
      return 16;
    case 'hlg':
      return 18;
    default:
      return 1; // Rec.709
  }
}

function mapMatrixCoefficients(matrix?: string | null): number {
  switch (matrix) {
    case 'rgb':
      return 0;
    case 'bt709':
      return 1;
    case 'fcc':
      return 4;
    case 'bt470bg':
      return 5;
    case 'smpte170m':
      return 6;
    case 'bt2020-ncl':
      return 9;
    default:
      return 1; // Rec.709
  }
}

const IDENTITY_MATRIX = concatBytes([
  u32(0x00010000),
  u32(0),
  u32(0),
  u32(0),
  u32(0x00010000),
  u32(0),
  u32(0),
  u32(0),
  u32(0x40000000),
]);

function makeFixed32String(label: string): Uint8Array {
  const out = new Uint8Array(32);
  const clamped = label.slice(0, 31);
  out[0] = clamped.length;
  for (let i = 0; i < clamped.length; i++) {
    out[i + 1] = clamped.charCodeAt(i) & 0x7f;
  }
  return out;
}

export class Mp4Muxer {
  private readonly width: number;
  private readonly height: number;
  private readonly fps: number;
  private readonly defaultFrameTicks: number;
  private readonly bitstreamFormat: H264BitstreamFormat;

  private avcC: Uint8Array | null = null;
  private spsMap = new Map<string, Uint8Array>();
  private ppsMap = new Map<string, Uint8Array>();
  private colorSpace: Mp4ColorSpaceConfig;

  private rawChunks: Array<{
    data: Uint8Array;
    ptsTicks: number;
    durationTicks: number;
    isKeyFrame: boolean;
  }> = [];

  private finalized = false;

  constructor(opts: Mp4MuxerOptions) {
    this.width = Math.max(2, Math.round(opts.width) & ~1);
    this.height = Math.max(2, Math.round(opts.height) & ~1);
    this.fps = Math.max(1, Math.round(opts.fps));
    this.defaultFrameTicks = Math.max(1, Math.round(TRACK_TIMESCALE / this.fps));
    this.bitstreamFormat = opts.bitstreamFormat ?? 'auto';
    this.colorSpace = {
      primaries: opts.colorSpace?.primaries ?? 'bt709',
      transfer: opts.colorSpace?.transfer ?? 'bt709',
      matrix: opts.colorSpace?.matrix ?? 'bt709',
      fullRange: opts.colorSpace?.fullRange ?? false,
    };

    if (opts.avcDescription) {
      this.setDecoderConfig({ description: opts.avcDescription, colorSpace: opts.colorSpace });
    }
  }

  /** 接收 WebCodecs metadata.decoderConfig（包含原生 avcC 与色彩空间） */
  setDecoderConfig(config: {
    description?: Uint8Array | ArrayBufferLike | ArrayBufferView | null;
    colorSpace?: Mp4ColorSpaceConfig | null;
  }): void {
    if (config.description) {
      const desc = toUint8Array(config.description);
      if (desc.byteLength >= 7 && desc[0] === 0x01) {
        this.avcC = desc;
      } else if (hasAnnexBStartCode(desc)) {
        this.captureParamSetsFromNalus(splitAnnexBNalus(desc));
      }
    }
    if (config.colorSpace) {
      this.colorSpace = {
        primaries: config.colorSpace.primaries ?? this.colorSpace.primaries,
        transfer: config.colorSpace.transfer ?? this.colorSpace.transfer,
        matrix: config.colorSpace.matrix ?? this.colorSpace.matrix,
        fullRange: config.colorSpace.fullRange ?? this.colorSpace.fullRange,
      };
    }
  }

  private captureParamSetsFromNalus(nalus: readonly Uint8Array[]): void {
    for (const nalu of nalus) {
      if (nalu.byteLength === 0) continue;
      const nalType = nalu[0]! & 0x1f;
      if (nalType === 7) {
        const key = Array.from(nalu).join(',');
        if (!this.spsMap.has(key)) this.spsMap.set(key, new Uint8Array(nalu));
      } else if (nalType === 8) {
        const key = Array.from(nalu).join(',');
        if (!this.ppsMap.has(key)) this.ppsMap.set(key, new Uint8Array(nalu));
      }
    }
  }

  private normalizeToAvccSample(raw: Uint8Array): Uint8Array {
    let useAnnexB = false;
    if (this.bitstreamFormat === 'annexb') {
      useAnnexB = true;
    } else if (this.bitstreamFormat === 'avc') {
      useAnnexB = false;
    } else {
      useAnnexB = !isValidAvccSample(raw) && hasAnnexBStartCode(raw);
    }

    if (useAnnexB) {
      const nalus = splitAnnexBNalus(raw);
      this.captureParamSetsFromNalus(nalus);
      const vclNalus = nalus.filter((n) => {
        if (n.byteLength === 0) return false;
        const t = n[0]! & 0x1f;
        return t !== 7 && t !== 8 && t !== 9;
      });
      return vclNalus.length > 0 ? packNalusToAvcc(vclNalus) : packNalusToAvcc(nalus);
    }

    // 已是 AVCC 样本：如果还没有 avcC，顺便扫描是否内联了 SPS/PPS
    if (!this.avcC) {
      const nalus = splitAvccNalus(raw);
      this.captureParamSetsFromNalus(nalus);
      const hasInlineParamSets = nalus.some((n) => {
        const t = n[0]! & 0x1f;
        return t === 7 || t === 8;
      });
      if (hasInlineParamSets) {
        const filtered = nalus.filter((n) => {
          const t = n[0]! & 0x1f;
          return t !== 7 && t !== 8 && t !== 9;
        });
        if (filtered.length > 0) return packNalusToAvcc(filtered);
      }
    }

    return raw;
  }

  /** 添加一帧编码后的 H.264 视频帧（timestampUs / durationUs 单位均为微秒） */
  addVideoChunk(
    data: Uint8Array,
    timestampUs: number,
    isKeyFrame: boolean,
    durationUs = 0,
    metadata?: {
      decoderConfig?: {
        description?: Uint8Array | ArrayBufferLike | ArrayBufferView | null;
        colorSpace?: Mp4ColorSpaceConfig | null;
      };
    },
  ): void {
    if (this.finalized) {
      throw new Error('Mp4Muxer 已完成封装，无法继续追加视频帧');
    }
    if (metadata?.decoderConfig) {
      this.setDecoderConfig(metadata.decoderConfig);
    }
    if (data.byteLength === 0) return;

    const sampleBytes = this.normalizeToAvccSample(data);
    if (sampleBytes.byteLength === 0) return;

    const ptsTicks = Math.max(0, Math.round((timestampUs * TRACK_TIMESCALE) / 1_000_000));
    const durationTicks =
      durationUs > 0 ? Math.max(1, Math.round((durationUs * TRACK_TIMESCALE) / 1_000_000)) : this.defaultFrameTicks;

    this.rawChunks.push({
      data: sampleBytes,
      ptsTicks,
      durationTicks,
      isKeyFrame,
    });
  }

  getSampleCount(): number {
    return this.rawChunks.length;
  }

  private resolveAvcC(): Uint8Array {
    if (this.avcC) return this.avcC;
    const sps = Array.from(this.spsMap.values());
    const pps = Array.from(this.ppsMap.values());
    if (sps.length > 0 && pps.length > 0) {
      this.avcC = buildAvcDecoderConfigRecord(sps, pps);
      return this.avcC;
    }
    throw new Error('未获取到 H.264 解码配置（avcC / SPS / PPS），无法封装 MP4');
  }

  private buildTimeline(): {
    samples: MuxedSample[];
    hasCtts: boolean;
    firstPtsOffsetTicks: number;
    totalTrackTicks: number;
  } {
    const n = this.rawChunks.length;
    if (n === 0) {
      throw new Error('没有可封装的视频帧');
    }

    const basePts = Math.min(...this.rawChunks.map((c) => c.ptsTicks));
    const normPts = this.rawChunks.map((c) => c.ptsTicks - basePts);

    let monotonic = true;
    for (let i = 1; i < n; i++) {
      if (normPts[i]! < normPts[i - 1]!) {
        monotonic = false;
        break;
      }
    }

    let dtsList: number[];
    if (monotonic) {
      dtsList = normPts.slice();
    } else {
      // 存在乱序 B 帧：按排序后的 PTS 构造单调 DTS，并计算 signed ctts
      const sortedPts = normPts.slice().sort((a, b) => a - b);
      dtsList = sortedPts;
    }

    const samples: MuxedSample[] = [];
    let hasCtts = false;
    for (let i = 0; i < n; i++) {
      const c = this.rawChunks[i]!;
      const pts = normPts[i]!;
      const dts = dtsList[i]!;
      if (pts !== dts) hasCtts = true;

      let dur: number;
      if (i + 1 < n) {
        const delta = dtsList[i + 1]! - dts;
        dur = delta > 0 ? delta : c.durationTicks;
      } else {
        dur = c.durationTicks > 0 ? c.durationTicks : this.defaultFrameTicks;
      }

      samples.push({
        data: c.data,
        ptsTicks: pts,
        dtsTicks: dts,
        durationTicks: Math.max(1, dur),
        isKeyFrame: c.isKeyFrame,
      });
    }

    let totalTrackTicks = 0;
    for (const s of samples) {
      totalTrackTicks += s.durationTicks;
    }

    return {
      samples,
      hasCtts,
      firstPtsOffsetTicks: samples[0]!.ptsTicks - samples[0]!.dtsTicks,
      totalTrackTicks: Math.max(this.defaultFrameTicks, totalTrackTicks),
    };
  }

  private buildChunkGroups(samples: readonly MuxedSample[]): {
    chunks: ChunkGroup[];
    totalMdatPayloadBytes: number;
  } {
    const chunks: ChunkGroup[] = [];
    let byteCursor = 0;

    for (let i = 0; i < samples.length; i++) {
      const s = samples[i]!;
      const curChunk = chunks[chunks.length - 1];
      const startNewChunk = !curChunk || (s.isKeyFrame && curChunk.sampleCount >= this.fps);
      if (startNewChunk) {
        chunks.push({
          firstSampleIndex: i,
          sampleCount: 1,
          byteOffsetInMdat: byteCursor,
        });
      } else {
        curChunk.sampleCount += 1;
      }
      byteCursor += s.data.byteLength;
    }

    return { chunks, totalMdatPayloadBytes: byteCursor };
  }

  private buildFtyp(): Uint8Array {
    return makeBox('ftyp', [
      asciiBytes('isom'),
      u32(512),
      asciiBytes('isom'),
      asciiBytes('iso2'),
      asciiBytes('avc1'),
      asciiBytes('mp41'),
    ]);
  }

  private buildMoov(params: {
    samples: readonly MuxedSample[];
    chunks: readonly ChunkGroup[];
    avcC: Uint8Array;
    hasCtts: boolean;
    firstPtsOffsetTicks: number;
    totalTrackTicks: number;
    mdatPayloadStartOffset: number;
    useCo64: boolean;
  }): Uint8Array {
    const {
      samples,
      chunks,
      avcC,
      hasCtts,
      firstPtsOffsetTicks,
      totalTrackTicks,
      mdatPayloadStartOffset,
      useCo64,
    } = params;

    const movieDuration = Math.max(1, Math.round((totalTrackTicks * MOVIE_TIMESCALE) / TRACK_TIMESCALE));

    // mvhd
    const mvhd = makeFullBox('mvhd', 0, 0, [
      u32(0), // creation_time
      u32(0), // modification_time
      u32(MOVIE_TIMESCALE),
      u32(movieDuration),
      u32(0x00010000), // rate = 1.0
      u16(0x0100), // volume = 1.0
      new Uint8Array(10), // reserved
      IDENTITY_MATRIX,
      new Uint8Array(24), // pre_defined
      u32(2), // next_track_ID
    ]);

    // tkhd (flags = 3: track_enabled | track_in_movie)
    const tkhd = makeFullBox('tkhd', 0, 0x000003, [
      u32(0), // creation_time
      u32(0), // modification_time
      u32(1), // track_ID
      u32(0), // reserved
      u32(movieDuration),
      new Uint8Array(8), // reserved
      u16(0), // layer
      u16(0), // alternate_group
      u16(0), // volume (0 for video)
      u16(0), // reserved
      IDENTITY_MATRIX,
      u32(this.width << 16),
      u32(this.height << 16),
    ]);

    // Optional edts / elst when initial composition offset > 0
    const edtsBoxes: Uint8Array[] = [];
    if (firstPtsOffsetTicks > 0) {
      const elst = makeFullBox('elst', 0, 0, [
        u32(1), // entry_count
        u32(movieDuration),
        i32(firstPtsOffsetTicks),
        u16(1), // media_rate_integer
        u16(0), // media_rate_fraction
      ]);
      edtsBoxes.push(makeBox('edts', elst));
    }

    // mdhd
    const mdhd = makeFullBox('mdhd', 0, 0, [
      u32(0), // creation_time
      u32(0), // modification_time
      u32(TRACK_TIMESCALE),
      u32(totalTrackTicks),
      u16(0x55c4), // language = 'und'
      u16(0), // pre_defined
    ]);

    // hdlr
    const hdlr = makeFullBox('hdlr', 0, 0, [
      u32(0), // pre_defined
      asciiBytes('vide'),
      new Uint8Array(12), // reserved
      asciiBytes('Lightpoint VideoHandler\0'),
    ]);

    // vmhd
    const vmhd = makeFullBox('vmhd', 0, 0x000001, [
      u16(0), // graphicsmode
      u16(0),
      u16(0),
      u16(0), // opcolor
    ]);

    // dinf -> dref -> url
    const urlBox = makeFullBox('url ', 0, 0x000001, new Uint8Array(0));
    const dref = makeFullBox('dref', 0, 0, [u32(1), urlBox]);
    const dinf = makeBox('dinf', dref);

    // stsd -> avc1 -> (avcC, pasp, colr)
    const avcCBox = makeBox('avcC', avcC);
    const paspBox = makeBox('pasp', [u32(1), u32(1)]);
    const colrBox = makeBox('colr', [
      asciiBytes('nclx'),
      u16(mapColorPrimaries(this.colorSpace.primaries)),
      u16(mapTransferCharacteristics(this.colorSpace.transfer)),
      u16(mapMatrixCoefficients(this.colorSpace.matrix)),
      new Uint8Array([this.colorSpace.fullRange ? 0x80 : 0x00]),
    ]);

    const avc1 = makeBox('avc1', [
      new Uint8Array(6), // reserved
      u16(1), // data_reference_index
      u16(0), // pre_defined
      u16(0), // reserved
      new Uint8Array(12), // pre_defined
      u16(this.width),
      u16(this.height),
      u32(0x00480000), // horizresolution 72 dpi
      u32(0x00480000), // vertresolution 72 dpi
      u32(0), // reserved
      u16(1), // frame_count
      makeFixed32String('Lightpoint H.264'),
      u16(0x0018), // depth 24-bit
      u16(0xffff), // pre_defined -1
      avcCBox,
      paspBox,
      colrBox,
    ]);
    const stsd = makeFullBox('stsd', 0, 0, [u32(1), avc1]);

    // stts (run-length encoded sample durations)
    const sttsRuns: Array<{ count: number; delta: number }> = [];
    for (const s of samples) {
      const prev = sttsRuns[sttsRuns.length - 1];
      if (prev && prev.delta === s.durationTicks) {
        prev.count += 1;
      } else {
        sttsRuns.push({ count: 1, delta: s.durationTicks });
      }
    }
    const sttsParts: Uint8Array[] = [u32(sttsRuns.length)];
    for (const r of sttsRuns) {
      sttsParts.push(u32(r.count), u32(r.delta));
    }
    const stts = makeFullBox('stts', 0, 0, sttsParts);

    // ctts (only when needed for B-frame composition offsets)
    const cttsBoxes: Uint8Array[] = [];
    if (hasCtts) {
      const cttsRuns: Array<{ count: number; offset: number }> = [];
      for (const s of samples) {
        const off = s.ptsTicks - s.dtsTicks;
        const prev = cttsRuns[cttsRuns.length - 1];
        if (prev && prev.offset === off) {
          prev.count += 1;
        } else {
          cttsRuns.push({ count: 1, offset: off });
        }
      }
      const cttsParts: Uint8Array[] = [u32(cttsRuns.length)];
      for (const r of cttsRuns) {
        cttsParts.push(u32(r.count), i32(r.offset));
      }
      cttsBoxes.push(makeFullBox('ctts', 1, 0, cttsParts));
    }

    // stss (keyframe indices, 1-based)
    const keyIndices: number[] = [];
    for (let i = 0; i < samples.length; i++) {
      if (samples[i]!.isKeyFrame || i === 0) {
        keyIndices.push(i + 1);
      }
    }
    const stssParts: Uint8Array[] = [u32(keyIndices.length)];
    for (const idx of keyIndices) stssParts.push(u32(idx));
    const stss = makeFullBox('stss', 0, 0, stssParts);

    // stsc (run-length compressed chunk-to-sample runs)
    const stscEntries: Array<{ firstChunk: number; samplesPerChunk: number }> = [];
    for (let i = 0; i < chunks.length; i++) {
      const count = chunks[i]!.sampleCount;
      const prev = stscEntries[stscEntries.length - 1];
      if (!prev || prev.samplesPerChunk !== count) {
        stscEntries.push({ firstChunk: i + 1, samplesPerChunk: count });
      }
    }
    const stscParts: Uint8Array[] = [u32(stscEntries.length)];
    for (const e of stscEntries) {
      stscParts.push(u32(e.firstChunk), u32(e.samplesPerChunk), u32(1));
    }
    const stsc = makeFullBox('stsc', 0, 0, stscParts);

    // stsz
    const stszBuf = new Uint8Array(8 + samples.length * 4);
    const stszDv = new DataView(stszBuf.buffer);
    stszDv.setUint32(0, 0, false); // variable sample size
    stszDv.setUint32(4, samples.length >>> 0, false);
    for (let i = 0; i < samples.length; i++) {
      stszDv.setUint32(8 + i * 4, samples[i]!.data.byteLength >>> 0, false);
    }
    const stsz = makeFullBox('stsz', 0, 0, stszBuf);

    // stco or co64
    let chunkOffsetBox: Uint8Array;
    if (useCo64) {
      const parts: Uint8Array[] = [u32(chunks.length)];
      for (const ch of chunks) {
        parts.push(u64(mdatPayloadStartOffset + ch.byteOffsetInMdat));
      }
      chunkOffsetBox = makeFullBox('co64', 0, 0, parts);
    } else {
      const buf = new Uint8Array(4 + chunks.length * 4);
      const dv = new DataView(buf.buffer);
      dv.setUint32(0, chunks.length >>> 0, false);
      for (let i = 0; i < chunks.length; i++) {
        dv.setUint32(4 + i * 4, (mdatPayloadStartOffset + chunks[i]!.byteOffsetInMdat) >>> 0, false);
      }
      chunkOffsetBox = makeFullBox('stco', 0, 0, buf);
    }

    const stbl = makeBox('stbl', [stsd, stts, ...cttsBoxes, stss, stsc, stsz, chunkOffsetBox]);
    const minf = makeBox('minf', [vmhd, dinf, stbl]);
    const mdia = makeBox('mdia', [mdhd, hdlr, minf]);
    const trak = makeBox('trak', [tkhd, ...edtsBoxes, mdia]);
    return makeBox('moov', [mvhd, trak]);
  }

  private buildParts(): {
    ftyp: Uint8Array;
    moov: Uint8Array;
    mdatHeader: Uint8Array;
    samples: MuxedSample[];
  } {
    this.finalized = true;
    const avcC = this.resolveAvcC();
    const { samples, hasCtts, firstPtsOffsetTicks, totalTrackTicks } = this.buildTimeline();
    const { chunks, totalMdatPayloadBytes } = this.buildChunkGroups(samples);

    const ftyp = this.buildFtyp();
    const mdatNeeds64 = totalMdatPayloadBytes + 8 > MAX_UINT32;
    const mdatHeaderSize = mdatNeeds64 ? 16 : 8;

    // 第一遍：先按 32-bit stco 探测 moov 精确字节大小
    const probeMoov = this.buildMoov({
      samples,
      chunks,
      avcC,
      hasCtts,
      firstPtsOffsetTicks,
      totalTrackTicks,
      mdatPayloadStartOffset: 0,
      useCo64: false,
    });

    const probeMdatPayloadStart = ftyp.byteLength + probeMoov.byteLength + mdatHeaderSize;
    const maxChunkOffset = probeMdatPayloadStart + (chunks[chunks.length - 1]?.byteOffsetInMdat ?? 0);
    const useCo64 = maxChunkOffset > MAX_UINT32;

    let finalMdatPayloadStart = probeMdatPayloadStart;
    if (useCo64) {
      const probeCo64Moov = this.buildMoov({
        samples,
        chunks,
        avcC,
        hasCtts,
        firstPtsOffsetTicks,
        totalTrackTicks,
        mdatPayloadStartOffset: 0,
        useCo64: true,
      });
      finalMdatPayloadStart = ftyp.byteLength + probeCo64Moov.byteLength + mdatHeaderSize;
    }

    // 第二遍：使用精确绝对偏移写入最终 FastStart moov
    const moov = this.buildMoov({
      samples,
      chunks,
      avcC,
      hasCtts,
      firstPtsOffsetTicks,
      totalTrackTicks,
      mdatPayloadStartOffset: finalMdatPayloadStart,
      useCo64,
    });

    const mdatHeader = mdatNeeds64
      ? concatBytes([u32(1), asciiBytes('mdat'), u64(totalMdatPayloadBytes + 16)])
      : concatBytes([u32(totalMdatPayloadBytes + 8), asciiBytes('mdat')]);

    return { ftyp, moov, mdatHeader, samples };
  }

  /** 零整块拷贝封装为浏览器标准 video/mp4 Blob */
  finalizeToBlob(): Blob {
    const { ftyp, moov, mdatHeader, samples } = this.buildParts();
    const parts: BlobPart[] = [
      ftyp as unknown as BlobPart,
      moov as unknown as BlobPart,
      mdatHeader as unknown as BlobPart,
    ];
    for (const s of samples) {
      parts.push(s.data as unknown as BlobPart);
    }
    return new Blob(parts, { type: 'video/mp4' });
  }

  /** 封装为连续 Uint8Array（便于单元测试与二进制解析校验） */
  finalizeToBytes(): Uint8Array {
    const { ftyp, moov, mdatHeader, samples } = this.buildParts();
    const parts: Uint8Array[] = [ftyp, moov, mdatHeader];
    for (const s of samples) {
      parts.push(s.data);
    }
    return concatBytes(parts);
  }
}
