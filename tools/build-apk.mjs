#!/usr/bin/env node
// Deterministic Android APK Packager for Pranbhoomi: Echoes of the Black Monsoon (v0.1.0)
// Bundles Vite dist/ into assets/www/, synthesizes mipmap launcher icons from Agnipakhi NB3 sprite,
// compiles MainActivity.java -> classes.dex, aligns with zipalign, and signs V1+V2+V3 via apksigner.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = process.cwd();
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const DIST_DIR = path.join(ROOT, 'dist');
const ANDROID_DIR = path.join(ROOT, 'android');
const ARTIFACTS_DIR = path.join(ROOT, 'artifacts');
const OUTPUT_APK = path.join(ARTIFACTS_DIR, `pranbhoomi-v${PKG.version}-landscape.apk`);

const SDK_ROOT = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || '/opt/android-sdk';
const BUILD_TOOLS = path.join(SDK_ROOT, 'build-tools', '35.0.0');
const PLATFORM_JAR = path.join(SDK_ROOT, 'platforms', 'android-35', 'android.jar');

const AAPT2 = path.join(BUILD_TOOLS, 'aapt2');
const D8 = path.join(BUILD_TOOLS, 'd8');
const ZIPALIGN = path.join(BUILD_TOOLS, 'zipalign');
const APKSIGNER = path.join(BUILD_TOOLS, 'apksigner');

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    stdio: 'pipe',
    encoding: 'utf8',
    ...opts,
  });
}

function generateLauncherIcons(resDir) {
  const iconSource = path.join(ROOT, 'public', 'assets', 'creatures', 'agnipakhi_idle.png');
  const pyScript = `
import os, sys
from PIL import Image, ImageDraw

src_path, res_dir = sys.argv[1], sys.argv[2]
src = Image.open(src_path).convert('RGBA')

densities = [
    ('mipmap-mdpi', 48),
    ('mipmap-hdpi', 72),
    ('mipmap-xhdpi', 96),
    ('mipmap-xxhdpi', 144),
    ('mipmap-xxxhdpi', 192),
]

for folder, size in densities:
    out_dir = os.path.join(res_dir, folder)
    os.makedirs(out_dir, exist_ok=True)

    for is_round in (False, True):
        canvas = Image.new('RGBA', (size, size), (0, 0, 0, 0))
        draw = ImageDraw.Draw(canvas)
        pad = max(1, size // 24)
        if is_round:
            draw.ellipse([pad, pad, size - pad - 1, size - pad - 1], fill=(94, 34, 22, 255), outline=(222, 176, 87, 255), width=max(2, size // 18))
        else:
            r = max(8, size // 5)
            draw.rounded_rectangle([pad, pad, size - pad - 1, size - pad - 1], radius=r, fill=(94, 34, 22, 255), outline=(222, 176, 87, 255), width=max(2, size // 18))

        inner_pad = int(size * 0.13)
        avail = size - inner_pad * 2
        scale = min(avail / src.width, avail / src.height)
        nw, nh = max(1, int(src.width * scale)), max(1, int(src.height * scale))
        sprite = src.resize((nw, nh), Image.Resampling.LANCZOS)
        ox = (size - nw) // 2
        oy = (size - nh) // 2
        canvas.alpha_composite(sprite, (ox, oy))

        fname = 'ic_launcher_round.png' if is_round else 'ic_launcher.png'
        canvas.save(os.path.join(out_dir, fname), format='PNG')
`;
  run('python3', ['-c', pyScript, iconSource, resDir]);
}

function ensureSigningKeystore() {
  const keystoreDir = path.join(os.homedir(), '.android');
  fs.mkdirSync(keystoreDir, { recursive: true });
  const keystorePath =
    process.env.ANDROID_KEYSTORE_PATH || path.join(keystoreDir, 'pranbhoomi-release.p12');
  const alias = 'pranbhoomi';
  const pass = 'pranbhoomi2026';

  if (!fs.existsSync(keystorePath)) {
    console.log('Generating Android V1+V2+V3 PKCS12 signing keystore outside repository...');
    run('keytool', [
      '-genkeypair',
      '-v',
      '-storetype',
      'PKCS12',
      '-keystore',
      keystorePath,
      '-alias',
      alias,
      '-keyalg',
      'RSA',
      '-keysize',
      '2048',
      '-validity',
      '10000',
      '-storepass',
      pass,
      '-keypass',
      pass,
      '-dname',
      'CN=Pranbhoomi Meghbhoomi Studio, OU=GameDev, O=Pranbhoomi, L=Dhaka, S=Dhaka, C=BD',
    ]);
  }

  return { keystorePath, alias, pass };
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

function main() {
  if (!fs.existsSync( path.join(DIST_DIR, 'index.html') )) {
    throw new Error('Missing dist/index.html — run `npm run build` before `node tools/build-apk.mjs`.');
  }

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pranbhoomi-apk-'));
  try {
    console.log('1. Preparing Android resources, launcher mipmaps, and bundled Vite dist/...');
    const resStage = path.join(stageDir, 'res');
    copyDirRecursive(path.join(ANDROID_DIR, 'res'), resStage);
    generateLauncherIcons(resStage);

    const assetsStage = path.join(stageDir, 'assets');
    const wwwStage = path.join(assetsStage, 'www');
    copyDirRecursive(DIST_DIR, wwwStage);

    console.log('2. Compiling resources with aapt2...');
    const compiledResZip = path.join(stageDir, 'compiled_res.zip');
    run(AAPT2, ['compile', '--dir', resStage, '-o', compiledResZip]);

    const unalignedApk = path.join(stageDir, 'unaligned.apk');
    const genJavaDir = path.join(stageDir, 'gen');
    fs.mkdirSync(genJavaDir, { recursive: true });

    run(AAPT2, [
      'link',
      '-o',
      unalignedApk,
      '--manifest',
      path.join(ANDROID_DIR, 'AndroidManifest.xml'),
      '-I',
      PLATFORM_JAR,
      '-A',
      assetsStage,
      '--java',
      genJavaDir,
      '--auto-add-overlay',
      '-0',
      '.png',
      '-0',
      '.jpg',
      compiledResZip,
    ]);

    console.log('3. Compiling MainActivity.java (Java 11 bytecode) & dexing with d8...');
    const classesDir = path.join(stageDir, 'classes');
    fs.mkdirSync(classesDir, { recursive: true });

    const rJava = path.join(genJavaDir, 'com', 'pranbhoomi', 'monsoon', 'R.java');
    const mainJava = path.join(
      ANDROID_DIR,
      'src',
      'com',
      'pranbhoomi',
      'monsoon',
      'MainActivity.java'
    );

    run('javac', [
      '--release',
      '11',
      '-encoding',
      'UTF-8',
      '-cp',
      PLATFORM_JAR,
      '-d',
      classesDir,
      rJava,
      mainJava,
    ]);

    const classFiles = [];
    const collectClasses = (dir) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) collectClasses(full);
        else if (ent.name.endsWith('.class')) classFiles.push(full);
      }
    };
    collectClasses(classesDir);

    const dexDir = path.join(stageDir, 'dex');
    fs.mkdirSync(dexDir, { recursive: true });
    run(D8, ['--min-api', '24', '--lib', PLATFORM_JAR, '--output', dexDir, ...classFiles]);

    // Inject classes.dex into root of unaligned.apk via Python zipfile
    run('python3', [
      '-c',
      `import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'a', compression=zipfile.ZIP_DEFLATED) as zf:
    zf.write(sys.argv[2], arcname='classes.dex')`,
      unalignedApk,
      path.join(dexDir, 'classes.dex'),
    ]);

    console.log('4. Aligning (4-byte page alignment) and signing APK (V1 + V2 + V3)...');
    const alignedApk = path.join(stageDir, 'aligned.apk');
    run(ZIPALIGN, ['-f', '-p', '4', unalignedApk, alignedApk]);

    fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
    const { keystorePath, alias, pass } = ensureSigningKeystore();

    run(APKSIGNER, [
      'sign',
      '--ks',
      keystorePath,
      '--ks-key-alias',
      alias,
      '--ks-pass',
      `pass:${pass}`,
      '--key-pass',
      `pass:${pass}`,
      '--v1-signing-enabled',
      'true',
      '--v2-signing-enabled',
      'true',
      '--v3-signing-enabled',
      'true',
      '--out',
      OUTPUT_APK,
      alignedApk,
    ]);

    const verifyOut = run(APKSIGNER, ['verify', '--verbose', OUTPUT_APK]);
    const badgingOut = run(AAPT2, ['dump', 'badging', OUTPUT_APK]);
    const sizeMb = (fs.statSync(OUTPUT_APK).size / (1024 * 1024)).toFixed(2);

    console.log(verifyOut.trim());
    console.log(
      badgingOut
        .split('\n')
        .filter((l) =>
          /^(package:|sdkVersion:|targetSdkVersion:|application-label:|launchable-activity:|screen-orientation)/i.test(
            l
          )
        )
        .join('\n')
    );
    console.log(`\n[SUCCESS] Installable Android APK built & verified: ${OUTPUT_APK} (${sizeMb} MB)`);
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

main();
