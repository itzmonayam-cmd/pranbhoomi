// 16 Dedicated Layered Canvas VFX Recipes + Sur-Awaken Alpona Aura & Pran-Kosh Capture VFX

export interface VfxPoint {
  x: number;
  y: number;
}

export interface MoveVfxContext {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  attacker: VfxPoint; // center-body of attacker
  attackerFoot: VfxPoint;
  target: VfxPoint; // center-body of target
  targetFoot: VfxPoint;
  progress: number; // 0.0 -> 1.0 across move animation
  timeSec: number;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function easeOutCubic(t: number): number {
  const u = 1 - clamp01(t);
  return 1 - u * u * u;
}

function drawAlponaMandala(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  rx: number,
  ry: number,
  rotation: number,
  strokeColor: string,
  fillColor: string,
  petals = 8
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(1, ry / Math.max(1, rx));
  ctx.rotate(rotation);

  // Outer chalk ring
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.arc(0, 0, rx, 0, Math.PI * 2);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(0, 0, rx * 0.72, 0, Math.PI * 2);
  ctx.stroke();

  // Sacred lotus petals
  ctx.fillStyle = fillColor;
  for (let i = 0; i < petals; i++) {
    const a = (i / petals) * Math.PI * 2;
    ctx.save();
    ctx.rotate(a);
    ctx.beginPath();
    ctx.moveTo(rx * 0.25, 0);
    ctx.quadraticCurveTo(rx * 0.62, -rx * 0.22, rx * 0.96, 0);
    ctx.quadraticCurveTo(rx * 0.62, rx * 0.22, rx * 0.25, 0);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // Conch / dot motifs around rim
  ctx.fillStyle = strokeColor;
  for (let i = 0; i < petals * 2; i++) {
    const a = (i / (petals * 2)) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(Math.cos(a) * rx * 1.08, Math.sin(a) * rx * 1.08, 3.2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

export function drawSurAwakenFloorAura(
  ctx: CanvasRenderingContext2D,
  footX: number,
  footY: number,
  timeSec: number,
  armed: boolean
): void {
  const pulse = 0.85 + 0.15 * Math.sin(timeSec * 4.5);
  const alpha = armed ? 0.92 : 0.48;
  ctx.save();
  ctx.globalAlpha = alpha;

  const grad = ctx.createRadialGradient(footX, footY, 10, footX, footY, 135 * pulse);
  grad.addColorStop(0, 'rgba(255, 224, 130, 0.55)');
  grad.addColorStop(0.6, 'rgba(230, 148, 45, 0.24)');
  grad.addColorStop(1, 'rgba(230, 148, 45, 0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.ellipse(footX, footY, 138 * pulse, 52 * pulse, 0, 0, Math.PI * 2);
  ctx.fill();

  drawAlponaMandala(
    ctx,
    footX,
    footY,
    108 * pulse,
    40 * pulse,
    timeSec * (armed ? 1.35 : 0.55),
    'rgba(255, 241, 192, 0.92)',
    'rgba(245, 174, 62, 0.28)',
    8
  );

  if (armed) {
    // Rising golden Sur embers
    for (let i = 0; i < 8; i++) {
      const phase = (timeSec * 1.4 + i * 0.13) % 1;
      const angle = i * 0.8 + timeSec * 1.2;
      const px = footX + Math.cos(angle) * (76 - phase * 24);
      const py = footY - phase * 115;
      ctx.fillStyle = `rgba(255, 230, 140, ${(1 - phase) * 0.9})`;
      ctx.beginPath();
      ctx.arc(px, py, 3.5 * (1 - phase * 0.5), 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

export function drawSurAwakenInkFlash(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  progress: number
): void {
  if (progress <= 0 || progress >= 1) return;
  const fade = Math.sin(clamp01(progress) * Math.PI);
  ctx.save();

  // Dramatic dark monsoon-ink diagonal bars + golden brushstroke slash
  ctx.fillStyle = `rgba(18, 12, 24, ${0.52 * fade})`;
  ctx.fillRect(0, 0, width, height);

  const slashGrad = ctx.createLinearGradient(0, height * 0.65, width, height * 0.25);
  slashGrad.addColorStop(0, 'rgba(180, 58, 32, 0)');
  slashGrad.addColorStop(0.25, `rgba(218, 108, 38, ${0.78 * fade})`);
  slashGrad.addColorStop(0.5, `rgba(255, 234, 165, ${0.95 * fade})`);
  slashGrad.addColorStop(0.75, `rgba(218, 108, 38, ${0.78 * fade})`);
  slashGrad.addColorStop(1, 'rgba(180, 58, 32, 0)');

  ctx.fillStyle = slashGrad;
  ctx.beginPath();
  ctx.moveTo(0, height * 0.58);
  ctx.lineTo(width, height * 0.26);
  ctx.lineTo(width, height * 0.42);
  ctx.lineTo(0, height * 0.74);
  ctx.closePath();
  ctx.fill();

  drawAlponaMandala(
    ctx,
    width * 0.5,
    height * 0.5,
    180 + progress * 90,
    180 + progress * 90,
    progress * 1.4,
    `rgba(255, 242, 200, ${0.88 * fade})`,
    `rgba(240, 168, 56, ${0.22 * fade})`,
    12
  );

  ctx.restore();
}

export function drawPranKoshCapture(
  ctx: CanvasRenderingContext2D,
  origin: VfxPoint,
  targetFoot: VfxPoint,
  progress: number,
  shakes: number,
  caught: boolean
): { hideTargetFactor: number } {
  // Timeline:
  // 0.00..0.24: Arc throw of glowing brass Pran-Kosh vessel
  // 0.24..0.38: Cyan/gold beam absorbs target into vessel
  // 0.38..0.84: 1..3 suspenseful glowing Alpona floor-ring pulse shakes
  // 0.84..1.00: Celebratory golden/cyan lock sparks OR crimson break-free flash
  const p = clamp01(progress);
  let vesselX = targetFoot.x;
  let vesselY = targetFoot.y - 26;
  let tilt = 0;
  let hideTargetFactor = 0;

  ctx.save();

  if (p < 0.24) {
    const t = p / 0.24;
    vesselX = lerp(origin.x, targetFoot.x, t);
    const arc = Math.sin(t * Math.PI) * 165;
    vesselY = lerp(origin.y, targetFoot.y - 34, t) - arc;
    tilt = t * Math.PI * 3;

    // Golden trail ribbon
    ctx.strokeStyle = 'rgba(245, 200, 96, 0.7)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    for (let s = Math.max(0, t - 0.35); s <= t; s += 0.05) {
      const sx = lerp(origin.x, targetFoot.x, s);
      const sy = lerp(origin.y, targetFoot.y - 34, s) - Math.sin(s * Math.PI) * 165;
      if (s === Math.max(0, t - 0.35)) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    ctx.stroke();
  } else if (p < 0.38) {
    const t = (p - 0.24) / 0.14;
    hideTargetFactor = easeOutCubic(t);
    vesselY = targetFoot.y - 52 + t * 28;

    // Absorption cyan/gold vortex beam
    const beam = ctx.createRadialGradient(
      targetFoot.x,
      targetFoot.y - 60,
      8,
      targetFoot.x,
      targetFoot.y - 60,
      130 * (1 - t * 0.6)
    );
    beam.addColorStop(0, 'rgba(255, 248, 195, 0.95)');
    beam.addColorStop(0.45, 'rgba(72, 226, 240, 0.72)');
    beam.addColorStop(1, 'rgba(72, 226, 240, 0)');
    ctx.fillStyle = beam;
    ctx.beginPath();
    ctx.arc(targetFoot.x, targetFoot.y - 60, 130, 0, Math.PI * 2);
    ctx.fill();
  } else if (p < 0.84) {
    hideTargetFactor = 1;
    const shakeWindow = (p - 0.38) / 0.46; // 0..1 across 3 shake slots
    const slot = Math.floor(shakeWindow * 3); // 0, 1, 2
    const localT = (shakeWindow * 3) % 1;
    vesselY = targetFoot.y - 22;

    if (slot < shakes) {
      tilt = Math.sin(localT * Math.PI * 4) * 0.34 * (1 - localT);
      // Suspenseful glowing Alpona floor-ring pulse on each shake!
      const ringR = 36 + easeOutCubic(localT) * 78;
      drawAlponaMandala(
        ctx,
        targetFoot.x,
        targetFoot.y,
        ringR,
        ringR * 0.38,
        slot * 0.6 + localT * 0.5,
        `rgba(120, 240, 255, ${(1 - localT) * 0.95})`,
        `rgba(245, 196, 88, ${(1 - localT) * 0.35})`,
        8
      );
    }
  } else {
    const t = (p - 0.84) / 0.16;
    if (caught) {
      hideTargetFactor = 1;
      vesselY = targetFoot.y - 22;
      // Celebratory gold & cyan seal sparks!
      drawAlponaMandala(
        ctx,
        targetFoot.x,
        targetFoot.y,
        64 + t * 45,
        (64 + t * 45) * 0.38,
        t * 0.9,
        `rgba(255, 232, 140, ${1 - t * 0.4})`,
        `rgba(72, 228, 220, ${(1 - t) * 0.45})`,
        10
      );
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * Math.PI * 2 + 0.2;
        const dist = 18 + easeOutCubic(t) * 86;
        const sx = vesselX + Math.cos(a) * dist;
        const sy = vesselY + Math.sin(a) * dist * 0.75 - t * 22;
        ctx.fillStyle = i % 2 === 0 ? `rgba(255, 228, 120, ${1 - t})` : `rgba(98, 242, 255, ${1 - t})`;
        ctx.beginPath();
        ctx.arc(sx, sy, 4.5 * (1 - t * 0.4), 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      // Break free burst!
      hideTargetFactor = Math.max(0, 1 - t * 1.6);
      ctx.fillStyle = `rgba(255, 110, 125, ${(1 - t) * 0.65})`;
      ctx.beginPath();
      ctx.arc(targetFoot.x, targetFoot.y - 50, 30 + t * 110, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return { hideTargetFactor };
    }
  }

  // Draw the brass & teal Pran-Kosh vessel itself
  ctx.save();
  ctx.translate(vesselX, vesselY);
  ctx.rotate(tilt);

  // Contact shadow under vessel when near ground
  if (p >= 0.24) {
    ctx.fillStyle = 'rgba(10, 8, 14, 0.45)';
    ctx.beginPath();
    ctx.ellipse(0, 22, 22, 8, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // Brass vessel body (traditional Bengali Kalash / Kosh silhouette)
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

  // Glowing cyan Alpona waist band
  ctx.strokeStyle = caught && p >= 0.84 ? '#7affc8' : '#6beeff';
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.arc(0, 2, 13, -0.35, Math.PI + 0.35);
  ctx.stroke();

  // Vessel neck & lotus lid
  ctx.fillStyle = '#f0be59';
  ctx.beginPath();
  ctx.roundRect(-9, -20, 18, 7, 3);
  ctx.fill();
  ctx.stroke();

  ctx.restore();
  ctx.restore();
  return { hideTargetFactor };
}

// ============================================================================
// 16 DEDICATED LAYERED MOVE VFX RECIPES
// ============================================================================

export function renderMoveVfx(moveId: string, v: MoveVfxContext): void {
  const { ctx } = v;
  ctx.save();

  switch (moveId) {
    case 'pradip_dive':
      vfxPradipDive(v);
      break;
    case 'ember_gale':
      vfxEmberGale(v);
      break;
    case 'alpona_flame':
      vfxAlponaFlame(v);
      break;
    case 'padma_surge':
      vfxPadmaSurge(v);
      break;
    case 'lotus_pulse':
      vfxLotusPulse(v);
      break;
    case 'river_veil':
      vfxRiverVeil(v);
      break;
    case 'sundarban_fang':
      vfxSundarbanFang(v);
      break;
    case 'mangrove_bind':
      vfxMangroveBind(v);
      break;
    case 'terracotta_slam':
      vfxTerracottaSlam(v);
      break;
    case 'high_voltage_monsoon':
      vfxHighVoltageMonsoon(v);
      break;
    case 'storm_wing':
      vfxStormWing(v);
      break;
    case 'mud_bastion':
      vfxMudBastion(v);
      break;
    case 'shadow_slash':
      vfxShadowSlash(v);
      break;
    case 'bish_drishti':
      vfxBishDrishti(v);
      break;
    case 'spirit_wail':
      vfxSpiritWail(v);
      break;
    case 'kalo_borsha_crush':
      vfxKaloBorshaCrush(v);
      break;
    default:
      vfxPradipDive(v);
      break;
  }

  ctx.restore();
}

// 1. pradip_dive: Fiery golden-orange arc dash + trailing ember petals + flame ring burst.
function vfxPradipDive(v: MoveVfxContext): void {
  const { ctx, attacker, target, targetFoot, progress } = v;
  const dashT = clamp01(progress / 0.55);
  const arcX = lerp(attacker.x, target.x, easeOutCubic(dashT));
  const arcY = lerp(attacker.y, target.y, easeOutCubic(dashT)) - Math.sin(dashT * Math.PI) * 115;

  // Fiery arc ribbon
  if (progress < 0.75) {
    const alpha = progress < 0.55 ? 0.92 : (0.75 - progress) / 0.2;
    ctx.strokeStyle = `rgba(255, 152, 42, ${alpha})`;
    ctx.lineWidth = 14;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let s = Math.max(0, dashT - 0.45); s <= dashT; s += 0.04) {
      const u = easeOutCubic(s);
      const px = lerp(attacker.x, target.x, u);
      const py = lerp(attacker.y, target.y, u) - Math.sin(s * Math.PI) * 115;
      if (s === Math.max(0, dashT - 0.45)) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    // Inner bright gold core
    ctx.strokeStyle = `rgba(255, 240, 168, ${alpha})`;
    ctx.lineWidth = 5;
    ctx.stroke();

    // Flaming bird head / Pradip flame spearhead
    ctx.fillStyle = `rgba(255, 210, 92, ${alpha})`;
    ctx.beginPath();
    ctx.arc(arcX, arcY, 20, 0, Math.PI * 2);
    ctx.fill();
  }

  // Trailing ember petals
  for (let i = 0; i < 12; i++) {
    const seedT = clamp01(dashT - i * 0.045);
    if (seedT <= 0) continue;
    const px = lerp(attacker.x, target.x, seedT) + Math.sin(i * 2.3 + progress * 9) * 22;
    const py = lerp(attacker.y, target.y, seedT) - Math.sin(seedT * Math.PI) * 115 + i * 3;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255, 120, 36, 0.82)' : 'rgba(255, 224, 112, 0.88)';
    ctx.beginPath();
    ctx.ellipse(px, py, 7, 3.5, i + progress * 4, 0, Math.PI * 2);
    ctx.fill();
  }

  // Flame ring burst at impact
  if (progress >= 0.45) {
    const b = clamp01((progress - 0.45) / 0.55);
    const r = 24 + easeOutCubic(b) * 110;
    ctx.strokeStyle = `rgba(255, 140, 32, ${(1 - b) * 0.95})`;
    ctx.lineWidth = 10 * (1 - b * 0.6);
    ctx.beginPath();
    ctx.ellipse(targetFoot.x, targetFoot.y, r, r * 0.42, 0, 0, Math.PI * 2);
    ctx.stroke();

    const flash = ctx.createRadialGradient(target.x, target.y, 6, target.x, target.y, r * 0.9);
    flash.addColorStop(0, `rgba(255, 240, 175, ${(1 - b) * 0.8})`);
    flash.addColorStop(0.5, `rgba(255, 110, 28, ${(1 - b) * 0.55})`);
    flash.addColorStop(1, 'rgba(255, 80, 16, 0)');
    ctx.fillStyle = flash;
    ctx.beginPath();
    ctx.arc(target.x, target.y, r * 0.9, 0, Math.PI * 2);
    ctx.fill();
  }
}

// 2. ember_gale: Swirling heated crimson wind spiral + floating glowing ash sparks.
function vfxEmberGale(v: MoveVfxContext): void {
  const { ctx, attacker, target, targetFoot, progress } = v;
  const fade = Math.sin(progress * Math.PI);

  // Swirling crimson wind ribbons from attacker toward target
  for (let strand = 0; strand < 3; strand++) {
    ctx.strokeStyle =
      strand === 0
        ? `rgba(235, 68, 44, ${0.85 * fade})`
        : strand === 1
          ? `rgba(255, 158, 62, ${0.8 * fade})`
          : `rgba(255, 226, 145, ${0.7 * fade})`;
    ctx.lineWidth = 7 - strand * 1.8;
    ctx.beginPath();
    for (let i = 0; i <= 24; i++) {
      const t = i / 24;
      if (t > clamp01(progress * 1.35)) break;
      const swirl = Math.sin(t * 11 - progress * 16 + strand * 2.1) * (32 + t * 26);
      const x = lerp(attacker.x, target.x, t);
      const y = lerp(attacker.y, target.y, t) + swirl;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // Heated vortex column around target
  if (progress > 0.25) {
    const vt = clamp01((progress - 0.25) / 0.75);
    for (let ring = 0; ring < 5; ring++) {
      const ry = targetFoot.y - ring * 30 - vt * 18;
      const rx = 42 + ring * 12 + Math.sin(progress * 14 + ring) * 8;
      ctx.strokeStyle = `rgba(255, ${100 + ring * 25}, 52, ${(1 - vt * 0.6) * fade})`;
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.ellipse(target.x, ry, rx, rx * 0.34, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // Floating glowing ash sparks
  for (let s = 0; s < 18; s++) {
    const a = s * 1.7 + progress * 8;
    const rad = 22 + ((s * 19) % 85);
    const sx = lerp(attacker.x, target.x, clamp01(progress * 1.2)) + Math.cos(a) * rad;
    const sy = target.y + Math.sin(a * 1.3) * 55 - progress * 48;
    ctx.fillStyle = `rgba(255, 210, 115, ${fade * 0.9})`;
    ctx.beginPath();
    ctx.arc(sx, sy, 3.2, 0, Math.PI * 2);
    ctx.fill();
  }
}

// 3. alpona_flame: Glowing sacred fiery chalk Alpona geometry blooms under caster.
function vfxAlponaFlame(v: MoveVfxContext): void {
  const { ctx, attacker, attackerFoot, progress } = v;
  const bloom = easeOutCubic(clamp01(progress * 1.4));
  const fade = progress < 0.75 ? 1 : (1 - progress) / 0.25;

  drawAlponaMandala(
    ctx,
    attackerFoot.x,
    attackerFoot.y,
    130 * bloom,
    50 * bloom,
    progress * 1.8,
    `rgba(255, 245, 214, ${0.95 * fade})`,
    `rgba(255, 112, 38, ${0.38 * fade})`,
    10
  );

  // Rising sacred flame pillars around Alpona rim
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2 + progress * 2.2;
    const fx = attackerFoot.x + Math.cos(angle) * 95 * bloom;
    const fy = attackerFoot.y + Math.sin(angle) * 36 * bloom;
    const flameH = (45 + Math.sin(progress * 15 + i) * 14) * fade;
    const grad = ctx.createLinearGradient(fx, fy, fx, fy - flameH);
    grad.addColorStop(0, `rgba(255, 108, 32, ${0.85 * fade})`);
    grad.addColorStop(0.6, `rgba(255, 214, 102, ${0.75 * fade})`);
    grad.addColorStop(1, 'rgba(255, 245, 200, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(fx - 10, fy);
    ctx.quadraticCurveTo(fx, fy - flameH * 1.2, fx + 10, fy);
    ctx.closePath();
    ctx.fill();
  }

  // Upward ATK/SPD empowerment shimmer over caster
  const aura = ctx.createRadialGradient(attacker.x, attacker.y, 12, attacker.x, attacker.y, 110);
  aura.addColorStop(0, `rgba(255, 232, 155, ${0.42 * fade})`);
  aura.addColorStop(1, 'rgba(255, 110, 32, 0)');
  ctx.fillStyle = aura;
  ctx.beginPath();
  ctx.arc(attacker.x, attacker.y, 110, 0, Math.PI * 2);
  ctx.fill();
}

// 4. padma_surge: Crashing translucent cyan tidal wave sweeping diagonal across target + foam droplets.
function vfxPadmaSurge(v: MoveVfxContext): void {
  const { ctx, attacker, target, targetFoot, progress } = v;
  const sweep = easeOutCubic(clamp01(progress * 1.25));
  const fade = progress < 0.72 ? 1 : (1 - progress) / 0.28;

  const wx = lerp(attacker.x, target.x + 40, sweep);
  const wy = lerp(attacker.y + 30, targetFoot.y, sweep);

  // Translucent cyan Padma river crest
  const waveGrad = ctx.createLinearGradient(wx - 110, wy - 130, wx + 60, wy + 30);
  waveGrad.addColorStop(0, `rgba(210, 252, 255, ${0.92 * fade})`);
  waveGrad.addColorStop(0.4, `rgba(45, 198, 224, ${0.82 * fade})`);
  waveGrad.addColorStop(1, `rgba(16, 98, 138, ${0.65 * fade})`);

  ctx.fillStyle = waveGrad;
  ctx.beginPath();
  ctx.moveTo(wx - 140, wy + 25);
  ctx.quadraticCurveTo(wx - 50, wy - 145, wx + 55, wy - 95);
  ctx.quadraticCurveTo(wx + 15, wy - 40, wx + 75, wy + 20);
  ctx.closePath();
  ctx.fill();

  // White river-foam crest lines
  ctx.strokeStyle = `rgba(240, 255, 255, ${0.9 * fade})`;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(wx - 120, wy + 12);
  ctx.quadraticCurveTo(wx - 42, wy - 126, wx + 52, wy - 92);
  ctx.stroke();

  // Splashing foam droplets around target
  if (progress > 0.35) {
    const dt = (progress - 0.35) / 0.65;
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const r = 20 + easeOutCubic(dt) * (65 + (i % 3) * 24);
      const dx = target.x + Math.cos(a) * r;
      const dy = target.y + Math.sin(a) * r * 0.65 + dt * dt * 45;
      ctx.fillStyle = i % 2 === 0 ? `rgba(225, 255, 255, ${1 - dt})` : `rgba(68, 218, 242, ${1 - dt})`;
      ctx.beginPath();
      ctx.arc(dx, dy, 5 * (1 - dt * 0.4), 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

// 5. lotus_pulse: Expanding concentric pink-and-teal lotus shockwave rings.
function vfxLotusPulse(v: MoveVfxContext): void {
  const { ctx, attacker, target, progress } = v;
  const beamT = clamp01(progress / 0.45);
  const cx = lerp(attacker.x, target.x, easeOutCubic(beamT));
  const cy = lerp(attacker.y, target.y, easeOutCubic(beamT));
  const fade = Math.sin(progress * Math.PI);

  // Connecting Pran energy stream
  ctx.strokeStyle = `rgba(255, 148, 198, ${0.72 * fade})`;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(attacker.x, attacker.y);
  ctx.lineTo(cx, cy);
  ctx.stroke();

  // 3 Concentric pink-and-teal lotus shockwave rings around pulse / target
  for (let rIdx = 0; rIdx < 3; rIdx++) {
    const localP = clamp01((progress - rIdx * 0.14) / 0.72);
    if (localP <= 0) continue;
    const rad = 18 + easeOutCubic(localP) * 115;
    const ringAlpha = (1 - localP) * 0.92;
    const isPink = rIdx % 2 === 0;
    drawAlponaMandala(
      ctx,
      progress > 0.35 ? target.x : cx,
      progress > 0.35 ? target.y : cy,
      rad,
      rad * 0.72,
      progress * (isPink ? 2.1 : -1.8) + rIdx,
      isPink ? `rgba(255, 156, 206, ${ringAlpha})` : `rgba(88, 238, 224, ${ringAlpha})`,
      isPink ? `rgba(255, 118, 182, ${ringAlpha * 0.32})` : `rgba(56, 214, 202, ${ringAlpha * 0.3})`,
      8
    );
  }
}

// 6. river_veil: Orbiting cyan water ribbons wrap caster + healing sparkles.
function vfxRiverVeil(v: MoveVfxContext): void {
  const { ctx, attacker, attackerFoot, progress } = v;
  const fade = Math.sin(progress * Math.PI);

  // Helical cyan water ribbons wrapping caster
  for (let r = 0; r < 2; r++) {
    ctx.strokeStyle = r === 0 ? `rgba(84, 232, 248, ${0.88 * fade})` : `rgba(168, 255, 235, ${0.82 * fade})`;
    ctx.lineWidth = r === 0 ? 9 : 5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let s = 0; s <= 28; s++) {
      const t = s / 28;
      const angle = t * Math.PI * 3.5 + progress * 9 + r * Math.PI;
      const x = attacker.x + Math.cos(angle) * (66 - t * 18);
      const y = attackerFoot.y - 10 - t * 135;
      if (s === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // Rising emerald-cyan healing sparkles
  for (let i = 0; i < 14; i++) {
    const t = (progress * 1.4 + i * 0.09) % 1;
    const sx = attacker.x + Math.sin(i * 2.4 + progress * 4) * 58;
    const sy = attackerFoot.y - t * 150;
    const sz = 6 * (1 - t * 0.5) * fade;
    ctx.fillStyle = i % 2 === 0 ? `rgba(132, 255, 210, ${fade})` : `rgba(220, 255, 255, ${fade})`;
    ctx.beginPath();
    ctx.moveTo(sx, sy - sz);
    ctx.lineTo(sx + sz * 0.6, sy);
    ctx.lineTo(sx, sy + sz);
    ctx.lineTo(sx - sz * 0.6, sy);
    ctx.closePath();
    ctx.fill();
  }
}

// 7. sundarban_fang: Jagged emerald ink-claw cross-slash across target + flying leaf shards.
function vfxSundarbanFang(v: MoveVfxContext): void {
  const { ctx, target, progress } = v;
  const slashA = clamp01(progress / 0.45);
  const slashB = clamp01((progress - 0.22) / 0.45);
  const fade = progress < 0.7 ? 1 : (1 - progress) / 0.3;

  const drawClawSet = (dir: number, t: number): void => {
    if (t <= 0) return;
    for (let c = -1; c <= 1; c++) {
      const offset = c * 24;
      const x1 = target.x - 75 * dir + offset * 0.4;
      const y1 = target.y - 68 + Math.abs(c) * 8;
      const x2 = lerp(x1, target.x + 78 * dir + offset * 0.4, easeOutCubic(t));
      const y2 = lerp(y1, target.y + 72 + Math.abs(c) * 8, easeOutCubic(t));

      // Dark Bengali ink border
      ctx.strokeStyle = `rgba(14, 28, 18, ${0.9 * fade})`;
      ctx.lineWidth = 13;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.quadraticCurveTo(target.x + offset, target.y - 8, x2, y2);
      ctx.stroke();

      // Vibrant Sundarbans emerald core
      ctx.strokeStyle = `rgba(82, 238, 124, ${0.95 * fade})`;
      ctx.lineWidth = 6;
      ctx.stroke();
    }
  };

  drawClawSet(1, slashA);
  drawClawSet(-1, slashB);

  // Flying leaf shards
  if (progress > 0.2) {
    const lt = (progress - 0.2) / 0.8;
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2 + 0.4;
      const dist = 16 + easeOutCubic(lt) * 105;
      const lx = target.x + Math.cos(a) * dist;
      const ly = target.y + Math.sin(a) * dist * 0.8;
      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(a + lt * 5);
      ctx.fillStyle = i % 2 === 0 ? `rgba(74, 208, 98, ${1 - lt})` : `rgba(182, 245, 118, ${1 - lt})`;
      ctx.beginPath();
      ctx.ellipse(0, 0, 9, 4, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
}

// 8. mangrove_bind: Rising dark-green thorny roots erupt beneath target + dust puff.
function vfxMangroveBind(v: MoveVfxContext): void {
  const { ctx, target, targetFoot, progress } = v;
  const rise = easeOutCubic(clamp01(progress * 1.6));
  const fade = progress < 0.76 ? 1 : (1 - progress) / 0.24;

  // Earth dust puffs at root eruption points
  for (let d = 0; d < 8; d++) {
    const dx = targetFoot.x + (d - 3.5) * 22;
    const dy = targetFoot.y + ((d % 2) * 8 - 4);
    ctx.fillStyle = `rgba(148, 116, 78, ${0.48 * fade * (1 - progress * 0.5)})`;
    ctx.beginPath();
    ctx.arc(dx, dy - progress * 18, 14 + progress * 14, 0, Math.PI * 2);
    ctx.fill();
  }

  // Erupting twisted mangrove roots wrapping target
  for (let r = 0; r < 5; r++) {
    const baseX = targetFoot.x + (r - 2) * 26;
    const topY = targetFoot.y - (95 + (r % 2) * 28) * rise;

    ctx.strokeStyle = `rgba(38, 66, 34, ${0.95 * fade})`;
    ctx.lineWidth = 10 - r * 0.8;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(baseX, targetFoot.y + 6);
    ctx.bezierCurveTo(
      baseX - 28,
      lerp(targetFoot.y, topY, 0.35),
      target.x + (2 - r) * 20,
      lerp(targetFoot.y, topY, 0.7),
      target.x + (r - 2) * 14,
      topY
    );
    ctx.stroke();

    // Moss highlight line
    ctx.strokeStyle = `rgba(116, 212, 102, ${0.75 * fade})`;
    ctx.lineWidth = 3;
    ctx.stroke();
  }
}

// 9. terracotta_slam: Heavy leap slam with cracked red-brick shockwave + flying clay debris.
function vfxTerracottaSlam(v: MoveVfxContext): void {
  const { ctx, targetFoot, progress } = v;
  if (progress < 0.28) return;
  const t = clamp01((progress - 0.28) / 0.72);
  const fade = 1 - t;

  // Cracked terracotta shockwave ellipse
  const rx = 32 + easeOutCubic(t) * 135;
  const ry = rx * 0.38;
  ctx.strokeStyle = `rgba(198, 78, 48, ${0.95 * fade})`;
  ctx.lineWidth = 8 * fade + 2;
  ctx.beginPath();
  ctx.ellipse(targetFoot.x, targetFoot.y, rx, ry, 0, 0, Math.PI * 2);
  ctx.stroke();

  // Jagged radial ground fissures
  ctx.strokeStyle = `rgba(52, 20, 14, ${0.9 * fade})`;
  ctx.lineWidth = 3.5;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + 0.25;
    ctx.beginPath();
    ctx.moveTo(targetFoot.x, targetFoot.y);
    const midX = targetFoot.x + Math.cos(a + 0.12) * rx * 0.55;
    const midY = targetFoot.y + Math.sin(a + 0.12) * ry * 0.55;
    ctx.lineTo(midX, midY);
    ctx.lineTo(targetFoot.x + Math.cos(a) * rx, targetFoot.y + Math.sin(a) * ry);
    ctx.stroke();
  }

  // Flying red-brick clay debris chunks
  for (let c = 0; c < 12; c++) {
    const angle = (c / 12) * Math.PI * 2;
    const dist = 20 + easeOutCubic(t) * 110;
    const cx = targetFoot.x + Math.cos(angle) * dist;
    const arc = Math.sin(t * Math.PI) * (55 + (c % 3) * 22);
    const cy = targetFoot.y + Math.sin(angle) * dist * 0.35 - arc;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(t * 7 + c);
    ctx.fillStyle = c % 2 === 0 ? `rgba(176, 68, 42, ${fade})` : `rgba(224, 126, 78, ${fade})`;
    ctx.strokeStyle = `rgba(36, 16, 12, ${fade})`;
    ctx.lineWidth = 2;
    ctx.fillRect(-7, -5, 14, 10);
    ctx.strokeRect(-7, -5, 14, 10);
    ctx.restore();
  }
}

// 10. high_voltage_monsoon: Sky darkens briefly; jagged forked yellow-cyan lightning bolt strikes vertically from top of frame (85 ms hitstop).
function vfxHighVoltageMonsoon(v: MoveVfxContext): void {
  const { ctx, width, height, target, targetFoot, progress } = v;
  const skyFade = Math.sin(progress * Math.PI);

  // Brief monsoon storm sky darkening
  ctx.fillStyle = `rgba(12, 16, 34, ${0.52 * skyFade})`;
  ctx.fillRect(0, 0, width, height);

  if (progress > 0.12 && progress < 0.85) {
    const boltFade = progress < 0.55 ? 1 : (0.85 - progress) / 0.3;
    const drawBolt = (startX: number, endX: number, endY: number, widthPx: number, seed: number): void => {
      ctx.beginPath();
      ctx.moveTo(startX, 0);
      const steps = 9;
      for (let i = 1; i < steps; i++) {
        const u = i / steps;
        const jag = Math.sin(i * 3.7 + seed + Math.floor(progress * 24)) * 34;
        ctx.lineTo(lerp(startX, endX, u) + jag, u * endY);
      }
      ctx.lineTo(endX, endY);
      ctx.strokeStyle = `rgba(92, 240, 255, ${0.85 * boltFade})`;
      ctx.lineWidth = widthPx * 2.1;
      ctx.stroke();

      ctx.strokeStyle = `rgba(255, 250, 168, ${0.98 * boltFade})`;
      ctx.lineWidth = widthPx;
      ctx.stroke();
    };

    drawBolt(target.x - 18, target.x, targetFoot.y - 10, 6, 1.2);
    drawBolt(target.x + 36, target.x + 28, target.y + 10, 3, 4.5);

    // Impact electric ground burst
    const flash = ctx.createRadialGradient(
      targetFoot.x,
      targetFoot.y - 20,
      8,
      targetFoot.x,
      targetFoot.y - 20,
      125
    );
    flash.addColorStop(0, `rgba(255, 255, 200, ${0.95 * boltFade})`);
    flash.addColorStop(0.45, `rgba(88, 236, 255, ${0.65 * boltFade})`);
    flash.addColorStop(1, 'rgba(88, 236, 255, 0)');
    ctx.fillStyle = flash;
    ctx.beginPath();
    ctx.arc(targetFoot.x, targetFoot.y - 20, 125, 0, Math.PI * 2);
    ctx.fill();
  }
}

// 11. storm_wing: High-speed diagonal slash streaks + white wind-shear ribbons.
function vfxStormWing(v: MoveVfxContext): void {
  const { ctx, attacker, target, progress } = v;
  const fade = Math.sin(progress * Math.PI);

  // High-speed wind-shear streaks crossing target
  for (let i = 0; i < 7; i++) {
    const localT = clamp01((progress - i * 0.06) / 0.55);
    if (localT <= 0) continue;
    const yOff = (i - 3) * 20;
    const sx = lerp(attacker.x, target.x - 110, 0.5) + i * 10;
    const sy = target.y - 75 + yOff;
    const ex = lerp(sx, target.x + 120, easeOutCubic(localT));
    const ey = lerp(sy, target.y + 65 + yOff, easeOutCubic(localT));

    ctx.strokeStyle = i % 2 === 0 ? `rgba(240, 252, 255, ${(1 - localT * 0.6) * fade})` : `rgba(156, 235, 255, ${fade})`;
    ctx.lineWidth = i === 3 ? 7 : 3.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.stroke();
  }

  // White razor wind ring around target
  if (progress > 0.25) {
    const rt = (progress - 0.25) / 0.75;
    ctx.strokeStyle = `rgba(235, 250, 255, ${(1 - rt) * 0.9})`;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.ellipse(target.x, target.y, 40 + rt * 95, 22 + rt * 40, -0.45, 0, Math.PI * 2);
    ctx.stroke();
  }
}

// 12. mud_bastion: Rotating terracotta shield plates lock around caster.
function vfxMudBastion(v: MoveVfxContext): void {
  const { ctx, attacker, attackerFoot, progress } = v;
  const lockT = easeOutCubic(clamp01(progress * 1.5));
  const fade = progress < 0.78 ? 1 : (1 - progress) / 0.22;

  const plates = 6;
  for (let i = 0; i < plates; i++) {
    const angle = (i / plates) * Math.PI * 2 + progress * 2.8;
    const orbitR = lerp(115, 74, lockT);
    const px = attacker.x + Math.cos(angle) * orbitR;
    const py = attacker.y + 12 + Math.sin(angle) * orbitR * 0.45;

    ctx.save();
    ctx.translate(px, py);
    ctx.globalAlpha = fade;

    // Carved Bengali terracotta shield tablet
    ctx.fillStyle = '#9e432b';
    ctx.strokeStyle = '#f2c16b';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(0, -24);
    ctx.lineTo(18, -12);
    ctx.lineTo(15, 18);
    ctx.lineTo(0, 26);
    ctx.lineTo(-15, 18);
    ctx.lineTo(-18, -12);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Inner lotus emblem
    ctx.fillStyle = '#f5deb3';
    ctx.beginPath();
    ctx.arc(0, 0, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  drawAlponaMandala(
    ctx,
    attackerFoot.x,
    attackerFoot.y,
    92 * lockT,
    36 * lockT,
    -progress,
    `rgba(235, 178, 96, ${0.85 * fade})`,
    `rgba(156, 68, 42, ${0.35 * fade})`,
    6
  );
}

// 13. shadow_slash: Deep indigo-and-crimson crescent ink-cleave cutting diagonally across enemy + void wisps.
function vfxShadowSlash(v: MoveVfxContext): void {
  const { ctx, target, progress } = v;
  const cleave = easeOutCubic(clamp01(progress * 1.4));
  const fade = progress < 0.68 ? 1 : (1 - progress) / 0.32;

  ctx.save();
  ctx.translate(target.x, target.y);
  ctx.rotate(-0.58);

  // Indigo-black ink crescent outer blade
  ctx.fillStyle = `rgba(24, 14, 42, ${0.94 * fade})`;
  ctx.beginPath();
  ctx.arc(0, 0, 105 * cleave, -1.15, 1.15);
  ctx.quadraticCurveTo(36 * cleave, 0, Math.cos(-1.15) * 105 * cleave, Math.sin(-1.15) * 105 * cleave);
  ctx.fill();

  // Crimson edge gleam
  ctx.strokeStyle = `rgba(238, 56, 98, ${0.95 * fade})`;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(0, 0, 102 * cleave, -1.1, 1.1);
  ctx.stroke();
  ctx.restore();

  // Drifting void wisps
  for (let i = 0; i < 12; i++) {
    const a = i * 0.9 + progress * 5;
    const wx = target.x + Math.cos(a) * (25 + progress * 75);
    const wy = target.y + Math.sin(a * 1.2) * 52 - progress * 25;
    ctx.fillStyle = i % 2 === 0 ? `rgba(74, 34, 122, ${0.8 * fade})` : `rgba(220, 54, 96, ${0.75 * fade})`;
    ctx.beginPath();
    ctx.arc(wx, wy, 6 * fade + 2, 0, Math.PI * 2);
    ctx.fill();
  }
}

// 14. bish_drishti: Swirling purple-black monsoon venom mist engulfs target.
function vfxBishDrishti(v: MoveVfxContext): void {
  const { ctx, target, targetFoot, progress } = v;
  const fade = Math.sin(progress * Math.PI);

  // Glowing spectral venom gaze eye above target
  const eyeY = target.y - 72;
  ctx.strokeStyle = `rgba(210, 92, 255, ${0.92 * fade})`;
  ctx.fillStyle = `rgba(38, 12, 58, ${0.88 * fade})`;
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.moveTo(target.x - 42, eyeY);
  ctx.quadraticCurveTo(target.x, eyeY - 26, target.x + 42, eyeY);
  ctx.quadraticCurveTo(target.x, eyeY + 26, target.x - 42, eyeY);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = `rgba(182, 255, 96, ${0.95 * fade})`;
  ctx.beginPath();
  ctx.ellipse(target.x, eyeY, 6, 15, 0, 0, Math.PI * 2);
  ctx.fill();

  // Engulfing purple-black monsoon venom mist clouds + bubbles
  for (let m = 0; m < 14; m++) {
    const angle = m * 1.3 + progress * 4.5;
    const rad = 24 + (m % 4) * 18;
    const mx = target.x + Math.cos(angle) * rad;
    const my = targetFoot.y - 16 - ((m * 11 + progress * 75) % 105);
    const r = 18 + (m % 3) * 8;
    const g = ctx.createRadialGradient(mx, my, 2, mx, my, r);
    g.addColorStop(0, `rgba(164, 58, 224, ${0.65 * fade})`);
    g.addColorStop(0.6, `rgba(36, 14, 52, ${0.55 * fade})`);
    g.addColorStop(1, 'rgba(24, 8, 36, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(mx, my, r, 0, Math.PI * 2);
    ctx.fill();
  }
}

// 15. spirit_wail: Distorted spectral Bengali folk-mask pulse + rippling violet rings.
function vfxSpiritWail(v: MoveVfxContext): void {
  const { ctx, attacker, target, progress } = v;
  const fade = Math.sin(progress * Math.PI);

  // Spectral Bengali Chhau/Shola folk-mask apparition pulsing from caster toward target
  const mx = lerp(attacker.x, target.x, clamp01(progress * 0.85));
  const my = lerp(attacker.y, target.y, clamp01(progress * 0.85)) - 15;
  const scale = 0.8 + progress * 0.75;

  ctx.save();
  ctx.translate(mx, my);
  ctx.scale(scale, scale);
  ctx.globalAlpha = 0.82 * fade;

  // Mask silhouette
  ctx.fillStyle = 'rgba(226, 208, 255, 0.25)';
  ctx.strokeStyle = 'rgba(196, 132, 255, 0.95)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.ellipse(0, 0, 38, 46, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Ornate folk crown & fierce glowing eyes
  ctx.beginPath();
  ctx.arc(0, -36, 22, Math.PI, 0);
  ctx.stroke();

  ctx.fillStyle = '#74f7ff';
  ctx.beginPath();
  ctx.ellipse(-14, -6, 8, 4, -0.2, 0, Math.PI * 2);
  ctx.ellipse(14, -6, 8, 4, 0.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Rippling distorted sonic violet rings
  for (let r = 0; r < 4; r++) {
    const rt = clamp01((progress - r * 0.12) / 0.65);
    if (rt <= 0) continue;
    const rad = 24 + easeOutCubic(rt) * 125;
    const cx = lerp(attacker.x, target.x, clamp01(rt * 1.1));
    const cy = lerp(attacker.y, target.y, clamp01(rt * 1.1));
    ctx.strokeStyle = `rgba(186, 118, 255, ${(1 - rt) * 0.88})`;
    ctx.lineWidth = 4;
    ctx.beginPath();
    for (let s = 0; s <= 32; s++) {
      const a = (s / 32) * Math.PI * 2;
      const wobble = Math.sin(a * 6 + progress * 18) * 6;
      const px = cx + Math.cos(a) * (rad + wobble);
      const py = cy + Math.sin(a) * (rad * 0.72 + wobble);
      if (s === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.stroke();
  }
}

// 16. kalo_borsha_crush: Storm clouds darken arena; colossal spectral crocodile jaw chomp + crimson-violet shockwave (90 ms hitstop).
function vfxKaloBorshaCrush(v: MoveVfxContext): void {
  const { ctx, width, height, target, targetFoot, progress } = v;
  const stormAlpha = Math.sin(progress * Math.PI);

  // Black Monsoon storm clouds darken arena
  const sky = ctx.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, `rgba(14, 8, 28, ${0.72 * stormAlpha})`);
  sky.addColorStop(1, `rgba(42, 12, 28, ${0.42 * stormAlpha})`);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);

  // Colossal spectral crocodile jaws clamping shut on target
  const chompT = clamp01(progress / 0.48);
  const jawGap = lerp(115, 6, easeOutCubic(chompT));
  const jawFade = progress < 0.72 ? 1 : (1 - progress) / 0.28;

  ctx.save();
  ctx.translate(target.x, target.y);
  ctx.globalAlpha = jawFade;

  const drawJaw = (isUpper: boolean): void => {
    const dir = isUpper ? -1 : 1;
    const yBase = dir * jawGap;

    ctx.fillStyle = 'rgba(34, 12, 46, 0.9)';
    ctx.strokeStyle = 'rgba(238, 64, 108, 0.95)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(-115, yBase + dir * 26);
    ctx.quadraticCurveTo(0, yBase + dir * 48, 115, yBase + dir * 20);
    ctx.lineTo(98, yBase);
    ctx.lineTo(-98, yBase);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Spectral crimson-violet fangs
    ctx.fillStyle = '#ffd6e6';
    for (let f = -4; f <= 4; f++) {
      const fx = f * 21;
      ctx.beginPath();
      ctx.moveTo(fx - 7, yBase);
      ctx.lineTo(fx, yBase - dir * 24);
      ctx.lineTo(fx + 7, yBase);
      ctx.closePath();
      ctx.fill();
    }
  };

  drawJaw(true);
  drawJaw(false);
  ctx.restore();

  // Crimson-violet shockwave explosion on jaw clamp
  if (progress >= 0.42) {
    const st = clamp01((progress - 0.42) / 0.58);
    const r = 30 + easeOutCubic(st) * 165;
    ctx.strokeStyle = `rgba(236, 56, 104, ${(1 - st) * 0.96})`;
    ctx.lineWidth = 10 * (1 - st * 0.5);
    ctx.beginPath();
    ctx.ellipse(targetFoot.x, targetFoot.y, r, r * 0.42, 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = `rgba(164, 76, 255, ${(1 - st) * 0.9})`;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.ellipse(target.x, target.y, r * 0.85, r * 0.85, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
}
