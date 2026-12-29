#!/usr/bin/env node
/**
 * Byte-Level PNG RGBA Verifier, Tight-Cropper, Manifest Generator & Contact Sheet Stitcher
 * Pure Node built-ins only (node:fs, node:zlib, node:path, node:os).
 *
 * Modes:
 *   node tools/verify-assets.mjs --prove-broken   # Self-test mode with synthetic broken + valid PNGs
 *   node tools/verify-assets.mjs                  # Verify & tight-crop all 36 RGBA sprites + 7 backdrops, write manifests & contact sheet
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ALPHA_CROP_THRESHOLD = 16;
const MIN_TRANSPARENT_RATIO = 0.10;
const CROP_MARGIN_PX = 2;

// Precompute IEEE 802.3 CRC32 table for pure-Node PNG encoding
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

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

class AssetValidationError extends Error {
  constructor(code, message, filePath) {
    super(`[${code}] ${filePath}: ${message}`);
    this.name = 'AssetValidationError';
    this.code = code;
    this.filePath = filePath;
  }
}

/**
 * Decode PNG header + optionally full pixel buffer (supports filter types 0..4).
 */
export function decodePng(filePath, { headerOnly = false, requireRgba = false } = {}) {
  if (!fs.existsSync(filePath)) {
    throw new AssetValidationError('ERR_MISSING_FILE', 'File does not exist', filePath);
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size < 33) {
    throw new AssetValidationError('ERR_INVALID_PNG_SIG', 'File is empty or smaller than minimal PNG', filePath);
  }

  const raw = fs.readFileSync(filePath);
  if (!raw.subarray(0, 8).equals(PNG_SIGNATURE)) {
    const isJpeg = raw[0] === 0xff && raw[1] === 0xd8;
    throw new AssetValidationError(
      'ERR_INVALID_PNG_SIG',
      isJpeg ? 'File has JPEG magic bytes (FF D8) instead of PNG signature' : 'Missing 8-byte PNG signature',
      filePath
    );
  }

  // First chunk must be IHDR (bytes 12..15 === 'IHDR', length at 8..11 === 13)
  const firstLen = raw.readUInt32BE(8);
  const firstType = raw.subarray(12, 16).toString('ascii');
  if (firstType !== 'IHDR' || firstLen !== 13) {
    throw new AssetValidationError('ERR_INVALID_IHDR', `Expected 13-byte IHDR chunk first, got ${firstType} (${firstLen})`, filePath);
  }

  const width = raw.readUInt32BE(16);
  const height = raw.readUInt32BE(20);
  const bitDepth = raw[24];
  const colorType = raw[25]; // raw[25] === 6 is 8-bit RGBA
  const compression = raw[26];
  const filterMethod = raw[27];
  const interlace = raw[28];

  if (width <= 0 || height <= 0 || width > 16384 || height > 16384) {
    throw new AssetValidationError('ERR_INVALID_DIMENSIONS', `Invalid PNG dimensions ${width}x${height}`, filePath);
  }

  if (requireRgba) {
    if (colorType !== 6 || bitDepth !== 8) {
      throw new AssetValidationError(
        'ERR_NOT_RGBA_COLOR_TYPE_6',
        `Expected 8-bit RGBA (bitDepth=8, colorType=6 at raw[25]), got bitDepth=${bitDepth}, colorType=${colorType}`,
        filePath
      );
    }
  }

  if (headerOnly) {
    return { width, height, bitDepth, colorType, compression, filterMethod, interlace, byteSize: stat.size };
  }

  if (compression !== 0 || filterMethod !== 0) {
    throw new AssetValidationError(
      'ERR_UNSUPPORTED_PNG_STREAM',
      `Unsupported compression=${compression} or filterMethod=${filterMethod}`,
      filePath
    );
  }
  if (interlace !== 0) {
    throw new AssetValidationError(
      'ERR_INTERLACED_PNG',
      `Interlaced PNG (interlace=${interlace}) not supported; expected standard progressive scanlines`,
      filePath
    );
  }
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new AssetValidationError(
      'ERR_UNSUPPORTED_COLOR_FORMAT',
      `Expected 8-bit colorType 6 (RGBA) or 2 (RGB), got bitDepth=${bitDepth}, colorType=${colorType}`,
      filePath
    );
  }

  // Gather IDAT chunks
  const idatParts = [];
  let offset = 8;
  let sawIend = false;
  while (offset + 8 <= raw.length) {
    const chunkLen = raw.readUInt32BE(offset);
    const chunkType = raw.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkLen;
    if (dataEnd + 4 > raw.length) {
      throw new AssetValidationError('ERR_TRUNCATED_PNG_CHUNK', `Truncated chunk ${chunkType}`, filePath);
    }
    if (chunkType === 'IDAT') {
      idatParts.push(raw.subarray(dataStart, dataEnd));
    } else if (chunkType === 'IEND') {
      sawIend = true;
      break;
    }
    offset = dataEnd + 4;
  }

  if (!sawIend || idatParts.length === 0) {
    throw new AssetValidationError('ERR_CORRUPT_PNG_DATA', 'Missing IDAT or IEND chunk', filePath);
  }

  let decompressed;
  try {
    decompressed = zlib.inflateSync(Buffer.concat(idatParts));
  } catch (err) {
    throw new AssetValidationError('ERR_ZLIB_INFLATE', `Failed to inflate IDAT stream: ${err.message}`, filePath);
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const expectedBytes = height * (1 + stride);
  if (decompressed.length < expectedBytes) {
    throw new AssetValidationError(
      'ERR_SCANLINE_UNDERFLOW',
      `Inflated IDAT length ${decompressed.length} < expected ${expectedBytes}`,
      filePath
    );
  }

  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const srcRowOffset = y * (1 + stride);
    const filterType = decompressed[srcRowOffset];
    const rowIn = srcRowOffset + 1;
    const rowOut = y * stride;
    const prevRowOut = (y - 1) * stride;

    if (filterType === 0) {
      // None
      decompressed.copy(pixels, rowOut, rowIn, rowIn + stride);
    } else if (filterType === 1) {
      // Sub
      for (let x = 0; x < stride; x++) {
        const a = x >= bpp ? pixels[rowOut + x - bpp] : 0;
        pixels[rowOut + x] = (decompressed[rowIn + x] + a) & 0xff;
      }
    } else if (filterType === 2) {
      // Up
      for (let x = 0; x < stride; x++) {
        const b = y > 0 ? pixels[prevRowOut + x] : 0;
        pixels[rowOut + x] = (decompressed[rowIn + x] + b) & 0xff;
      }
    } else if (filterType === 3) {
      // Average
      for (let x = 0; x < stride; x++) {
        const a = x >= bpp ? pixels[rowOut + x - bpp] : 0;
        const b = y > 0 ? pixels[prevRowOut + x] : 0;
        pixels[rowOut + x] = (decompressed[rowIn + x] + ((a + b) >>> 1)) & 0xff;
      }
    } else if (filterType === 4) {
      // Paeth
      for (let x = 0; x < stride; x++) {
        const a = x >= bpp ? pixels[rowOut + x - bpp] : 0;
        const b = y > 0 ? pixels[prevRowOut + x] : 0;
        const c = (y > 0 && x >= bpp) ? pixels[prevRowOut + x - bpp] : 0;
        pixels[rowOut + x] = (decompressed[rowIn + x] + paethPredictor(a, b, c)) & 0xff;
      }
    } else {
      throw new AssetValidationError(
        'ERR_INVALID_SCANLINE_FILTER',
        `Invalid PNG filter type ${filterType} at row ${y}`,
        filePath
      );
    }
  }

  return { width, height, bitDepth, colorType, bpp, pixels, byteSize: stat.size };
}

/**
 * Encode 8-bit RGB (colorType=2) or RGBA (colorType=6) buffer to valid PNG Buffer.
 * Uses PNG Sub/Paeth or None filter (filterType configurable for testing all filters).
 */
export function encodePng(width, height, pixels, { colorType = 6, filterMode = 'paeth' } = {}) {
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  if (pixels.length !== width * height * bpp) {
    throw new Error(`encodePng buffer size mismatch: got ${pixels.length}, expected ${width * height * bpp}`);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bitDepth = 8
  ihdr[9] = colorType; // 6 = RGBA, 2 = RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const rawScanlines = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    const outOffset = y * (1 + stride);
    const rowOffset = y * stride;
    const prevOffset = (y - 1) * stride;

    let fType = 0;
    if (filterMode === 'cycle') {
      fType = y % 5; // Exercise filters 0, 1, 2, 3, 4!
    } else if (filterMode === 'paeth') {
      fType = y === 0 ? 1 : 4;
    }

    rawScanlines[outOffset] = fType;
    const dst = outOffset + 1;

    if (fType === 0) {
      pixels.copy(rawScanlines, dst, rowOffset, rowOffset + stride);
    } else if (fType === 1) {
      for (let x = 0; x < stride; x++) {
        const a = x >= bpp ? pixels[rowOffset + x - bpp] : 0;
        rawScanlines[dst + x] = (pixels[rowOffset + x] - a) & 0xff;
      }
    } else if (fType === 2) {
      for (let x = 0; x < stride; x++) {
        const b = y > 0 ? pixels[prevOffset + x] : 0;
        rawScanlines[dst + x] = (pixels[rowOffset + x] - b) & 0xff;
      }
    } else if (fType === 3) {
      for (let x = 0; x < stride; x++) {
        const a = x >= bpp ? pixels[rowOffset + x - bpp] : 0;
        const b = y > 0 ? pixels[prevOffset + x] : 0;
        rawScanlines[dst + x] = (pixels[rowOffset + x] - ((a + b) >>> 1)) & 0xff;
      }
    } else if (fType === 4) {
      for (let x = 0; x < stride; x++) {
        const a = x >= bpp ? pixels[rowOffset + x - bpp] : 0;
        const b = y > 0 ? pixels[prevOffset + x] : 0;
        const c = (y > 0 && x >= bpp) ? pixels[prevOffset + x - bpp] : 0;
        rawScanlines[dst + x] = (pixels[rowOffset + x] - paethPredictor(a, b, c)) & 0xff;
      }
    }
  }

  const compressed = zlib.deflateSync(rawScanlines, { level: 6 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Decode JPEG header (SOI FF D8 + SOF0/SOF1/SOF2 width & height).
 */
export function decodeJpegHeader(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new AssetValidationError('ERR_MISSING_FILE', 'JPEG file does not exist', filePath);
  }
  const raw = fs.readFileSync(filePath);
  if (raw.length < 24 || raw[0] !== 0xff || raw[1] !== 0xd8) {
    throw new AssetValidationError('ERR_INVALID_JPEG_SIG', 'File does not have JPEG SOI (FF D8) signature', filePath);
  }

  let offset = 2;
  while (offset + 4 < raw.length) {
    if (raw[offset] !== 0xff) {
      offset++;
      continue;
    }
    while (offset < raw.length && raw[offset] === 0xff) offset++;
    if (offset >= raw.length) break;
    const marker = raw[offset++];

    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      continue;
    }
    if (offset + 2 > raw.length) break;
    const segLen = raw.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > raw.length) break;

    // SOF0 (0xC0), SOF1 (0xC1), SOF2 (0xC2)
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      const height = raw.readUInt16BE(offset + 3);
      const width = raw.readUInt16BE(offset + 5);
      return { width, height, byteSize: raw.length };
    }
    offset += segLen;
  }

  throw new AssetValidationError('ERR_INVALID_JPEG_SOF', 'Could not locate SOF width/height in JPEG', filePath);
}

/**
 * Verify a single RGBA sprite or prop, strip faint alpha < 16 haze, tight-crop with 2px margin,
 * and write back atomically if cropped or cleaned.
 */
export function verifyAndTightCropRgbaSprite(filePath, { writeInPlace = true } = {}) {
  const decoded = decodePng(filePath, { headerOnly: false, requireRgba: true });
  const { width, height, pixels } = decoded;
  const totalPixels = width * height;

  // 1. Count raw alpha === 0 ratio & check corners / border perimeter against opaque/checkerboard boxes
  let rawZeroAlpha = 0;
  let faintHazeCount = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const a = pixels[idx + 3];
      if (a === 0) {
        rawZeroAlpha++;
      } else if (a < ALPHA_CROP_THRESHOLD) {
        faintHazeCount++;
      } else {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const rawZeroRatio = rawZeroAlpha / totalPixels;
  if (rawZeroRatio <= MIN_TRANSPARENT_RATIO) {
    throw new AssetValidationError(
      'ERR_INSUFFICIENT_TRANSPARENCY',
      `alpha===0 ratio is ${(rawZeroRatio * 100).toFixed(2)}% (must be > 10.0%)`,
      filePath
    );
  }

  // Check 4 corner pixels & outer 1px border perimeter for solid/checkerboard opaque box
  const corners = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
  ];
  let opaqueCorners = 0;
  for (const [cx, cy] of corners) {
    if (pixels[(cy * width + cx) * 4 + 3] >= ALPHA_CROP_THRESHOLD) {
      opaqueCorners++;
    }
  }

  let borderOpaque = 0;
  let borderTotal = 0;
  for (let x = 0; x < width; x++) {
    borderTotal += 2;
    if (pixels[x * 4 + 3] >= ALPHA_CROP_THRESHOLD) borderOpaque++;
    if (pixels[((height - 1) * width + x) * 4 + 3] >= ALPHA_CROP_THRESHOLD) borderOpaque++;
  }
  for (let y = 1; y < height - 1; y++) {
    borderTotal += 2;
    if (pixels[(y * width) * 4 + 3] >= ALPHA_CROP_THRESHOLD) borderOpaque++;
    if (pixels[(y * width + (width - 1)) * 4 + 3] >= ALPHA_CROP_THRESHOLD) borderOpaque++;
  }
  const borderOpaqueRatio = borderTotal > 0 ? borderOpaque / borderTotal : 0;

  if (opaqueCorners >= 3 || borderOpaqueRatio > 0.50) {
    throw new AssetValidationError(
      'ERR_OPAQUE_CORNER_BOX',
      `Detected opaque background/checkerboard box (${opaqueCorners}/4 opaque corners, ${(borderOpaqueRatio * 100).toFixed(1)}% opaque perimeter)`,
      filePath
    );
  }

  if (maxX < minX || maxY < minY) {
    throw new AssetValidationError(
      'ERR_EMPTY_SPRITE',
      `No visible pixels with alpha >= ${ALPHA_CROP_THRESHOLD}`,
      filePath
    );
  }

  // 2. Compute tight-crop dimensions with 2px transparent margin
  const contentW = maxX - minX + 1;
  const contentH = maxY - minY + 1;
  const padTop = CROP_MARGIN_PX;
  const padBottom = CROP_MARGIN_PX;
  let padLeft = CROP_MARGIN_PX;
  let padRight = CROP_MARGIN_PX;

  // Count opaque pixels (>= 16) inside content bounding box so we guarantee idempotency (>10% alpha===0 even for boxy pillars)
  let solidCount = 0;
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      if (pixels[(y * width + x) * 4 + 3] >= ALPHA_CROP_THRESHOLD) {
        solidCount++;
      }
    }
  }

  let cropW = contentW + padLeft + padRight;
  const cropH = contentH + padTop + padBottom;
  let croppedZeroAlpha = cropW * cropH - solidCount;

  // Preserve >= 12% transparent pixels after crop so subsequent runs of verify-assets.mjs stay 100% idempotent
  if (croppedZeroAlpha / (cropW * cropH) <= 0.115) {
    const minTotalPixels = Math.ceil(solidCount / (1 - 0.125));
    const neededW = Math.ceil(minTotalPixels / cropH);
    if (neededW > cropW) {
      const extraEach = Math.ceil((neededW - cropW) / 2);
      padLeft += extraEach;
      padRight += extraEach;
      cropW = contentW + padLeft + padRight;
      croppedZeroAlpha = cropW * cropH - solidCount;
    }
  }

  const alreadyCropped =
    width === cropW &&
    height === cropH &&
    minX === padLeft &&
    minY === padTop &&
    faintHazeCount === 0;

  const croppedPixels = Buffer.alloc(cropW * cropH * 4, 0);
  for (let sy = minY; sy <= maxY; sy++) {
    const dy = padTop + (sy - minY);
    for (let sx = minX; sx <= maxX; sx++) {
      const srcIdx = (sy * width + sx) * 4;
      const a = pixels[srcIdx + 3];
      if (a >= ALPHA_CROP_THRESHOLD) {
        const dstIdx = (dy * cropW + (padLeft + (sx - minX))) * 4;
        croppedPixels[dstIdx] = pixels[srcIdx];
        croppedPixels[dstIdx + 1] = pixels[srcIdx + 1];
        croppedPixels[dstIdx + 2] = pixels[srcIdx + 2];
        croppedPixels[dstIdx + 3] = a;
      }
    }
  }

  if (writeInPlace && !alreadyCropped) {
    const encoded = encodePng(cropW, cropH, croppedPixels, { colorType: 6, filterMode: 'paeth' });
    const tmpPath = `${filePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmpPath, encoded);
    fs.renameSync(tmpPath, filePath);
  }

  const bottomOpaqueRow = padTop + contentH - 1;
  const footYRatio = Number(((bottomOpaqueRow + 1) / cropH).toFixed(4));
  const transparentRatio = Number((croppedZeroAlpha / (cropW * cropH)).toFixed(4));

  return {
    width: cropW,
    height: cropH,
    originalWidth: width,
    originalHeight: height,
    transparentRatio,
    rawTransparentRatio: Number(rawZeroRatio.toFixed(4)),
    footYRatio,
    strippedHazePixels: faintHazeCount,
    wasCropped: !alreadyCropped,
    pixels: croppedPixels,
  };
}

// ============================================================================
// EXPECTED ASSET REGISTRY (36 RGBA Sprites/Props + 7 Backdrops = 43 Total)
// ============================================================================

const HERO_FILES = [
  { relPath: 'heroes/warden_idle.png', label: 'warden_idle', facing: 'R' },
  { relPath: 'heroes/warden_walk_1.png', label: 'warden_walk_1', facing: 'R' },
  { relPath: 'heroes/warden_walk_2.png', label: 'warden_walk_2', facing: 'R' },
];

const CREATURE_SPECIES = [
  { id: 'agnipakhi', facing: 'R' },
  { id: 'jalshishu', facing: 'R' },
  { id: 'baghshabok', facing: 'R' },
  { id: 'jonakipoka', facing: 'L' },
  { id: 'pankakachhop', facing: 'L' },
  { id: 'nishichhaya', facing: 'L' },
  { id: 'kalkumbhir', facing: 'L' },
];

const CREATURE_POSES = ['idle', 'attack', 'hit', 'faint'];

const PROP_FILES = [
  { relPath: 'world/prop_lantern.png', label: 'prop_lantern', facing: '-' },
  { relPath: 'world/prop_terracotta_pillar.png', label: 'prop_pillar', facing: '-' },
  { relPath: 'world/prop_clay_pot.png', label: 'prop_clay_pot', facing: '-' },
  { relPath: 'world/prop_tall_reeds.png', label: 'prop_tall_reeds', facing: '-' },
  { relPath: 'world/prop_ward_stone.png', label: 'prop_ward_stone', facing: '-' },
];

const EXPECTED_RGBA_SPRITES = [
  ...HERO_FILES,
  ...CREATURE_SPECIES.flatMap((sp) =>
    CREATURE_POSES.map((pose) => ({
      relPath: `creatures/${sp.id}_${pose}.png`,
      label: `${sp.id}_${pose}`,
      facing: sp.facing,
    }))
  ),
  ...PROP_FILES,
];

const EXPECTED_BACKDROPS = [
  { relPath: 'world/world_map_board.jpg', format: 'jpeg' },
  { relPath: 'creatures/creature_battle_board.jpg', format: 'jpeg' },
  { relPath: 'world/ow_taltoli_ghat.png', format: 'png' },
  { relPath: 'world/ow_banshbon_trail.png', format: 'png' },
  { relPath: 'world/ow_lal_mati_shrine.png', format: 'png' },
  { relPath: 'world/arena_river_trail.png', format: 'png' },
  { relPath: 'world/arena_terracotta_shrine.png', format: 'png' },
];

// ============================================================================
// PURE-NODE 5x7 BITMAP FONT & CONTACT SHEET RENDERER
// ============================================================================

const FONT_5X7 = {
  ' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
  '-': [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  '_': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1f],
  '.': [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c],
  ':': [0x00, 0x0c, 0x0c, 0x00, 0x0c, 0x0c, 0x00],
  '%': [0x19, 0x19, 0x02, 0x04, 0x08, 0x13, 0x13],
  '[': [0x0e, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0e],
  ']': [0x0e, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0e],
  '/': [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
  '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  '2': [0x0e, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1f],
  '3': [0x1f, 0x02, 0x04, 0x06, 0x01, 0x11, 0x0e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  'A': [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  'B': [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  'C': [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  'D': [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c],
  'E': [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  'F': [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  'G': [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  'H': [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  'I': [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  'J': [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0c],
  'K': [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  'L': [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  'M': [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  'N': [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  'O': [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  'P': [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  'Q': [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  'R': [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  'S': [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  'T': [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  'U': [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  'V': [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  'W': [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  'X': [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  'Y': [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  'Z': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
};

function setPixelRgb(buf, sheetW, sheetH, x, y, r, g, b) {
  if (x < 0 || y < 0 || x >= sheetW || y >= sheetH) return;
  const idx = (y * sheetW + x) * 4;
  buf[idx] = r;
  buf[idx + 1] = g;
  buf[idx + 2] = b;
  buf[idx + 3] = 255;
}

function fillRect(buf, sheetW, sheetH, rx, ry, rw, rh, r, g, b) {
  const x0 = Math.max(0, rx);
  const y0 = Math.max(0, ry);
  const x1 = Math.min(sheetW, rx + rw);
  const y1 = Math.min(sheetH, ry + rh);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * sheetW + x) * 4;
      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = 255;
    }
  }
}

function drawText(buf, sheetW, sheetH, text, startX, startY, [r, g, b], scale = 1) {
  const upper = text.toUpperCase();
  let cursorX = startX;
  for (let i = 0; i < upper.length; i++) {
    const glyph = FONT_5X7[upper[i]] || FONT_5X7[' '];
    for (let row = 0; row < 7; row++) {
      const bits = glyph[row];
      for (let col = 0; col < 5; col++) {
        if (bits & (1 << (4 - col))) {
          for (let sy = 0; sy < scale; sy++) {
            for (let sx = 0; sx < scale; sx++) {
              setPixelRgb(buf, sheetW, sheetH, cursorX + col * scale + sx, startY + row * scale + sy, r, g, b);
            }
          }
        }
      }
    }
    cursorX += 6 * scale;
  }
}

/**
 * Area-averaged RGBA blit onto contact sheet buffer for crisp downsampled dark-ink outlines.
 */
function blitRgbaScaled(sheetBuf, sheetW, sheetH, srcBuf, srcW, srcH, dstX, dstY, dstW, dstH) {
  for (let dy = 0; dy < dstH; dy++) {
    const sy0 = (dy * srcH) / dstH;
    const sy1 = ((dy + 1) * srcH) / dstH;
    const iy0 = Math.floor(sy0);
    const iy1 = Math.min(srcH - 1, Math.floor(sy1));

    for (let dx = 0; dx < dstW; dx++) {
      const sx0 = (dx * srcW) / dstW;
      const sx1 = ((dx + 1) * srcW) / dstW;
      const ix0 = Math.floor(sx0);
      const ix1 = Math.min(srcW - 1, Math.floor(sx1));

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumA = 0;
      let count = 0;

      for (let sy = iy0; sy <= iy1; sy++) {
        for (let sx = ix0; sx <= ix1; sx++) {
          const sIdx = (sy * srcW + sx) * 4;
          const sa = srcBuf[sIdx + 3] / 255;
          sumR += srcBuf[sIdx] * sa;
          sumG += srcBuf[sIdx + 1] * sa;
          sumB += srcBuf[sIdx + 2] * sa;
          sumA += sa;
          count++;
        }
      }

      if (count > 0 && sumA > 0) {
        const outA = Math.min(1, sumA / count);
        const pmR = sumR / count;
        const pmG = sumG / count;
        const pmB = sumB / count;

        const tx = dstX + dx;
        const ty = dstY + dy;
        if (tx >= 0 && ty >= 0 && tx < sheetW && ty < sheetH) {
          const dIdx = (ty * sheetW + tx) * 4;
          const invA = 1 - outA;
          sheetBuf[dIdx] = Math.min(255, Math.round(pmR + sheetBuf[dIdx] * invA));
          sheetBuf[dIdx + 1] = Math.min(255, Math.round(pmG + sheetBuf[dIdx + 1] * invA));
          sheetBuf[dIdx + 2] = Math.min(255, Math.round(pmB + sheetBuf[dIdx + 2] * invA));
          sheetBuf[dIdx + 3] = 255;
        }
      }
    }
  }
}

export function renderSpriteContactSheet(spriteRecords, outputPath) {
  const cols = 6;
  const rows = Math.ceil(spriteRecords.length / cols); // 36 / 6 = 6 rows
  const cellW = 240;
  const cellH = 244;
  const headerH = 44;
  const sheetW = cols * cellW;
  const sheetH = headerH + rows * cellH;

  const sheetBuf = Buffer.alloc(sheetW * sheetH * 4, 255);
  // Deep slate frame background
  fillRect(sheetBuf, sheetW, sheetH, 0, 0, sheetW, sheetH, 32, 39, 48);

  // Header banner
  fillRect(sheetBuf, sheetW, sheetH, 0, 0, sheetW, headerH - 2, 24, 30, 38);
  drawText(
    sheetBuf,
    sheetW,
    sheetH,
    `PRANBHOOMI RGBA SPRITE CONTACT SHEET - ${spriteRecords.length} VERIFIED TIGHT-CROPPED ASSETS`,
    16,
    14,
    [244, 206, 132],
    2
  );

  for (let i = 0; i < spriteRecords.length; i++) {
    const rec = spriteRecords[i];
    const col = i % cols;
    const row = Math.floor(i / cols);
    const cx = col * cellW;
    const cy = headerH + row * cellH;

    // Cell border & inner mid-tone contrasting slate checkerboard (exposes both white halos AND dark ink edges)
    fillRect(sheetBuf, sheetW, sheetH, cx + 3, cy + 3, cellW - 6, cellH - 6, 45, 55, 67);
    const padX = cx + 8;
    const padY = cy + 20;
    const boxW = cellW - 16;
    const boxH = cellH - 44;

    const tile = 16;
    for (let ty = 0; ty < boxH; ty += tile) {
      for (let tx = 0; tx < boxW; tx += tile) {
        const even = ((tx / tile + ty / tile) & 1) === 0;
        const c = even ? [72, 85, 100] : [60, 72, 86];
        fillRect(
          sheetBuf,
          sheetW,
          sheetH,
          padX + tx,
          padY + ty,
          Math.min(tile, boxW - tx),
          Math.min(tile, boxH - ty),
          c[0],
          c[1],
          c[2]
        );
      }
    }

    // Fit tight-cropped sprite inside box preserving exact 1:1 aspect ratio
    const maxDrawW = boxW - 12;
    const maxDrawH = boxH - 12;
    const scale = Math.min(1, maxDrawW / rec.width, maxDrawH / rec.height);
    const drawW = Math.max(1, Math.round(rec.width * scale));
    const drawH = Math.max(1, Math.round(rec.height * scale));
    const drawX = padX + Math.floor((boxW - drawW) / 2);
    const drawY = padY + Math.floor((boxH - drawH) / 2);

    blitRgbaScaled(sheetBuf, sheetW, sheetH, rec.pixels, rec.width, rec.height, drawX, drawY, drawW, drawH);

    // Draw green dashed baseline at footYRatio to verify grounded foot anchor
    const footLineY = drawY + Math.min(drawH - 1, Math.round(rec.footYRatio * drawH));
    for (let lx = drawX - 4; lx < drawX + drawW + 4; lx++) {
      if ((lx & 3) < 2) {
        setPixelRgb(sheetBuf, sheetW, sheetH, lx, footLineY, 64, 232, 145);
      }
    }

    // Top label: sprite name + canonical facing tag [R] / [L]
    const tagColor = rec.facing === 'R' ? [125, 230, 255] : rec.facing === 'L' ? [255, 185, 120] : [205, 215, 225];
    const titleStr = `${rec.label.slice(0, 20)} [${rec.facing}]`;
    drawText(sheetBuf, sheetW, sheetH, titleStr, cx + 8, cy + 8, tagColor, 1);

    // Bottom metrics label: WxH, alpha==0%, footYRatio
    const metricStr = `${rec.width}X${rec.height} A0:${Math.round(rec.transparentRatio * 100)}% FY:${rec.footYRatio.toFixed(2)}`;
    drawText(sheetBuf, sheetW, sheetH, metricStr, cx + 8, cy + cellH - 17, [225, 232, 240], 1);
  }

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const pngOut = encodePng(sheetW, sheetH, sheetBuf, { colorType: 6, filterMode: 'paeth' });
  fs.writeFileSync(outputPath, pngOut);
  return { width: sheetW, height: sheetH, byteSize: pngOut.length };
}

// ============================================================================
// --prove-broken SELF-TEST SUITE
// ============================================================================

function runProveBrokenSelfTest() {
  console.log('Running tools/verify-assets.mjs --prove-broken self-test...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pranbhoomi-verify-assets-'));

  try {
    // (a) Broken Case 1: color_type = 2 (RGB without alpha)
    const rgbPath = path.join(tmpDir, 'broken_rgb_colortype2.png');
    const rgbBuf = Buffer.alloc(32 * 32 * 3, 180);
    fs.writeFileSync(rgbPath, encodePng(32, 32, rgbBuf, { colorType: 2, filterMode: 'paeth' }));

    // (b) Broken Case 2: opaque color_type = 6 RGBA where all pixels have alpha = 255 (alpha==0 is 0% <= 10%)
    const opaqueRgbaPath = path.join(tmpDir, 'broken_opaque_rgba.png');
    const opaqueBuf = Buffer.alloc(32 * 32 * 4, 255);
    fs.writeFileSync(opaqueRgbaPath, encodePng(32, 32, opaqueBuf, { colorType: 6, filterMode: 'cycle' }));

    // (c) Broken Case 3: missing file path
    const missingPath = path.join(tmpDir, 'does_not_exist_sprite.png');

    // (d) Broken Case 4 (bonus): color_type = 6 with 25% center transparency > 10% BUT opaque checkerboard/solid corners
    const cornerBoxPath = path.join(tmpDir, 'broken_corner_box.png');
    const cornerBuf = Buffer.alloc(40 * 40 * 4, 255);
    for (let y = 10; y < 30; y++) {
      for (let x = 10; x < 30; x++) {
        cornerBuf[(y * 40 + x) * 4 + 3] = 0; // 400 / 1600 = 25% transparent inside, opaque outer frame
      }
    }
    fs.writeFileSync(cornerBoxPath, encodePng(40, 40, cornerBuf, { colorType: 6, filterMode: 'cycle' }));

    // (e) Valid Control RGBA PNG: color_type = 6, alpha == 0 > 10%, interior opaque pixels (10..29, 12..35)
    //     plus faint alpha = 3 edge haze around it, encoded using all 5 PNG scanline filters (0..4)
    const validPath = path.join(tmpDir, 'valid_control_sprite.png');
    const vw = 64;
    const vh = 64;
    const validBuf = Buffer.alloc(vw * vh * 4, 0);
    // Faint alpha = 3 edge haze ring (8..32, 8..38)
    for (let y = 8; y <= 38; y++) {
      for (let x = 8; x <= 32; x++) {
        const idx = (y * vw + x) * 4;
        validBuf[idx] = 255;
        validBuf[idx + 1] = 255;
        validBuf[idx + 2] = 255;
        validBuf[idx + 3] = 3;
      }
    }
    // Crisp interior character block: x in [12..27] (16px wide), y in [14..33] (20px tall)
    for (let y = 14; y <= 33; y++) {
      for (let x = 12; x <= 27; x++) {
        const idx = (y * vw + x) * 4;
        validBuf[idx] = 212;
        validBuf[idx + 1] = 96;
        validBuf[idx + 2] = 48;
        validBuf[idx + 3] = 255;
      }
    }
    fs.writeFileSync(validPath, encodePng(vw, vh, validBuf, { colorType: 6, filterMode: 'cycle' }));

    // Verify all broken cases are REJECTED with distinct error codes
    const brokenCases = [
      { label: 'RGB color_type=2', path: rgbPath, expectedCode: 'ERR_NOT_RGBA_COLOR_TYPE_6' },
      { label: 'Opaque RGBA alpha=255', path: opaqueRgbaPath, expectedCode: 'ERR_INSUFFICIENT_TRANSPARENCY' },
      { label: 'Missing file path', path: missingPath, expectedCode: 'ERR_MISSING_FILE' },
      { label: 'Opaque corner box frame', path: cornerBoxPath, expectedCode: 'ERR_OPAQUE_CORNER_BOX' },
    ];

    const seenCodes = new Set();
    for (const tc of brokenCases) {
      let caught = null;
      try {
        verifyAndTightCropRgbaSprite(tc.path, { writeInPlace: true });
      } catch (err) {
        caught = err;
      }
      if (!caught || !(caught instanceof AssetValidationError)) {
        throw new Error(`Self-test FAILED: Expected ${tc.label} to be rejected, but it passed!`);
      }
      if (caught.code !== tc.expectedCode) {
        throw new Error(`Self-test FAILED for ${tc.label}: expected code ${tc.expectedCode}, got ${caught.code}`);
      }
      seenCodes.add(caught.code);
      console.log(`  [PASS] Rejected ${tc.label} -> ${caught.code}`);
    }

    if (seenCodes.size !== brokenCases.length) {
      throw new Error('Self-test FAILED: Broken test cases did not produce distinct error codes');
    }

    // Verify valid control is ACCEPTED, alpha=3 haze is stripped, and tight-cropped on alpha >= 16 + 2px margin
    const res = verifyAndTightCropRgbaSprite(validPath, { writeInPlace: true });
    const expectedW = 16 + CROP_MARGIN_PX * 2; // 20
    const expectedH = 20 + CROP_MARGIN_PX * 2; // 24
    if (res.width !== expectedW || res.height !== expectedH) {
      throw new Error(
        `Self-test FAILED: Valid control tight-crop expected ${expectedW}x${expectedH}, got ${res.width}x${res.height}`
      );
    }
    if (res.strippedHazePixels === 0) {
      throw new Error('Self-test FAILED: Expected faint alpha=3 haze pixels to be detected and stripped');
    }

    // Re-decode the written file to verify zero alpha=1..15 haze remains and second pass is idempotent
    const redecoded = decodePng(validPath, { requireRgba: true });
    for (let i = 3; i < redecoded.pixels.length; i += 4) {
      const a = redecoded.pixels[i];
      if (a > 0 && a < ALPHA_CROP_THRESHOLD) {
        throw new Error(`Self-test FAILED: Residual faint haze alpha=${a} remained after tight-crop!`);
      }
    }
    const secondPass = verifyAndTightCropRgbaSprite(validPath, { writeInPlace: true });
    if (secondPass.wasCropped) {
      throw new Error('Self-test FAILED: Second pass on tight-cropped control was not idempotent!');
    }

    console.log(
      `  [PASS] Accepted & tight-cropped valid control (${vw}x${vh} -> ${res.width}x${res.height}, stripped ${res.strippedHazePixels} alpha=3 haze px, footYRatio=${res.footYRatio})`
    );
    console.log('PROVE-BROKEN SELF-TEST PASSED 100%!');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// ============================================================================
// REAL ASSET VERIFICATION, TIGHT-CROP, MANIFEST & CONTACT SHEET PIPELINE
// ============================================================================

function runFullAssetVerification({ dryRun = false, allowPending = false } = {}) {
  const assetsRoot = path.join(ROOT_DIR, 'public', 'assets');
  const corruptErrors = [];
  const missingErrors = [];
  const pendingQuota = [];
  const manifestAssets = {};
  const manifestSprites = {};
  const manifestBackdrops = {};
  const contactSheetRecords = [];

  const modeTags = [
    dryRun ? 'DRY-RUN READ-ONLY' : null,
    allowPending ? 'ALLOW-PENDING-QUOTA' : 'STRICT-ALL-43',
  ].filter(Boolean);

  console.log(
    `Verifying 36 RGBA sprites/props & 7 backdrops under ${assetsRoot} [${modeTags.join(', ')}]...`
  );

  // 1. Verify & tight-crop all 36 RGBA sprites & props
  for (const item of EXPECTED_RGBA_SPRITES) {
    const absPath = path.join(assetsRoot, item.relPath);
    const webPath = `./assets/${item.relPath}`;
    try {
      const res = verifyAndTightCropRgbaSprite(absPath, { writeInPlace: !dryRun });
      const entry = {
        path: webPath,
        kind: item.relPath.startsWith('world/prop_') ? 'prop' : item.relPath.startsWith('heroes/') ? 'hero' : 'creature',
        format: 'png-rgba',
        width: res.width,
        height: res.height,
        transparentRatio: res.transparentRatio,
        footYRatio: res.footYRatio,
        canonicalFacing: item.facing === 'R' ? 'right' : item.facing === 'L' ? 'left' : 'none',
      };
      manifestAssets[webPath] = entry;
      manifestSprites[webPath] = entry;
      contactSheetRecords.push({
        ...entry,
        label: item.label,
        facing: item.facing,
        pixels: res.pixels,
      });

      const cropTag = res.wasCropped
        ? `cropped ${res.originalWidth}x${res.originalHeight} -> ${res.width}x${res.height}`
        : `clean ${res.width}x${res.height}`;
      console.log(
        `  [OK RGBA] ${webPath.padEnd(46)} ${cropTag.padEnd(28)} a0=${(res.transparentRatio * 100).toFixed(1)}% footY=${res.footYRatio}`
      );
    } catch (err) {
      if (err instanceof AssetValidationError && err.code === 'ERR_MISSING_FILE') {
        pendingQuota.push(webPath);
        missingErrors.push(err);
        console.log(`  [PEND]    ${webPath.padEnd(46)} (missing / pending NB3 quota)`);
      } else {
        corruptErrors.push(err);
        console.error(`  [CORRUPT] ${webPath}: ${err.message}`);
      }
    }
  }

  // 2. Verify all 7 backdrops (2 JPEGs + 5 PNGs)
  for (const bd of EXPECTED_BACKDROPS) {
    const absPath = path.join(assetsRoot, bd.relPath);
    const webPath = `./assets/${bd.relPath}`;
    try {
      let info;
      if (bd.format === 'jpeg') {
        info = decodeJpegHeader(absPath);
      } else {
        info = decodePng(absPath, { headerOnly: true, requireRgba: false });
      }
      const entry = {
        path: webPath,
        kind: 'backdrop',
        format: bd.format === 'jpeg' ? 'jpeg' : `png-ct${info.colorType}`,
        width: info.width,
        height: info.height,
        footYRatio: 1.0,
      };
      manifestAssets[webPath] = entry;
      manifestBackdrops[webPath] = entry;
      console.log(`  [OK BGD]  ${webPath.padEnd(46)} ${info.width}x${info.height} (${entry.format})`);
    } catch (err) {
      if (err instanceof AssetValidationError && err.code === 'ERR_MISSING_FILE') {
        pendingQuota.push(webPath);
        missingErrors.push(err);
        console.log(`  [PEND]    ${webPath.padEnd(46)} (missing / pending NB3 quota)`);
      } else {
        corruptErrors.push(err);
        console.error(`  [CORRUPT] ${webPath}: ${err.message}`);
      }
    }
  }

  // Render contact sheet for all verified NB3 RGBA sprites currently present on disk
  if (contactSheetRecords.length > 0 && !dryRun) {
    const sheetPath = path.join(ROOT_DIR, 'artifacts', 'sprite_contact_sheet.png');
    const sheetInfo = renderSpriteContactSheet(contactSheetRecords, sheetPath);
    console.log(
      `\nGenerated 1:1 visual sprite contact sheet (${contactSheetRecords.length} NB3 RGBA sprites): ${sheetPath} (${sheetInfo.width}x${sheetInfo.height})`
    );
  }

  // Always write manifest when zero present files are corrupt (so Vite & assetLoader know exact present vs pendingQuota paths)
  if (corruptErrors.length === 0 && !dryRun) {
    const manifestPayload = {
      generatedAt: new Date().toISOString(),
      generator: 'tools/verify-assets.mjs',
      totalExpectedAssets: EXPECTED_RGBA_SPRITES.length + EXPECTED_BACKDROPS.length,
      totalAssets: Object.keys(manifestAssets).length,
      totalRgbaSprites: Object.keys(manifestSprites).length,
      totalBackdrops: Object.keys(manifestBackdrops).length,
      pendingQuotaCount: pendingQuota.length,
      pendingQuota,
      assets: manifestAssets,
      sprites: manifestSprites,
      backdrops: manifestBackdrops,
    };

    const publicManifestPath = path.join(assetsRoot, 'manifest.json');
    const rootManifestPath = path.join(ROOT_DIR, 'manifest.json');
    const jsonText = JSON.stringify(manifestPayload, null, 2) + '\n';

    fs.mkdirSync(path.dirname(publicManifestPath), { recursive: true });
    fs.writeFileSync(publicManifestPath, jsonText, 'utf8');
    fs.writeFileSync(rootManifestPath, jsonText, 'utf8');

    console.log(
      `Wrote verified manifest (${manifestPayload.totalRgbaSprites} RGBA sprites + ${manifestPayload.totalBackdrops} backdrops, ${pendingQuota.length} pendingQuota):`
    );
    console.log(`  - ${publicManifestPath}`);
    console.log(`  - ${rootManifestPath}`);
  }

  if (corruptErrors.length > 0) {
    console.error(`\nAsset verification FAILED with ${corruptErrors.length} corrupt asset error(s):`);
    for (const e of corruptErrors) {
      console.error(`  - ${e.message}`);
    }
    process.exit(1);
  }

  if (missingErrors.length > 0 && !allowPending) {
    console.error(
      `\nStrict asset gate FAILED: ${missingErrors.length} of ${EXPECTED_RGBA_SPRITES.length + EXPECTED_BACKDROPS.length} expected NB3 assets are pending quota (re-run with --allow-pending to allow partial NB3 manifest).`
    );
    process.exit(1);
  }

  if (dryRun) {
    console.log('\nDry-run complete (no files modified).');
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  if (process.argv.includes('--prove-broken')) {
    runProveBrokenSelfTest();
  } else {
    runFullAssetVerification({
      dryRun: process.argv.includes('--dry-run'),
      allowPending: process.argv.includes('--allow-pending'),
    });
  }
}
