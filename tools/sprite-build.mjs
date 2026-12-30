#!/usr/bin/env node
/**
 * Pranbhoomi Creature Sprite Sheet Builder (`npm run sprite:build -- <creature_id>`)
 *
 * Pipeline:
 * 1. Reads `raw_videos/<creature_id>/clips.json` for `chromaKey`, `cellSize` (default 384),
 *    `anchor` (default [0.5, 1.0]), and per-clip settings (including optional per-clip `chromaKey` override).
 * 2. Probes each `.mp4` via `ffprobe` for exact video duration & dimensions, and samples the
 *    top-left corner hex color of frame 0 to detect background color drift from `chromaKey`.
 * 3. Extracts frames with FFmpeg strictly running `chromakey` BEFORE `despill`:
 *    - `"mode": "resample"`: extracts `targetFrames` evenly spaced frames across exact `ffprobe`
 *      duration, drops a duplicate final frame if `First == Last` for seamless looping, and records
 *      playback `fps` + `loop: true`.
 *    - `"mode": "trim"`: slices `-ss <start> -to <end>` at clip `fps`, capped at `maxFrames`, and
 *      records `fps` + `loop: false`.
 * 4. Normalizes mixed-resolution source clips (e.g. 1080p + 720p) into a shared reference canvas,
 *    computes ONE unified bounding box across all clips of the creature, and packs all frames into
 *    uniform `cellSize x cellSize` square cells with bottom-center foot lock `[0.5, 1.0]` using
 *    premultiplied-alpha Lanczos-3 resampling.
 * 5. Exports a lossless RGBA WebP sprite sheet + Pranbhoomi Canvas 2D atlas JSON into
 *    `public/assets/creatures/<creature_id>.{webp,json}` and prints a detailed build summary.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const DEFAULT_CHROMA_KEY = '#FF00FF';
const DEFAULT_CELL_SIZE = 384;
const DEFAULT_ANCHOR = [0.5, 1.0];
const DEFAULT_SIMILARITY = 0.28;
const DEFAULT_BLEND = 0.06;
const ALPHA_SPECK_CUTOFF = 6;
const ALPHA_BBOX_THRESHOLD = 16;
const DUPLICATE_LOOP_FRAME_MAD_THRESHOLD = 0.40; // 0..255 RGBA scale (< 0.16% delta)
const CORNER_DRIFT_WARN_DISTANCE = 48.0; // Euclidean RGB distance threshold
const PREFERRED_MAX_TEXTURE_DIM = 4096;
const FALLBACK_MAX_TEXTURE_DIM = 8192;

// Precompute CRC32 table for temporary lossless PNG handoff to cwebp
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(typeAscii, dataBuf) {
  const typeBuf = Buffer.from(typeAscii, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(dataBuf.length, 0);
  const crcInput = Buffer.concat([typeBuf, dataBuf]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, dataBuf, crcBuf]);
}

function encodeRgbaPng(width, height, rgbaBuf) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowStride = width * 4;
  const rawScanlines = Buffer.allocUnsafe((rowStride + 1) * height);
  for (let y = 0; y < height; y++) {
    const dstRowStart = y * (rowStride + 1);
    rawScanlines[dstRowStart] = 0; // Filter type 0 (None)
    rgbaBuf.copy(rawScanlines, dstRowStart + 1, y * rowStride, (y + 1) * rowStride);
  }
  const compressed = zlib.deflateSync(rawScanlines, { level: 3 });

  return Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function parseHexColor(hexStr) {
  const cleaned = String(hexStr || '').trim().replace(/^#|^0x/i, '');
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    throw new Error(`Invalid hex color "${hexStr}" (expected #RRGGBB)`);
  }
  const upper = cleaned.toUpperCase();
  return {
    hex: `#${upper}`,
    ffHex: `0x${upper}`,
    r: parseInt(upper.slice(0, 2), 16),
    g: parseInt(upper.slice(2, 4), 16),
    b: parseInt(upper.slice(4, 6), 16),
  };
}

function rgbToHex(r, g, b) {
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0').toUpperCase())
      .join('')
  );
}

/**
 * Builds the FFmpeg chroma-key + despill filter pair strictly in the order:
 *   chromakey -> despill
 * Automatically tunes despill channel weights to match magenta (#FF00FF), green (#00FF00), or blue (#0000FF) screens.
 */
function buildChromaAndDespillFilter(parsedKey, similarity, blend) {
  const chromakeyFilter = `chromakey=color=${parsedKey.ffHex}:similarity=${similarity}:blend=${blend}`;

  const { r, g, b } = parsedKey;
  let despillFilter;
  if (r >= 140 && b >= 140 && g < Math.min(r, b) - 60) {
    // Magenta key (#FF00FF): suppress both red and blue spill against green without tinting neutral slate/grey fur
    despillFilter = 'despill=type=blue:mix=0.4:expand=0:red=-0.5:green=0:blue=-0.5';
  } else if (g >= r && g >= b) {
    // Green key (#00FF00)
    despillFilter = 'despill=type=green:mix=0.5:expand=0:red=0:green=-1:blue=0';
  } else {
    // Blue key (#0000FF): override FFmpeg's default green=-1 so blue is despilled rather than green
    despillFilter = 'despill=type=blue:mix=0.5:expand=0:red=0:green=0:blue=-1';
  }

  return `${chromakeyFilter},${despillFilter}`;
}

function hasCommand(cmd) {
  const res = spawnSync(cmd, ['-version'], { stdio: 'ignore' });
  return !res.error && res.status === 0;
}

function probeVideo(videoPath) {
  const stdout = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height,r_frame_rate,nb_frames,duration:format=duration',
      '-of',
      'json',
      videoPath,
    ],
    { encoding: 'utf8' }
  );
  const info = JSON.parse(stdout);
  const stream = info?.streams?.[0];
  if (!stream) {
    throw new Error(`No video stream found in ${videoPath}`);
  }
  const width = Number(stream.width);
  const height = Number(stream.height);
  const streamDur = Number(stream.duration);
  const formatDur = Number(info?.format?.duration);
  const durationSec = Number.isFinite(streamDur) && streamDur > 0 ? streamDur : formatDur;
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw new Error(`Unable to determine positive video duration via ffprobe for ${videoPath}`);
  }

  let srcFps = 24;
  if (typeof stream.r_frame_rate === 'string' && stream.r_frame_rate.includes('/')) {
    const [num, den] = stream.r_frame_rate.split('/').map(Number);
    if (num > 0 && den > 0) srcFps = num / den;
  }

  return {
    width,
    height,
    durationSec,
    srcFps,
    nbFrames: stream.nb_frames ? Number(stream.nb_frames) : Math.round(durationSec * srcFps),
  };
}

/**
 * Samples the top-left 8x8 corner of frame 0 in raw RGB24 to detect background color drift.
 */
function sampleTopLeftCorner(videoPath) {
  const patchW = 8;
  const patchH = 8;
  const raw = execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      videoPath,
      '-vf',
      `crop=${patchW}:${patchH}:0:0`,
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-',
    ],
    { maxBuffer: 1024 * 1024 }
  );

  const count = Math.floor(raw.length / 3);
  if (count === 0) {
    throw new Error(`Failed to sample top-left corner pixels from ${videoPath}`);
  }
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  for (let i = 0; i < count; i++) {
    sumR += raw[i * 3];
    sumG += raw[i * 3 + 1];
    sumB += raw[i * 3 + 2];
  }
  const r = Math.round(sumR / count);
  const g = Math.round(sumG / count);
  const b = Math.round(sumB / count);
  return {
    r,
    g,
    b,
    hex: rgbToHex(r, g, b),
    px00Hex: rgbToHex(raw[0], raw[1], raw[2]),
  };
}

function computeMeanAbsDiffRgba(bufA, bufB) {
  const len = Math.min(bufA.length, bufB.length);
  if (len === 0) return Infinity;
  let diffSum = 0;
  for (let i = 0; i < len; i++) {
    diffSum += Math.abs(bufA[i] - bufB[i]);
  }
  return diffSum / len;
}

/**
 * Cleans ultra-low alpha specks and returns frame non-transparent bounding box [x0, y0, x1, y1)
 * where alpha > ALPHA_BBOX_THRESHOLD.
 */
function sanitizeAndMeasureFrameBbox(rgbaBuf, width, height) {
  let x0 = width;
  let y0 = height;
  let x1 = 0;
  let y1 = 0;

  let idx = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = rgbaBuf[idx + 3];
      if (a <= ALPHA_SPECK_CUTOFF) {
        rgbaBuf[idx] = 0;
        rgbaBuf[idx + 1] = 0;
        rgbaBuf[idx + 2] = 0;
        rgbaBuf[idx + 3] = 0;
      } else if (a > ALPHA_BBOX_THRESHOLD) {
        if (x < x0) x0 = x;
        if (x + 1 > x1) x1 = x + 1;
        if (y < y0) y0 = y;
        if (y + 1 > y1) y1 = y + 1;
      }
      idx += 4;
    }
  }

  if (x1 <= x0 || y1 <= y0) {
    return null;
  }
  return { x0, y0, x1, y1 };
}

function sinc(x) {
  if (Math.abs(x) < 1e-8) return 1.0;
  const px = Math.PI * x;
  return Math.sin(px) / px;
}

function lanczosKernel(x, a = 3) {
  const ax = Math.abs(x);
  if (ax >= a) return 0.0;
  return sinc(x) * sinc(x / a);
}

/**
 * Precomputes 1D Lanczos-3 resampling contributor tables mapping destination coordinates
 * `dstIdx in [0, dstSize)` back to source coordinates via `srcCoord = srcAnchor + (dstCoord - dstAnchor) / scale`.
 */
function buildAxisLanczosTable(dstSize, srcSize, srcAnchor, dstAnchor, scale) {
  const a = 3;
  const filterScale = Math.min(1.0, scale);
  const support = a / filterScale;

  const activeIndices = [];
  const starts = new Int32Array(dstSize);
  const counts = new Int32Array(dstSize);
  const weightsPerDst = new Array(dstSize);

  for (let dst = 0; dst < dstSize; dst++) {
    const srcCenter = srcAnchor + (dst + 0.5 - dstAnchor) / scale - 0.5;
    // Skip columns/rows completely outside the source canvas
    if (srcCenter < -support - 1 || srcCenter > srcSize + support) {
      counts[dst] = 0;
      continue;
    }

    const fullLeft = Math.floor(srcCenter - support);
    const fullRight = Math.ceil(srcCenter + support);
    const left = Math.max(0, fullLeft);
    const right = Math.min(srcSize - 1, fullRight);
    if (right < left) {
      counts[dst] = 0;
      continue;
    }

    let wSum = 0;
    for (let s = fullLeft; s <= fullRight; s++) {
      wSum += lanczosKernel((s - srcCenter) * filterScale, a);
    }

    const count = right - left + 1;
    const wArr = new Float32Array(count);
    for (let s = left; s <= right; s++) {
      wArr[s - left] = lanczosKernel((s - srcCenter) * filterScale, a);
    }

    if (Math.abs(wSum) > 1e-8) {
      const inv = 1.0 / wSum;
      for (let i = 0; i < count; i++) {
        wArr[i] *= inv;
      }
      starts[dst] = left;
      counts[dst] = count;
      weightsPerDst[dst] = wArr;
      activeIndices.push(dst);
    }
  }

  return {
    activeIndices: Int32Array.from(activeIndices),
    starts,
    counts,
    weightsPerDst,
  };
}

/**
 * Resamples a `srcW x srcH` RGBA frame into a `(cellX, cellY, cellSize, cellSize)` slot inside `sheetBuf`
 * (`sheetW x sheetH`) using separable 2-pass premultiplied-alpha Lanczos-3 filtering.
 */
function resampleFrameIntoSheetCell(
  srcRgba,
  srcW,
  srcH,
  xTable,
  yTable,
  horizTmp,
  sheetBuf,
  sheetW,
  cellX,
  cellY,
  cellSize
) {
  // Determine vertical source range needed across all active output rows
  let minSrcY = srcH;
  let maxSrcY = -1;
  for (let i = 0; i < yTable.activeIndices.length; i++) {
    const dy = yTable.activeIndices[i];
    const st = yTable.starts[dy];
    const en = st + yTable.counts[dy] - 1;
    if (st < minSrcY) minSrcY = st;
    if (en > maxSrcY) maxSrcY = en;
  }
  if (maxSrcY < minSrcY) return;

  // Pass 1: Horizontal premultiplied resample for needed source rows [minSrcY..maxSrcY]
  const tmpRowStride = cellSize * 4;
  for (let sy = minSrcY; sy <= maxSrcY; sy++) {
    const srcRowOffset = sy * srcW * 4;
    const tmpRowOffset = sy * tmpRowStride;

    for (let xi = 0; xi < xTable.activeIndices.length; xi++) {
      const dx = xTable.activeIndices[xi];
      const startX = xTable.starts[dx];
      const countX = xTable.counts[dx];
      const wArr = xTable.weightsPerDst[dx];

      let pr = 0;
      let pg = 0;
      let pb = 0;
      let pa = 0;
      let sOff = srcRowOffset + startX * 4;
      for (let k = 0; k < countX; k++) {
        const w = wArr[k];
        const a = srcRgba[sOff + 3];
        if (a > 0) {
          const wa = w * a;
          pr += srcRgba[sOff] * wa;
          pg += srcRgba[sOff + 1] * wa;
          pb += srcRgba[sOff + 2] * wa;
          pa += wa;
        }
        sOff += 4;
      }

      const dOff = tmpRowOffset + dx * 4;
      horizTmp[dOff] = pr;
      horizTmp[dOff + 1] = pg;
      horizTmp[dOff + 2] = pb;
      horizTmp[dOff + 3] = pa;
    }
  }

  // Pass 2: Vertical premultiplied resample -> unpremultiply directly into sheet cell
  for (let yi = 0; yi < yTable.activeIndices.length; yi++) {
    const dy = yTable.activeIndices[yi];
    const startY = yTable.starts[dy];
    const countY = yTable.counts[dy];
    const wArr = yTable.weightsPerDst[dy];

    const dstSheetRowOffset = ((cellY + dy) * sheetW + cellX) * 4;

    for (let xi = 0; xi < xTable.activeIndices.length; xi++) {
      const dx = xTable.activeIndices[xi];
      let pr = 0;
      let pg = 0;
      let pb = 0;
      let pa = 0;

      for (let k = 0; k < countY; k++) {
        const w = wArr[k];
        const tOff = (startY + k) * tmpRowStride + dx * 4;
        const aVal = horizTmp[tOff + 3];
        if (aVal !== 0) {
          pr += horizTmp[tOff] * w;
          pg += horizTmp[tOff + 1] * w;
          pb += horizTmp[tOff + 2] * w;
          pa += aVal * w;
        }
      }

      const alpha = Math.max(0, Math.min(255, Math.round(pa)));
      const outOff = dstSheetRowOffset + dx * 4;
      if (alpha <= ALPHA_SPECK_CUTOFF) {
        sheetBuf[outOff] = 0;
        sheetBuf[outOff + 1] = 0;
        sheetBuf[outOff + 2] = 0;
        sheetBuf[outOff + 3] = 0;
      } else {
        const invA = 1.0 / pa;
        sheetBuf[outOff] = Math.max(0, Math.min(255, Math.round(pr * invA)));
        sheetBuf[outOff + 1] = Math.max(0, Math.min(255, Math.round(pg * invA)));
        sheetBuf[outOff + 2] = Math.max(0, Math.min(255, Math.round(pb * invA)));
        sheetBuf[outOff + 3] = alpha;
      }
    }
  }
}

/**
 * Selects optimal (columns, rows) grid minimizing total sheet cells (VRAM) while keeping
 * both width and height <= 4096px for mobile WebView GPUs (falling back to 8192px only if needed).
 */
function solveOptimalSheetGrid(totalFrames, cellSize) {
  for (const maxDim of [PREFERRED_MAX_TEXTURE_DIM, FALLBACK_MAX_TEXTURE_DIM]) {
    const maxCols = Math.max(1, Math.floor(maxDim / cellSize));
    let best = null;
    for (let cols = 1; cols <= Math.min(maxCols, totalFrames); cols++) {
      const rows = Math.ceil(totalFrames / cols);
      if (rows * cellSize > maxDim) continue;
      const totalCells = cols * rows;
      const aspectDiff = Math.abs(cols - rows);
      if (
        !best ||
        totalCells < best.totalCells ||
        (totalCells === best.totalCells && aspectDiff < best.aspectDiff)
      ) {
        best = { columns: cols, rows, totalCells, aspectDiff };
      }
    }
    if (best) return best;
  }

  const columns = Math.ceil(Math.sqrt(totalFrames));
  const rows = Math.ceil(totalFrames / columns);
  return { columns, rows, totalCells: columns * rows, aspectDiff: Math.abs(columns - rows) };
}

function exportLosslessWebp(sheetBuf, sheetWidth, sheetHeight, outWebpPath) {
  fs.mkdirSync(path.dirname(outWebpPath), { recursive: true });

  if (hasCommand('cwebp')) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pranbhoomi-sprite-'));
    const tmpPng = path.join(tmpDir, 'sheet.png');
    try {
      fs.writeFileSync(tmpPng, encodeRgbaPng(sheetWidth, sheetHeight, sheetBuf));
      execFileSync('cwebp', ['-quiet', '-lossless', '-z', '6', tmpPng, '-o', outWebpPath]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  } else {
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-v',
        'error',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgba',
        '-s',
        `${sheetWidth}x${sheetHeight}`,
        '-i',
        'pipe:0',
        '-c:v',
        'libwebp',
        '-lossless',
        '1',
        '-compression_level',
        '6',
        outWebpPath,
      ],
      { input: sheetBuf, maxBuffer: 64 * 1024 * 1024 }
    );
  }

  // Verify RIFF....WEBP lossless header
  const header = fs.readFileSync(outWebpPath);
  if (
    header.length < 16 ||
    header.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    header.subarray(8, 12).toString('ascii') !== 'WEBP'
  ) {
    throw new Error(`Exported WebP failed RIFF/WEBP signature verification: ${outWebpPath}`);
  }
  return header.length;
}

function formatMiB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function formatKiB(bytes) {
  return bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
    : `${(bytes / 1024).toFixed(1)} KiB`;
}

export function buildCreatureSpriteSheet(creatureId, { outDir } = {}) {
  const startTimeMs = performance.now();
  const rawCreatureDir = path.join(ROOT_DIR, 'raw_videos', creatureId);
  const clipsJsonPath = path.join(rawCreatureDir, 'clips.json');

  if (!fs.existsSync(clipsJsonPath)) {
    throw new Error(`Missing clips.json at ${path.relative(ROOT_DIR, clipsJsonPath)}`);
  }

  const config = JSON.parse(fs.readFileSync(clipsJsonPath, 'utf8'));
  const rootChromaKey = config.chromaKey ?? DEFAULT_CHROMA_KEY;
  const cellSize = Number(config.cellSize ?? DEFAULT_CELL_SIZE);
  const anchor = Array.isArray(config.anchor) && config.anchor.length === 2
    ? [Number(config.anchor[0]), Number(config.anchor[1])]
    : [...DEFAULT_ANCHOR];
  const rootSimilarity = Number(config.similarity ?? DEFAULT_SIMILARITY);
  const rootBlend = Number(config.blend ?? DEFAULT_BLEND);

  if (!Number.isInteger(cellSize) || cellSize < 32 || cellSize > 2048) {
    throw new Error(`Invalid cellSize ${String(config.cellSize)} in ${clipsJsonPath}`);
  }

  const clipEntries = Object.entries(config.clips ?? {});
  if (clipEntries.length === 0) {
    throw new Error(`No clips defined in ${clipsJsonPath}`);
  }

  const targetOutDir = outDir
    ? path.resolve(ROOT_DIR, outDir)
    : path.join(ROOT_DIR, 'public', 'assets', 'creatures');

  console.log(`\n=== Pranbhoomi Sprite Build: ${creatureId} ===`);
  console.log(
    `Config: ${path.relative(ROOT_DIR, clipsJsonPath)} | cellSize=${cellSize}x${cellSize} | anchor=[${anchor[0]}, ${anchor[1]}] | defaultChromaKey=${rootChromaKey}`
  );

  // Step 1: Probe every clip & sample top-left corner color
  const probedClips = [];
  for (const [clipName, clipSpec] of clipEntries) {
    const fileName = clipSpec.file ?? `${clipName}.mp4`;
    const videoPath = path.join(rawCreatureDir, fileName);
    if (!fs.existsSync(videoPath)) {
      throw new Error(`Missing clip video for "${clipName}": ${path.relative(ROOT_DIR, videoPath)}`);
    }

    const activeKey = parseHexColor(clipSpec.chromaKey ?? rootChromaKey);
    const probe = probeVideo(videoPath);
    const corner = sampleTopLeftCorner(videoPath);
    const driftDist = Math.hypot(
      corner.r - activeKey.r,
      corner.g - activeKey.g,
      corner.b - activeKey.b
    );
    const drifted = driftDist > CORNER_DRIFT_WARN_DISTANCE;

    console.log(
      `  [probe] ${clipName.padEnd(8)} (${fileName}): ${probe.width}x${probe.height}, dur=${probe.durationSec.toFixed(3)}s @ ${probe.srcFps.toFixed(2)}fps | key=${activeKey.hex} | corner=${corner.hex} (Δ=${driftDist.toFixed(1)})${drifted ? ` ⚠️ DRIFT WARNING vs ${activeKey.hex}` : ''}`
    );

    probedClips.push({
      clipName,
      clipSpec,
      fileName,
      videoPath,
      activeKey,
      similarity: Number(clipSpec.similarity ?? rootSimilarity),
      blend: Number(clipSpec.blend ?? rootBlend),
      probe,
      corner,
      driftDist,
      drifted,
    });
  }

  // Step 2: Choose unified reference canvas resolution across clips (handles mixed 1080p + 720p clips cleanly)
  const eligibleHeights = probedClips
    .map((c) => c.probe.height)
    .filter((h) => h >= cellSize);
  const refH = eligibleHeights.length > 0
    ? Math.min(...eligibleHeights)
    : Math.max(...probedClips.map((c) => c.probe.height));
  const refMatch = probedClips.find((c) => c.probe.height === refH) ?? probedClips[0];
  const refW = Math.round((refMatch.probe.width / refMatch.probe.height) * refH);

  const mixedResolutions = probedClips.some(
    (c) => c.probe.width !== refW || c.probe.height !== refH
  );
  if (mixedResolutions) {
    console.log(
      `  [norm]  Mixed source resolutions detected -> normalizing post-key RGBA frames to ${refW}x${refH} so creature scale stays 1:1 across clips.`
    );
  }

  // Step 3: Extract chroma-keyed + despilled RGBA frames (strictly chromakey BEFORE despill) & compute unified bbox
  let unionX0 = refW;
  let unionY0 = refH;
  let unionX1 = 0;
  let unionY1 = 0;

  const extractedClips = [];
  const frameByteSize = refW * refH * 4;

  for (const item of probedClips) {
    const { clipName, clipSpec, videoPath, activeKey, similarity, blend, probe } = item;
    const mode = clipSpec.mode;
    const chromaAndDespill = buildChromaAndDespillFilter(activeKey, similarity, blend);
    const scaleSuffix =
      probe.width !== refW || probe.height !== refH
        ? `,scale=${refW}:${refH}:flags=lanczos`
        : '';

    let ffArgs;
    let playbackFps;
    let loop;

    if (mode === 'resample') {
      const targetFrames = Number(clipSpec.targetFrames);
      if (!Number.isInteger(targetFrames) || targetFrames <= 0) {
        throw new Error(`Clip "${clipName}" (mode=resample) requires positive integer targetFrames`);
      }
      playbackFps = Number(clipSpec.fps ?? 12);
      loop = clipSpec.loop !== undefined ? Boolean(clipSpec.loop) : true;
      const sampleRateExpr = `${targetFrames}/${probe.durationSec.toFixed(6)}`;
      // Strictly: fps -> chromakey -> despill -> format=rgba [-> scale]
      const vf = `fps=${sampleRateExpr},${chromaAndDespill},format=rgba${scaleSuffix}`;
      ffArgs = [
        '-v',
        'error',
        '-i',
        videoPath,
        '-vf',
        vf,
        '-frames:v',
        String(targetFrames),
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgba',
        '-',
      ];
    } else if (mode === 'trim') {
      const startSec = Number(clipSpec.start ?? 0);
      const endSec = clipSpec.end !== undefined ? Number(clipSpec.end) : probe.durationSec;
      if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) {
        throw new Error(`Clip "${clipName}" (mode=trim) has invalid start=${startSec}, end=${endSec}`);
      }
      playbackFps = Number(clipSpec.fps ?? 16);
      const maxFrames = clipSpec.maxFrames !== undefined
        ? Number(clipSpec.maxFrames)
        : Math.ceil((endSec - startSec) * playbackFps);
      loop = clipSpec.loop !== undefined ? Boolean(clipSpec.loop) : false;
      // Strictly: fps -> chromakey -> despill -> format=rgba [-> scale]
      const vf = `fps=${playbackFps},${chromaAndDespill},format=rgba${scaleSuffix}`;
      ffArgs = [
        '-v',
        'error',
        '-i',
        videoPath,
        '-ss',
        String(startSec),
        '-to',
        String(endSec),
        '-vf',
        vf,
        '-frames:v',
        String(maxFrames),
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgba',
        '-',
      ];
    } else {
      throw new Error(`Unsupported mode "${String(mode)}" on clip "${clipName}"`);
    }

    const rawRgba = execFileSync('ffmpeg', ffArgs, { maxBuffer: 512 * 1024 * 1024 });
    const rawCount = Math.floor(rawRgba.length / frameByteSize);
    if (rawCount === 0) {
      throw new Error(`FFmpeg extracted 0 frames for clip "${clipName}"`);
    }

    const frames = [];
    for (let i = 0; i < rawCount; i++) {
      // Copy slice into standalone Buffer so huge rawRgba slab can be GC'd
      const frameBuf = Buffer.from(
        rawRgba.subarray(i * frameByteSize, (i + 1) * frameByteSize)
      );
      frames.push(frameBuf);
    }

    // For resample loops, drop duplicate final frame if First == Last so loop wraps without stutter
    let droppedDuplicateFinal = false;
    if (mode === 'resample' && loop && frames.length > 1) {
      const mad = computeMeanAbsDiffRgba(frames[0], frames[frames.length - 1]);
      if (mad <= DUPLICATE_LOOP_FRAME_MAD_THRESHOLD) {
        frames.pop();
        droppedDuplicateFinal = true;
        console.log(
          `  [loop]  ${clipName}: dropped duplicate final frame (First==Last MAD=${mad.toFixed(3)}) -> ${frames.length} seamless frames`
        );
      }
    }

    let clipX0 = refW;
    let clipY0 = refH;
    let clipX1 = 0;
    let clipY1 = 0;

    for (const frameBuf of frames) {
      const bb = sanitizeAndMeasureFrameBbox(frameBuf, refW, refH);
      if (bb) {
        if (bb.x0 < clipX0) clipX0 = bb.x0;
        if (bb.y0 < clipY0) clipY0 = bb.y0;
        if (bb.x1 > clipX1) clipX1 = bb.x1;
        if (bb.y1 > clipY1) clipY1 = bb.y1;
      }
    }

    if (clipX1 > clipX0 && clipY1 > clipY0) {
      if (clipX0 < unionX0) unionX0 = clipX0;
      if (clipY0 < unionY0) unionY0 = clipY0;
      if (clipX1 > unionX1) unionX1 = clipX1;
      if (clipY1 > unionY1) unionY1 = clipY1;
    }

    extractedClips.push({
      ...item,
      mode,
      fps: playbackFps,
      loop,
      frames,
      droppedDuplicateFinal,
      clipBbox: clipX1 > clipX0 ? { x: clipX0, y: clipY0, w: clipX1 - clipX0, h: clipY1 - clipY0 } : null,
    });
  }

  if (unionX1 <= unionX0 || unionY1 <= unionY0) {
    throw new Error(`All extracted frames for "${creatureId}" were completely transparent after chroma-keying`);
  }

  // Step 4: Unified bounding box -> uniform scale + bottom-center foot lock [0.5, 1.0] inside cellSize x cellSize
  const unionW = unionX1 - unionX0;
  const unionH = unionY1 - unionY0;
  const [ax, ay] = anchor;

  const srcAnchorX = unionX0 + unionW * ax;
  const srcAnchorY = unionY0 + unionH * ay;

  const dstAnchorX = cellSize * ax;
  const dstAnchorY = cellSize * ay;

  const edgePad = 2;
  const availLeft = Math.max(1, dstAnchorX - edgePad);
  const availRight = Math.max(1, cellSize - edgePad - dstAnchorX);
  const availTop = Math.max(1, dstAnchorY - edgePad);
  const availBottom = ay >= 1.0 ? Math.max(0, cellSize - dstAnchorY) : Math.max(1, cellSize - edgePad - dstAnchorY);

  const extLeft = srcAnchorX - unionX0;
  const extRight = unionX1 - srcAnchorX;
  const extTop = srcAnchorY - unionY0;
  const extBottom = unionY1 - srcAnchorY;

  const scaleCandidates = [];
  if (extLeft > 0) scaleCandidates.push(availLeft / extLeft);
  if (extRight > 0) scaleCandidates.push(availRight / extRight);
  if (extTop > 0) scaleCandidates.push(availTop / extTop);
  if (extBottom > 0) scaleCandidates.push(availBottom / extBottom);
  const uniformScale = Math.min(...scaleCandidates);

  const scaledContentW = Math.round(unionW * uniformScale);
  const scaledContentH = Math.round(unionH * uniformScale);

  // Step 5: Pack all frames into optimal square-ish grid sheet & resample via premultiplied Lanczos-3
  const totalFrames = extractedClips.reduce((acc, c) => acc + c.frames.length, 0);
  const grid = solveOptimalSheetGrid(totalFrames, cellSize);
  const sheetWidth = grid.columns * cellSize;
  const sheetHeight = grid.rows * cellSize;
  const sheetBuf = Buffer.alloc(sheetWidth * sheetHeight * 4, 0);

  const xTable = buildAxisLanczosTable(cellSize, refW, srcAnchorX, dstAnchorX, uniformScale);
  const yTable = buildAxisLanczosTable(cellSize, refH, srcAnchorY, dstAnchorY, uniformScale);
  const horizTmp = new Float32Array(refH * cellSize * 4);

  const atlasClips = {};
  const poseMap = {};
  let globalFrameIdx = 0;

  for (const clip of extractedClips) {
    const startFrame = globalFrameIdx;
    const frameDurationMs = Number((1000 / clip.fps).toFixed(3));
    const frameEntries = [];

    for (let localIdx = 0; localIdx < clip.frames.length; localIdx++) {
      const col = globalFrameIdx % grid.columns;
      const row = Math.floor(globalFrameIdx / grid.columns);
      const cellX = col * cellSize;
      const cellY = row * cellSize;

      resampleFrameIntoSheetCell(
        clip.frames[localIdx],
        refW,
        refH,
        xTable,
        yTable,
        horizTmp,
        sheetBuf,
        sheetWidth,
        cellX,
        cellY,
        cellSize
      );

      frameEntries.push({
        index: globalFrameIdx,
        col,
        row,
        x: cellX,
        y: cellY,
        w: cellSize,
        h: cellSize,
        durationMs: frameDurationMs,
      });

      // Release large source frame buffer once packed
      clip.frames[localIdx] = null;
      globalFrameIdx += 1;
    }

    const frameCount = frameEntries.length;
    const durationSec = Number((frameCount / clip.fps).toFixed(4));
    clip.frameCount = frameCount;
    clip.playbackDurationSec = durationSec;

    atlasClips[clip.clipName] = {
      mode: clip.mode,
      fps: clip.fps,
      loop: clip.loop,
      frameCount,
      durationSec,
      startFrame,
      endFrame: startFrame + frameCount - 1,
      chromaKey: clip.activeKey.hex,
      sampledCornerHex: clip.corner.hex,
      droppedDuplicateFinalFrame: clip.droppedDuplicateFinal,
      frames: frameEntries,
    };

    poseMap[clip.clipName] = clip.clipName;
    if (clip.clipName === 'hurt' && !config.clips.hit) {
      poseMap.hit = 'hurt';
    }
  }

  // Step 6: Export lossless RGBA WebP + Pranbhoomi Canvas 2D Atlas JSON
  const outWebpPath = path.join(targetOutDir, `${creatureId}.webp`);
  const outJsonPath = path.join(targetOutDir, `${creatureId}.json`);
  const webpByteSize = exportLosslessWebp(sheetBuf, sheetWidth, sheetHeight, outWebpPath);

  const relFromPublic = path
    .relative(path.join(ROOT_DIR, 'public'), outWebpPath)
    .replace(/\\/g, '/');
  const webImagePath = `./${relFromPublic}`;

  const sheetVramBytes = sheetWidth * sheetHeight * 4;
  const activeCellsVramBytes = totalFrames * cellSize * cellSize * 4;

  const atlasPayload = {
    creatureId,
    generator: 'tools/sprite-build.mjs',
    image: webImagePath,
    format: 'webp-rgba-lossless',
    sheetWidth,
    sheetHeight,
    columns: grid.columns,
    rows: grid.rows,
    totalFrames,
    cellSize,
    cellWidth: cellSize,
    cellHeight: cellSize,
    anchor,
    footYRatio: ay,
    vramBytes: sheetVramBytes,
    activeFramesVramBytes: activeCellsVramBytes,
    webpBytes: webpByteSize,
    unifiedBounds: {
      referenceResolution: [refW, refH],
      sourceBox: { x: unionX0, y: unionY0, w: unionW, h: unionH },
      uniformScale: Number(uniformScale.toFixed(6)),
      packedContentSize: [scaledContentW, scaledContentH],
      anchorPx: [Math.round(dstAnchorX), Math.round(dstAnchorY)],
    },
    poseMap,
    clips: atlasClips,
  };

  fs.writeFileSync(outJsonPath, JSON.stringify(atlasPayload, null, 2) + '\n', 'utf8');
  const jsonByteSize = fs.statSync(outJsonPath).size;
  const elapsedSec = ((performance.now() - startTimeMs) / 1000).toFixed(2);

  // Step 7: Print Build Summary
  console.log(`\n--- Build Summary: ${creatureId} (${elapsedSec}s) ---`);
  console.log(
    `Sprite Sheet : ${path.relative(ROOT_DIR, outWebpPath)} (${sheetWidth}x${sheetHeight}, ${grid.columns}x${grid.rows} grid of ${cellSize}x${cellSize} cells, ${formatKiB(webpByteSize)} lossless RGBA WebP)`
  );
  console.log(
    `Atlas JSON   : ${path.relative(ROOT_DIR, outJsonPath)} (${formatKiB(jsonByteSize)})`
  );
  console.log(
    `Unified BBox : (${unionX0}, ${unionY0}) -> (${unionX1}, ${unionY1}) [${unionW}x${unionH} in ${refW}x${refH}] => ${scaledContentW}x${scaledContentH}px @ scale=${uniformScale.toFixed(4)}, foot-locked at [${Math.round(dstAnchorX)}, ${Math.round(dstAnchorY)}]`
  );
  console.log(
    `VRAM Estimate: ${formatMiB(sheetVramBytes)} decoded RGBA texture (${sheetWidth}x${sheetHeight}x4 B) | ${formatMiB(activeCellsVramBytes)} active frames (${totalFrames}x${cellSize}x${cellSize}x4 B)`
  );
  console.log('');
  console.log(
    'Clip     | Mode     | Frames | FPS | Loop  | Duration | Key Color | Sampled Corner | Clip VRAM'
  );
  console.log(
    '---------+----------+--------+-----+-------+----------+-----------+----------------+----------'
  );
  for (const clip of extractedClips) {
    const clipVram = clip.frameCount * cellSize * cellSize * 4;
    const cornerTag = clip.drifted
      ? `${clip.corner.hex} ⚠️`
      : `${clip.corner.hex} (OK)`;
    console.log(
      `${clip.clipName.padEnd(8)} | ${clip.mode.padEnd(8)} | ${String(clip.frameCount).padStart(6)} | ${String(clip.fps).padStart(3)} | ${String(clip.loop).padEnd(5)} | ${(clip.playbackDurationSec.toFixed(2) + 's').padStart(8)} | ${clip.activeKey.hex.padEnd(9)} | ${cornerTag.padEnd(14)} | ${formatMiB(clipVram).padStart(9)}`
    );
  }
  console.log('');

  return atlasPayload;
}

function main() {
  const args = process.argv.slice(2);
  let outDir;
  const targets = [];

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out-dir' && i + 1 < args.length) {
      outDir = args[i + 1];
      i += 1;
    } else if (args[i] === '--all') {
      const rawRoot = path.join(ROOT_DIR, 'raw_videos');
      if (fs.existsSync(rawRoot)) {
        for (const entry of fs.readdirSync(rawRoot, { withFileTypes: true })) {
          if (entry.isDirectory() && fs.existsSync(path.join(rawRoot, entry.name, 'clips.json'))) {
            targets.push(entry.name);
          }
        }
      }
    } else if (!args[i].startsWith('-')) {
      targets.push(args[i]);
    }
  }

  if (targets.length === 0) {
    console.error('Usage: npm run sprite:build -- <creature_id> [--out-dir <dir>]');
    process.exit(1);
  }

  for (const creatureId of targets) {
    buildCreatureSpriteSheet(creatureId, { outDir });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
