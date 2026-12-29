// Asset & Manifest Loader for Pranbhoomi: Echoes of the Black Monsoon
// Reads /assets/manifest.json FIRST and only loads present assets via Image() so ZERO 404 console errors fire.
// Reuses verified <id>_idle.png for pending _attack/_hit/_faint poses, and renders crisp 512x512 Bengali
// dark-ink & Alpona Canvas illustrations for pending wild creatures & props.

export interface AssetMetrics {
  width: number;
  height: number;
  footYRatio: number;
  transparentRatio?: number;
}

export type DrawableAsset = HTMLImageElement | HTMLCanvasElement;

const DEFAULT_SPRITE_METRICS: AssetMetrics = {
  width: 512,
  height: 512,
  footYRatio: 0.95,
};

const DEFAULT_BACKDROP_METRICS: AssetMetrics = {
  width: 1344,
  height: 756,
  footYRatio: 1.0,
};

export const ALL_ASSET_PATHS: string[] = [
  './assets/heroes/warden_idle.png',
  './assets/heroes/warden_walk_1.png',
  './assets/heroes/warden_walk_2.png',
  './assets/creatures/agnipakhi_idle.png',
  './assets/creatures/agnipakhi_attack.png',
  './assets/creatures/agnipakhi_hit.png',
  './assets/creatures/agnipakhi_faint.png',
  './assets/creatures/jalshishu_idle.png',
  './assets/creatures/jalshishu_attack.png',
  './assets/creatures/jalshishu_hit.png',
  './assets/creatures/jalshishu_faint.png',
  './assets/creatures/baghshabok_idle.png',
  './assets/creatures/baghshabok_attack.png',
  './assets/creatures/baghshabok_hit.png',
  './assets/creatures/baghshabok_faint.png',
  './assets/creatures/jonakipoka_idle.png',
  './assets/creatures/jonakipoka_attack.png',
  './assets/creatures/jonakipoka_hit.png',
  './assets/creatures/jonakipoka_faint.png',
  './assets/creatures/pankakachhop_idle.png',
  './assets/creatures/pankakachhop_attack.png',
  './assets/creatures/pankakachhop_hit.png',
  './assets/creatures/pankakachhop_faint.png',
  './assets/creatures/nishichhaya_idle.png',
  './assets/creatures/nishichhaya_attack.png',
  './assets/creatures/nishichhaya_hit.png',
  './assets/creatures/nishichhaya_faint.png',
  './assets/creatures/kalkumbhir_idle.png',
  './assets/creatures/kalkumbhir_attack.png',
  './assets/creatures/kalkumbhir_hit.png',
  './assets/creatures/kalkumbhir_faint.png',
  './assets/world/ow_taltoli_ghat.png',
  './assets/world/ow_banshbon_trail.png',
  './assets/world/ow_lal_mati_shrine.png',
  './assets/world/arena_river_trail.png',
  './assets/world/arena_terracotta_shrine.png',
  './assets/world/prop_lantern.png',
  './assets/world/prop_terracotta_pillar.png',
  './assets/world/prop_clay_pot.png',
  './assets/world/prop_tall_reeds.png',
  './assets/world/prop_ward_stone.png',
  './assets/world/world_map_board.jpg',
];

function normalizeKey(rawPath: string): string {
  let clean = rawPath.split('?')[0].replace(/\\/g, '/').trim();
  if (clean.startsWith('./')) clean = clean.slice(2);
  if (clean.startsWith('/public/')) clean = clean.slice('/public/'.length);
  else if (clean.startsWith('public/')) clean = clean.slice('public/'.length);
  else if (clean.startsWith('/')) clean = clean.slice(1);
  return './' + clean;
}

function getIdleSiblingPath(normPath: string): string | null {
  if (/_(?:attack|hit|faint)\.png$/i.test(normPath)) {
    return normPath.replace(/_(?:attack|hit|faint)\.png$/i, '_idle.png');
  }
  if (/_walk_[12]\.png$/i.test(normPath)) {
    return normPath.replace(/_walk_[12]\.png$/i, '_idle.png');
  }
  return null;
}

export type GlowStampKind =
  | 'shadow'
  | 'gold'
  | 'flame'
  | 'cyan'
  | 'violet'
  | 'stormSky'
  | 'mistBand'
  | 'stormVignette'
  | 'reedPatch'
  | 'surSlash'
  | 'brassVessel';

const MAX_PRESCALED_CACHE_ENTRIES = 96;

export class AssetLoader {
  private images = new Map<string, HTMLImageElement>();
  private prescaledBackdrops = new Map<string, HTMLCanvasElement>();
  private prescaledSprites = new Map<string, HTMLCanvasElement>();
  private hitFlashMasks = new Map<string, HTMLCanvasElement>();
  private glowStamps = new Map<GlowStampKind, HTMLCanvasElement>();
  private fallbacks = new Map<string, HTMLCanvasElement>();
  private fallbackDataUrls = new Map<string, string>();
  private metrics = new Map<string, AssetMetrics>();
  private pending = new Map<string, Promise<void>>();
  private manifestLoaded = false;
  private presentInManifest = new Set<string>();
  private pendingQuotaSet = new Set<string>();
  private renderDpr = 1.25;

  public setRenderDpr(dpr: number): void {
    const capped = Math.min(1.5, Math.max(1, dpr || 1));
    if (Math.abs(capped - this.renderDpr) > 0.08) {
      this.renderDpr = capped;
      this.prescaledSprites.clear();
      this.hitFlashMasks.clear();
    }
  }

  public getRenderDpr(): number {
    return this.renderDpr;
  }

  public async preloadAll(onProgress?: (loaded: number, total: number) => void): Promise<void> {
    if (typeof window !== 'undefined') {
      this.renderDpr = Math.min(1.5, Math.max(1, window.devicePixelRatio || 1));
      // Pre-bake reusable radial/linear glow stamps once outside rAF
      const kinds: GlowStampKind[] = [
        'shadow',
        'gold',
        'flame',
        'cyan',
        'violet',
        'stormSky',
        'mistBand',
        'stormVignette',
        'reedPatch',
        'surSlash',
        'brassVessel',
      ];
      for (const k of kinds) {
        this.getGlowStamp(k);
      }
    }

    await this.loadManifest();

    const pathsToLoad = this.manifestLoaded
      ? ALL_ASSET_PATHS.filter((p) => this.isPathAvailableOnDisk(p))
      : ALL_ASSET_PATHS;

    // Pre-build stylized Canvas illustrations for any pending-quota assets so first frame is instant
    for (const path of ALL_ASSET_PATHS) {
      const norm = normalizeKey(path);
      if (this.manifestLoaded && !this.isPathAvailableOnDisk(norm)) {
        const idleSib = getIdleSiblingPath(norm);
        if (!idleSib || !this.isPathAvailableOnDisk(idleSib)) {
          this.ensureFallbackCanvas(norm);
        }
      }
    }

    const total = Math.max(1, pathsToLoad.length);
    let loaded = 0;

    await Promise.all(
      pathsToLoad.map(async (path) => {
        await this.loadSingleImage(path);
        loaded += 1;
        onProgress?.(loaded, total);
      })
    );
  }

  private isPathAvailableOnDisk(rawPath: string): boolean {
    const norm = normalizeKey(rawPath);
    if (!this.manifestLoaded) return true;
    if (this.pendingQuotaSet.has(norm)) return false;
    return this.presentInManifest.has(norm);
  }

  public async loadManifest(): Promise<void> {
    try {
      const res = await fetch('./assets/manifest.json', { cache: 'no-cache' });
      if (res.ok) {
        const data: unknown = await res.json();
        this.ingestManifestObject(data);
      }
    } catch {
      // Fallback to bundled manifest for file:// WebViews where fetch() is restricted
    }
    if (this.presentInManifest.size === 0 && this.pendingQuotaSet.size === 0) {
      try {
        const bundled = await import('../../manifest.json');
        this.ingestManifestObject(bundled.default ?? bundled);
      } catch {
        // Ignore if absent
      }
    }
    if (this.presentInManifest.size > 0 || this.pendingQuotaSet.size > 0) {
      this.manifestLoaded = true;
    }
  }

  private ingestManifestObject(data: unknown): void {
    if (!data || typeof data !== 'object') return;
    const record = data as Record<string, unknown>;

    if (Array.isArray(record.pendingQuota)) {
      for (const p of record.pendingQuota) {
        if (typeof p === 'string') {
          this.pendingQuotaSet.add(normalizeKey(p));
        }
      }
    }

    const ingestEntry = (key: string, val: unknown): void => {
      if (!val || typeof val !== 'object') return;
      const v = val as Record<string, unknown>;
      const w = typeof v.width === 'number' && v.width > 0 ? v.width : undefined;
      const h = typeof v.height === 'number' && v.height > 0 ? v.height : undefined;
      const foot =
        typeof v.footYRatio === 'number' && v.footYRatio > 0 && v.footYRatio <= 1
          ? v.footYRatio
          : undefined;
      if (w !== undefined && h !== undefined) {
        const norm = normalizeKey(typeof v.path === 'string' ? v.path : key);
        this.presentInManifest.add(norm);
        const existing = this.metrics.get(norm);
        const entry: AssetMetrics = {
          width: w,
          height: h,
          footYRatio: foot ?? existing?.footYRatio ?? 0.95,
          transparentRatio: typeof v.transparentRatio === 'number' ? v.transparentRatio : undefined,
        };
        this.registerMetricAliases(norm, entry);
      }
    };

    if (Array.isArray(data)) {
      for (const item of data) {
        if (item && typeof item === 'object') {
          const obj = item as Record<string, unknown>;
          const p = typeof obj.path === 'string' ? obj.path : typeof obj.file === 'string' ? obj.file : '';
          if (p) ingestEntry(p, obj);
        }
      }
      return;
    }

    for (const bucketName of ['assets', 'sprites', 'backdrops', 'files', 'entries', 'props']) {
      const bucket = record[bucketName];
      if (Array.isArray(bucket)) {
        this.ingestManifestObject(bucket);
      } else if (bucket && typeof bucket === 'object') {
        for (const [k, v] of Object.entries(bucket as Record<string, unknown>)) {
          ingestEntry(k, v);
        }
      }
    }

    for (const [k, v] of Object.entries(record)) {
      if (k.includes('/') || k.endsWith('.png') || k.endsWith('.jpg')) {
        ingestEntry(k, v);
      }
    }
  }

  private registerMetricAliases(normPath: string, entry: AssetMetrics): void {
    this.metrics.set(normPath, entry);
    const baseName = normPath.split('/').pop();
    if (baseName) {
      this.metrics.set(baseName, entry);
    }
  }

  public loadSingleImage(rawPath: string): Promise<void> {
    const path = normalizeKey(rawPath);
    if (this.images.has(path)) return Promise.resolve();
    if (this.manifestLoaded && !this.isPathAvailableOnDisk(path)) {
      return Promise.resolve();
    }
    const inFlight = this.pending.get(path);
    if (inFlight) return inFlight;

    const promise = new Promise<void>((resolve) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        this.images.set(path, img);
        const existing = this.lookupRawMetrics(path);
        const isBackdrop =
          path.includes('/ow_') || path.includes('/arena_') || path.endsWith('.jpg');
        if (!existing) {
          this.registerMetricAliases(path, {
            width: img.naturalWidth || 512,
            height: img.naturalHeight || 512,
            footYRatio: isBackdrop ? 1.0 : 0.95,
          });
        }
        // Pre-scale 1344x756 backdrops once into exact 1280x720 logical offscreen canvas
        if ((path.includes('/ow_') || path.includes('/arena_')) && typeof document !== 'undefined') {
          const bdCanvas = document.createElement('canvas');
          bdCanvas.width = 1280;
          bdCanvas.height = 720;
          const bCtx = bdCanvas.getContext('2d', { alpha: false });
          if (bCtx) {
            bCtx.imageSmoothingEnabled = true;
            bCtx.drawImage(img, 0, 0, 1280, 720);
            this.prescaledBackdrops.set(path, bdCanvas);
          }
        }
        this.pending.delete(path);
        resolve();
      };
      img.onerror = () => {
        this.pending.delete(path);
        resolve();
      };
      img.src = path;
    });

    this.pending.set(path, promise);
    return promise;
  }

  private lookupRawMetrics(path: string): AssetMetrics | undefined {
    const norm = normalizeKey(path);
    const direct = this.metrics.get(norm);
    if (direct) return direct;
    const base = norm.split('/').pop();
    return base ? this.metrics.get(base) : undefined;
  }

  public getMetrics(rawPath: string): AssetMetrics {
    const path = normalizeKey(rawPath);
    if (this.images.has(path)) {
      const found = this.lookupRawMetrics(path);
      if (found) return found;
    }
    const idleSibling = getIdleSiblingPath(path);
    if (idleSibling && this.images.has(idleSibling)) {
      const sibFound = this.lookupRawMetrics(idleSibling);
      if (sibFound) return sibFound;
    }
    const directFound = this.lookupRawMetrics(path);
    if (directFound && this.isPathAvailableOnDisk(path)) return directFound;

    const isBackdrop = path.includes('/ow_') || path.includes('/arena_') || path.endsWith('.jpg');
    return isBackdrop ? DEFAULT_BACKDROP_METRICS : DEFAULT_SPRITE_METRICS;
  }

  public usesPoseTransformFallback(rawPath: string): boolean {
    const path = normalizeKey(rawPath);
    return !this.images.has(path);
  }

  private resolveEffectivePath(rawPath: string): string {
    const path = normalizeKey(rawPath);
    if (this.images.has(path)) return path;
    const idleSibling = getIdleSiblingPath(path);
    if (idleSibling && this.images.has(idleSibling)) return idleSibling;
    return idleSibling ?? path;
  }

  public getAsset(rawPath: string): DrawableAsset {
    const path = normalizeKey(rawPath);
    const prescaledBd = this.prescaledBackdrops.get(path);
    if (prescaledBd) return prescaledBd;

    const loaded = this.images.get(path);
    if (loaded) return loaded;

    // Reuse verified NB3 <id>_idle.png when a derived pose is pending quota
    const idleSibling = getIdleSiblingPath(path);
    if (idleSibling) {
      const idleImg = this.images.get(idleSibling);
      if (idleImg) return idleImg;
    }

    if (!this.manifestLoaded && !this.pending.has(path) && !this.fallbacks.has(path)) {
      void this.loadSingleImage(path);
    }

    return this.ensureFallbackCanvas(idleSibling ?? path);
  }

  /**
   * Returns a compact pre-scaled offscreen canvas matching the quantized target render height
   * (scaled by capped DPR <= 1.5), avoiding 969x949 -> 140px texture downscaling every frame!
   */
  public getPrescaledSprite(rawPath: string, logicalW: number, logicalH: number): DrawableAsset {
    const src = this.getAsset(rawPath);
    if (typeof document === 'undefined') return src;

    const effKey = this.resolveEffectivePath(rawPath);
    const targetPxH = Math.max(24, Math.ceil((logicalH * this.renderDpr) / 16) * 16);
    const srcW = src.width || 512;
    const srcH = src.height || 512;

    // Skip pre-scale if source is already smaller or nearly identical to target pixel height
    if (srcH <= targetPxH * 1.18) {
      return src;
    }

    const aspect = logicalW > 0 && logicalH > 0 ? logicalW / logicalH : srcW / Math.max(1, srcH);
    const targetPxW = Math.max(16, Math.round(targetPxH * aspect));
    const cacheKey = `${effKey}@${targetPxW}x${targetPxH}`;

    let cached = this.prescaledSprites.get(cacheKey);
    if (cached) return cached;

    if (this.prescaledSprites.size >= MAX_PRESCALED_CACHE_ENTRIES) {
      const oldestKey = this.prescaledSprites.keys().next().value;
      if (oldestKey) this.prescaledSprites.delete(oldestKey);
    }

    cached = document.createElement('canvas');
    cached.width = targetPxW;
    cached.height = targetPxH;
    const cCtx = cached.getContext('2d');
    if (cCtx) {
      cCtx.imageSmoothingEnabled = true;
      cCtx.drawImage(src, 0, 0, targetPxW, targetPxH);
    }
    this.prescaledSprites.set(cacheKey, cached);
    return cached;
  }

  /**
   * Returns a pre-baked warm white-gold hit-flash silhouette matching getPrescaledSprite,
   * replacing expensive software `ctx.filter = brightness(...)` calls inside combat frames!
   */
  public getHitFlashMask(rawPath: string, logicalW: number, logicalH: number): DrawableAsset {
    const baseSprite = this.getPrescaledSprite(rawPath, logicalW, logicalH);
    if (typeof document === 'undefined') return baseSprite;

    const effKey = this.resolveEffectivePath(rawPath);
    const w = Math.max(16, baseSprite.width || Math.round(logicalW));
    const h = Math.max(16, baseSprite.height || Math.round(logicalH));
    const maskKey = `${effKey}#flash@${w}x${h}`;

    let mask = this.hitFlashMasks.get(maskKey);
    if (mask) return mask;

    if (this.hitFlashMasks.size >= 32) {
      const oldest = this.hitFlashMasks.keys().next().value;
      if (oldest) this.hitFlashMasks.delete(oldest);
    }

    mask = document.createElement('canvas');
    mask.width = w;
    mask.height = h;
    const mCtx = mask.getContext('2d');
    if (mCtx) {
      mCtx.drawImage(baseSprite, 0, 0, w, h);
      mCtx.globalCompositeOperation = 'source-in';
      mCtx.fillStyle = '#fff3cf';
      mCtx.fillRect(0, 0, w, h);
    }
    this.hitFlashMasks.set(maskKey, mask);
    return mask;
  }

  /**
   * Pre-baked radial & linear gradient stamps created once outside rAF so renderers & VFX
   * execute zero createRadialGradient / createLinearGradient allocations per frame.
   */
  public getGlowStamp(kind: GlowStampKind): HTMLCanvasElement {
    let stamp = this.glowStamps.get(kind);
    if (stamp) return stamp;

    stamp = document.createElement('canvas');
    if (kind === 'stormSky' || kind === 'stormVignette' || kind === 'mistBand' || kind === 'reedPatch') {
      stamp.width = 16;
      stamp.height = 128;
      const ctx = stamp.getContext('2d')!;
      const g = ctx.createLinearGradient(0, 0, 0, 128);
      if (kind === 'stormSky') {
        g.addColorStop(0, 'rgba(14, 8, 28, 0.72)');
        g.addColorStop(1, 'rgba(42, 12, 28, 0.42)');
      } else if (kind === 'stormVignette') {
        g.addColorStop(0, 'rgba(24, 10, 38, 0.36)');
        g.addColorStop(1, 'rgba(24, 10, 38, 0)');
      } else if (kind === 'mistBand') {
        g.addColorStop(0, 'rgba(210, 240, 232, 0)');
        g.addColorStop(0.5, 'rgba(210, 240, 232, 0.12)');
        g.addColorStop(1, 'rgba(210, 240, 232, 0)');
      } else {
        g.addColorStop(0, 'rgba(104, 210, 146, 0.06)');
        g.addColorStop(0.5, 'rgba(104, 210, 146, 0.14)');
        g.addColorStop(1, 'rgba(104, 210, 146, 0.05)');
      }
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 16, 128);
    } else if (kind === 'surSlash') {
      stamp.width = 256;
      stamp.height = 144;
      const ctx = stamp.getContext('2d')!;
      const slashGrad = ctx.createLinearGradient(0, 144 * 0.65, 256, 144 * 0.25);
      slashGrad.addColorStop(0, 'rgba(180, 58, 32, 0)');
      slashGrad.addColorStop(0.25, 'rgba(218, 108, 38, 0.78)');
      slashGrad.addColorStop(0.5, 'rgba(255, 234, 165, 0.95)');
      slashGrad.addColorStop(0.75, 'rgba(218, 108, 38, 0.78)');
      slashGrad.addColorStop(1, 'rgba(180, 58, 32, 0)');
      ctx.fillStyle = slashGrad;
      ctx.beginPath();
      ctx.moveTo(0, 144 * 0.58);
      ctx.lineTo(256, 144 * 0.26);
      ctx.lineTo(256, 144 * 0.42);
      ctx.lineTo(0, 144 * 0.74);
      ctx.closePath();
      ctx.fill();
    } else if (kind === 'brassVessel') {
      stamp.width = 64;
      stamp.height = 64;
      const ctx = stamp.getContext('2d')!;
      ctx.translate(32, 34);
      const brass = ctx.createRadialGradient(-6, -6, 3, 0, 0, 24);
      brass.addColorStop(0, '#fff2ba');
      brass.addColorStop(0.45, '#e2a642');
      brass.addColorStop(1, '#7c4816');
      ctx.fillStyle = brass;
      ctx.strokeStyle = '#241409';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(0, 2, 18, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#f0be59';
      ctx.beginPath();
      ctx.roundRect(-9, -20, 18, 7, 3);
      ctx.fill();
      ctx.stroke();
    } else {
      stamp.width = 128;
      stamp.height = 128;
      const ctx = stamp.getContext('2d')!;
      const g = ctx.createRadialGradient(64, 64, kind === 'shadow' ? 8 : 4, 64, 64, 64);
      if (kind === 'shadow') {
        // Two-Layer AO Contact Shadow pre-baked into single stamp!
        g.addColorStop(0, 'rgba(8, 5, 12, 0.72)');
        g.addColorStop(0.48, 'rgba(8, 5, 12, 0.52)');
        g.addColorStop(0.68, 'rgba(10, 7, 14, 0.22)');
        g.addColorStop(1, 'rgba(10, 7, 14, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(64, 64, 64, 0, Math.PI * 2);
        ctx.fill();
      } else if (kind === 'gold') {
        g.addColorStop(0, 'rgba(255, 232, 148, 0.85)');
        g.addColorStop(0.5, 'rgba(245, 164, 56, 0.36)');
        g.addColorStop(1, 'rgba(245, 164, 56, 0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 128, 128);
      } else if (kind === 'flame') {
        g.addColorStop(0, 'rgba(255, 242, 180, 0.92)');
        g.addColorStop(0.48, 'rgba(255, 112, 28, 0.62)');
        g.addColorStop(1, 'rgba(255, 80, 16, 0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 128, 128);
      } else if (kind === 'cyan') {
        g.addColorStop(0, 'rgba(255, 252, 205, 0.95)');
        g.addColorStop(0.45, 'rgba(76, 232, 252, 0.7)');
        g.addColorStop(1, 'rgba(76, 232, 252, 0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 128, 128);
      } else {
        // violet
        g.addColorStop(0, 'rgba(186, 72, 255, 0.75)');
        g.addColorStop(0.58, 'rgba(54, 18, 82, 0.45)');
        g.addColorStop(1, 'rgba(36, 12, 56, 0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 128, 128);
      }
    }

    this.glowStamps.set(kind, stamp);
    return stamp;
  }

  /**
   * Safe URL for HTML <img> portraits (Starter Modal, Party Switcher, Sanctuary Box):
   * returns real web path ONLY when verified present on disk, otherwise returns cached Canvas PNG data URL
   * so HTML <img> tags NEVER emit 404 console errors!
   */
  public getPortraitUrl(rawPath: string): string {
    const path = normalizeKey(rawPath);
    if (this.images.has(path)) return path;
    const idleSibling = getIdleSiblingPath(path);
    if (idleSibling && this.images.has(idleSibling)) return idleSibling;

    const key = idleSibling ?? path;
    let url = this.fallbackDataUrls.get(key);
    if (!url) {
      const canvas = this.ensureFallbackCanvas(key);
      url = canvas.toDataURL('image/png');
      this.fallbackDataUrls.set(key, url);
    }
    return url;
  }

  private ensureFallbackCanvas(path: string): HTMLCanvasElement {
    let fb = this.fallbacks.get(path);
    if (!fb) {
      fb = this.buildStylizedBengaliAsset(path);
      this.fallbacks.set(path, fb);
    }
    return fb;
  }

  private buildStylizedBengaliAsset(path: string): HTMLCanvasElement {
    const isBackdrop = path.includes('/ow_') || path.includes('/arena_') || path.endsWith('.jpg');
    const canvas = document.createElement('canvas');

    if (isBackdrop) {
      canvas.width = 1280;
      canvas.height = 720;
      const ctx = canvas.getContext('2d')!;
      const sky = ctx.createLinearGradient(0, 0, 0, 512);
      sky.addColorStop(0, '#1f2438');
      sky.addColorStop(1, '#5a3a31');
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, 1280, 512);
      ctx.fillStyle = '#4c3426';
      ctx.fillRect(0, 510, 1280, 210);
      return canvas;
    }

    // Crisp 512x512 Bengali Dark-Ink & Alpona Painterly Illustration (footY = 486 => footYRatio = 0.95)
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext('2d')!;
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const ink = '#1c120e';

    if (path.includes('prop_clay_pot')) {
      ctx.translate(256, 486);
      // Hand-painted terracotta Kalash / clay pot with white Bengali Alpona motifs
      const bodyGrad = ctx.createRadialGradient(-36, -155, 16, 0, -135, 155);
      bodyGrad.addColorStop(0, '#e37b4f');
      bodyGrad.addColorStop(0.55, '#b24829');
      bodyGrad.addColorStop(1, '#682413');

      ctx.fillStyle = bodyGrad;
      ctx.strokeStyle = ink;
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.moveTo(-58, 0);
      ctx.bezierCurveTo(-132, -32, -136, -172, -52, -214);
      ctx.lineTo(-42, -242);
      ctx.lineTo(42, -242);
      ctx.lineTo(52, -214);
      ctx.bezierCurveTo(136, -172, 132, -32, 58, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Lip rim
      ctx.fillStyle = '#cc5d38';
      ctx.beginPath();
      ctx.roundRect(-64, -268, 128, 30, 14);
      ctx.fill();
      ctx.stroke();

      // White Alpona lotus & wave band
      ctx.strokeStyle = '#fff5e4';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(-98, -120);
      for (let x = -98; x <= 98; x += 28) {
        ctx.quadraticCurveTo(x + 14, x % 56 === 0 ? -146 : -94, Math.min(98, x + 28), -120);
      }
      ctx.stroke();

      for (let d = -72; d <= 72; d += 36) {
        ctx.fillStyle = '#fff5e4';
        ctx.beginPath();
        ctx.arc(d, -165, 6, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (path.includes('prop_tall_reeds')) {
      ctx.translate(256, 486);
      // Lush monsoon river reeds + feathery white Kashful plumes
      const stalks = [-108, -76, -46, -18, 12, 42, 74, 106];
      stalks.forEach((bx, idx) => {
        const h = 250 + ((idx * 47) % 115);
        const lean = (idx - 3.5) * 14;
        ctx.strokeStyle = idx % 2 === 0 ? '#2b5e3d' : '#3e7a4e';
        ctx.lineWidth = 10;
        ctx.beginPath();
        ctx.moveTo(bx, 0);
        ctx.quadraticCurveTo(bx + lean * 0.4, -h * 0.55, bx + lean, -h);
        ctx.stroke();

        ctx.strokeStyle = ink;
        ctx.lineWidth = 3;
        ctx.stroke();

        // Kashful white plume on taller stalks
        if (idx % 2 === 0 || idx === 3) {
          const px = bx + lean;
          const py = -h;
          const plume = ctx.createLinearGradient(px, py + 10, px, py - 85);
          plume.addColorStop(0, '#d8d4c5');
          plume.addColorStop(0.4, '#faf6eb');
          plume.addColorStop(1, '#ffffff');
          ctx.fillStyle = plume;
          ctx.strokeStyle = '#40382e';
          ctx.lineWidth = 3.5;
          ctx.beginPath();
          ctx.ellipse(px + lean * 0.08, py - 38, 18, 48, lean * 0.006, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      });
    } else if (path.includes('prop_terracotta_pillar')) {
      ctx.translate(256, 486);
      // Carved Paharpur/Kantajew crimson Bengali terracotta temple pillar
      const brick = ctx.createLinearGradient(-85, -420, 85, 0);
      brick.addColorStop(0, '#c25738');
      brick.addColorStop(0.5, '#963922');
      brick.addColorStop(1, '#5e2114');

      ctx.fillStyle = brick;
      ctx.strokeStyle = ink;
      ctx.lineWidth = 8;

      // Stepped plinth base
      ctx.fillRect(-102, -44, 204, 44);
      ctx.strokeRect(-102, -44, 204, 44);
      ctx.fillRect(-84, -76, 168, 32);
      ctx.strokeRect(-84, -76, 168, 32);

      // Main fluted shaft
      ctx.fillRect(-66, -370, 132, 294);
      ctx.strokeRect(-66, -370, 132, 294);

      // Ornate lotus capital
      ctx.fillStyle = '#b84b2d';
      ctx.beginPath();
      ctx.moveTo(-96, -422);
      ctx.lineTo(96, -422);
      ctx.lineTo(74, -370);
      ctx.lineTo(-74, -370);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Carved terracotta relief panels & moss accents
      ctx.strokeStyle = '#edb96f';
      ctx.lineWidth = 4;
      ctx.strokeRect(-42, -334, 84, 104);
      ctx.strokeRect(-42, -206, 84, 104);
      ctx.beginPath();
      ctx.arc(0, -282, 24, 0, Math.PI * 2);
      ctx.arc(0, -154, 24, 0, Math.PI * 2);
      ctx.stroke();
    } else if (path.includes('prop_ward_stone')) {
      ctx.translate(256, 486);
      // Ancient cracked terracotta & dark basalt Ward-Stone monolith with glowing gold-and-violet Alpona runes
      const stone = ctx.createLinearGradient(-120, -430, 120, 0);
      stone.addColorStop(0, '#4a2f46');
      stone.addColorStop(0.55, '#2c1c2e');
      stone.addColorStop(1, '#1c121e');

      ctx.fillStyle = stone;
      ctx.strokeStyle = ink;
      ctx.lineWidth = 8;

      // Pedestal
      ctx.beginPath();
      ctx.roundRect(-134, -48, 268, 48, 10);
      ctx.fill();
      ctx.stroke();

      // Pointed monolith stele
      ctx.beginPath();
      ctx.moveTo(-108, -48);
      ctx.lineTo(-92, -340);
      ctx.quadraticCurveTo(0, -456, 92, -340);
      ctx.lineTo(108, -48);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Sacred golden Alpona seal ring
      ctx.strokeStyle = '#f5c768';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(0, -235, 62, 0, Math.PI * 2);
      ctx.stroke();

      // Glowing Kalo-Borsha violet fracture cleft
      ctx.strokeStyle = '#d46bff';
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(-12, -395);
      ctx.lineTo(18, -305);
      ctx.lineTo(-24, -225);
      ctx.lineTo(22, -135);
      ctx.lineTo(-8, -58);
      ctx.stroke();

      ctx.strokeStyle = '#fae0ff';
      ctx.lineWidth = 2.5;
      ctx.stroke();
    } else if (path.includes('jonakipoka')) {
      // Storm firefly-moth spirit facing LEFT with amber-cyan wings & brass lantern thorax
      ctx.translate(256, 468);

      // Rear & front translucent amber-cyan wings
      const wingGrad = ctx.createLinearGradient(-40, -340, 150, -140);
      wingGrad.addColorStop(0, '#fff4a8');
      wingGrad.addColorStop(0.55, '#e8b536');
      wingGrad.addColorStop(1, '#44d8f2');

      ctx.fillStyle = wingGrad;
      ctx.strokeStyle = ink;
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.ellipse(62, -265, 126, 62, -0.48, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.beginPath();
      ctx.ellipse(84, -185, 96, 46, -0.14, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Glowing cyan lantern abdomen
      const glow = ctx.createRadialGradient(32, -118, 10, 32, -118, 72);
      glow.addColorStop(0, '#ffffff');
      glow.addColorStop(0.45, '#72f6ff');
      glow.addColorStop(1, '#1da4c8');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.ellipse(34, -118, 46, 66, 0.28, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Brass lantern cage ribs
      ctx.strokeStyle = '#b87c28';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(4, -148);
      ctx.lineTo(66, -128);
      ctx.moveTo(-2, -108);
      ctx.lineTo(62, -90);
      ctx.stroke();

      // Head & feathery antennae (facing LEFT)
      ctx.fillStyle = '#5a3d20';
      ctx.strokeStyle = ink;
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.arc(-44, -214, 42, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Glowing cyan eye on left side
      ctx.fillStyle = '#80fbff';
      ctx.beginPath();
      ctx.ellipse(-62, -220, 13, 17, -0.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Antennae curving left
      ctx.strokeStyle = ink;
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(-60, -250);
      ctx.quadraticCurveTo(-110, -325, -150, -300);
      ctx.moveTo(-40, -254);
      ctx.quadraticCurveTo(-78, -338, -116, -326);
      ctx.stroke();
    } else if (path.includes('pankakachhop')) {
      // Temple tortoise carrying miniature mossy red-brick Bengali Dochala temple roof on shell, facing LEFT
      ctx.translate(256, 486);

      // Sturdy legs
      ctx.fillStyle = '#736548';
      ctx.strokeStyle = ink;
      ctx.lineWidth = 8;
      for (const lx of [-86, -24, 54, 108]) {
        ctx.beginPath();
        ctx.roundRect(lx - 26, -68, 52, 66, 18);
        ctx.fill();
        ctx.stroke();
      }

      // Tortoise head extending LEFT
      ctx.fillStyle = '#877756';
      ctx.beginPath();
      ctx.ellipse(-148, -108, 52, 38, -0.18, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#f5c768';
      ctx.beginPath();
      ctx.arc(-166, -116, 9, 0, Math.PI * 2);
      ctx.fill();

      // Carved stone-and-mud carapace
      const shell = ctx.createRadialGradient(10, -150, 20, 20, -125, 165);
      shell.addColorStop(0, '#9c7d52');
      shell.addColorStop(0.65, '#685236');
      shell.addColorStop(1, '#3d2f1e');
      ctx.fillStyle = shell;
      ctx.beginPath();
      ctx.ellipse(22, -96, 146, 108, 0, Math.PI, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Miniature crimson Bengali Dochala terracotta temple shrine atop shell
      ctx.fillStyle = '#a84227';
      ctx.fillRect(-52, -275, 144, 84);
      ctx.strokeRect(-52, -275, 144, 84);

      // Dark temple doorway
      ctx.fillStyle = '#29120e';
      ctx.beginPath();
      ctx.roundRect(-2, -248, 44, 56, [22, 22, 0, 0]);
      ctx.fill();

      // Curved Dochala thatched/terracotta roof
      ctx.fillStyle = '#c85535';
      ctx.beginPath();
      ctx.moveTo(-78, -272);
      ctx.quadraticCurveTo(20, -372, 118, -272);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Moss tufts
      ctx.fillStyle = '#53a653';
      ctx.beginPath();
      ctx.arc(-52, -195, 18, Math.PI, 0);
      ctx.arc(92, -195, 22, Math.PI, 0);
      ctx.fill();
    } else if (path.includes('nishichhaya')) {
      // Floating mist-owl spirit wearing painted Bengali Chhau/Shola folk mask in indigo cloud-cloth, facing LEFT
      ctx.translate(256, 474);

      // Tattered indigo monsoon cloud-cloak
      const cloak = ctx.createLinearGradient(0, -360, 0, 0);
      cloak.addColorStop(0, '#3e3568');
      cloak.addColorStop(0.6, '#251e42');
      cloak.addColorStop(1, '#140f26');
      ctx.fillStyle = cloak;
      ctx.strokeStyle = ink;
      ctx.lineWidth = 8;

      ctx.beginPath();
      ctx.moveTo(-88, -255);
      ctx.quadraticCurveTo(10, -395, 104, -240);
      ctx.lineTo(132, -32);
      ctx.lineTo(72, -68);
      ctx.lineTo(24, -12);
      ctx.lineTo(-28, -64);
      ctx.lineTo(-84, -18);
      ctx.lineTo(-118, -125);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Painted Bengali Shola/Chhau Owl Folk Mask (angled LEFT)
      ctx.fillStyle = '#f3e6cf';
      ctx.beginPath();
      ctx.ellipse(-24, -248, 68, 76, -0.08, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Ornate crimson & gold forehead crown markings
      ctx.strokeStyle = '#c83e2b';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(-24, -248, 54, -Math.PI * 0.85, -Math.PI * 0.15);
      ctx.stroke();

      // Glowing violet-cyan spectral eyes
      ctx.fillStyle = '#241438';
      ctx.beginPath();
      ctx.arc(-52, -250, 20, 0, Math.PI * 2);
      ctx.arc(4, -246, 20, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#d678ff';
      ctx.beginPath();
      ctx.arc(-54, -250, 10, 0, Math.PI * 2);
      ctx.arc(2, -246, 10, 0, Math.PI * 2);
      ctx.fill();

      // Curved golden owl beak
      ctx.fillStyle = '#e6a844';
      ctx.beginPath();
      ctx.moveTo(-34, -234);
      ctx.lineTo(-26, -206);
      ctx.lineTo(-14, -232);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (path.includes('kalkumbhir')) {
      // Boss Kal-Kumbhir: towering corrupted Sundarbans crocodile in cracked crimson terracotta armor, facing LEFT
      ctx.translate(256, 486);

      // Violet Kalo-Borsha corruption mist aura behind back
      for (let m = 0; m < 5; m++) {
        const mx = -40 + m * 46;
        const my = -195 - (m % 2) * 28;
        const g = ctx.createRadialGradient(mx, my, 8, mx, my, 62);
        g.addColorStop(0, 'rgba(196, 88, 255, 0.72)');
        g.addColorStop(1, 'rgba(110, 28, 175, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(mx, my, 62, 0, Math.PI * 2);
        ctx.fill();
      }

      // Massive armored tail & body
      const hide = ctx.createLinearGradient(-180, -220, 210, 0);
      hide.addColorStop(0, '#8f3329');
      hide.addColorStop(0.55, '#5e2428');
      hide.addColorStop(1, '#361924');

      ctx.fillStyle = hide;
      ctx.strokeStyle = ink;
      ctx.lineWidth = 8;

      ctx.beginPath();
      ctx.moveTo(-105, -155);
      ctx.quadraticCurveTo(35, -235, 165, -145);
      ctx.quadraticCurveTo(242, -95, 218, -32);
      ctx.lineTo(-95, -36);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Cracked crimson terracotta temple dorsal scutes
      ctx.fillStyle = '#c84832';
      for (let s = -55; s <= 155; s += 42) {
        ctx.beginPath();
        ctx.moveTo(s - 20, -172);
        ctx.lineTo(s, -232);
        ctx.lineTo(s + 22, -166);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }

      // Gaping ferocious gharial/crocodile jaws facing LEFT
      ctx.fillStyle = '#7d2d26';
      // Upper jaw
      ctx.beginPath();
      ctx.moveTo(-85, -158);
      ctx.lineTo(-232, -142);
      ctx.lineTo(-222, -112);
      ctx.lineTo(-90, -112);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Lower jaw
      ctx.beginPath();
      ctx.moveTo(-85, -92);
      ctx.lineTo(-218, -66);
      ctx.lineTo(-206, -42);
      ctx.lineTo(-78, -52);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Razor ivory fangs
      ctx.fillStyle = '#fff5e0';
      for (let fx = -205; fx <= -115; fx += 24) {
        ctx.beginPath();
        ctx.moveTo(fx - 5, -112);
        ctx.lineTo(fx, -94);
        ctx.lineTo(fx + 5, -112);
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(fx - 4, -68);
        ctx.lineTo(fx, -85);
        ctx.lineTo(fx + 4, -68);
        ctx.fill();
      }

      // Burning violet Boss eye
      ctx.fillStyle = '#e26eff';
      ctx.beginPath();
      ctx.arc(-112, -142, 11, 0, Math.PI * 2);
      ctx.fill();

      // Heavy clawed legs anchored cleanly at footY=0
      ctx.fillStyle = '#6b352c';
      ctx.beginPath();
      ctx.roundRect(-92, -74, 58, 74, 16);
      ctx.roundRect(68, -74, 64, 74, 16);
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.translate(256, 486);
      ctx.fillStyle = '#d98a3c';
      ctx.strokeStyle = ink;
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.ellipse(0, -150, 95, 135, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    ctx.restore();
    return canvas;
  }
}

export const assetLoader = new AssetLoader();
