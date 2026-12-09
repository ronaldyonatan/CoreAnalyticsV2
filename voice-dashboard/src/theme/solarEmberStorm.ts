import { noise, smooth } from './solarTexture';

const TAU = Math.PI * 2;
const SURFACE_RADIUS = .255;

type Prominence = {
  angle: number;
  span: number;
  height: number;
  bend: number;
};

type Filament = {
  offset: number;
  phase: number;
  lift: number;
  weight: number;
  crest: number;
  span: number;
  curl: number;
  turbulence: number;
  color: string;
};

type StormFilament = Filament & {
  ignite: number;
  dim: number;
  tip: number;
  peelAt: number;
  drift: number;
};

type Storm = Prominence & {
  start: number;
  duration: number;
  strength: number;
  shear: number;
  returnGlow: number;
  filaments: StormFilament[];
  embers: ReturnType<typeof makeEmber>[];
};

function randomBetween(low: number, high: number) {
  return low + (high - low) * Math.random();
}

const plasmaColors = ['#ffba6b', '#ff8f51', '#ffe2a1', '#ffd595'];

function makeFilament(): Filament {
  return {
    offset: randomBetween(-1, 1),
    phase: randomBetween(0, TAU),
    lift: randomBetween(.41, 1.04),
    weight: randomBetween(.26, 1),
    crest: randomBetween(.26, .72),
    span: randomBetween(.46, 1.40),
    curl: randomBetween(-1.05, .85),
    turbulence: randomBetween(.15, 1),
    color: plasmaColors[Math.floor(randomBetween(0, plasmaColors.length))],
  };
}

function makeEmber(strength: number) {
  return {
    direction: randomBetween(-.68, .68),
    speed: randomBetween(.018, .069 + strength * .064),
    turn: randomBetween(-.51, .56),
    birth: randomBetween(.10, .69),
    life: randomBetween(.17, .46),
    size: randomBetween(.00055, .0019),
    trail: randomBetween(.004, .018),
    color: Math.random() < .16 ? '#fff3c6' : '#ffad60',
  };
}

function makeStorm(time: number, first = false): Storm {
  const size = Math.random();
  const height = size < .33 ? randomBetween(.036, .074)
    : size < .80 ? randomBetween(.088, .143)
    : randomBetween(.162, .202);
  const strength = height / .202;
  const shear = randomBetween(.23, .63) * (Math.random() < .5 ? -1 : 1);
  const filaments = Array.from({ length: Math.round(randomBetween(9, 15) + 20 * strength) }, () => {
    const thread = makeFilament();
    return {
      ...thread,
      offset: thread.offset * randomBetween(.65, 2.1),
      ignite: randomBetween(0, .25),
      dim: randomBetween(.41, .76),
      tip: Math.random() < .39 ? 1 : randomBetween(.44, .92),
      peelAt: randomBetween(.27, .69),
      drift: randomBetween(.013, .048),
    };
  });
  return {
    start: time + (first ? randomBetween(4, 6) : randomBetween(13, 37)),
    duration: randomBetween(3.1, 4.6) + 4.8 * strength,
    angle: randomBetween(0, TAU),
    span: randomBetween(.22, .64) + strength * .32,
    height,
    bend: shear * .73,
    strength,
    shear,
    returnGlow: randomBetween(.09, .62),
    filaments,
    embers: Array.from({ length: Math.round(randomBetween(5, 13) + 38 * strength) }, () => makeEmber(strength)),
  };
}

// Sample the same flare when the orb moves between workspace screens.
let solarTime = 0;
let lastSolarFrame = 0;
let storm: Storm | undefined;
let surface: HTMLCanvasElement | undefined;
let surfaceRequested = false;
let surfaceReadyAt = 0;

function makeSurface() {
  const texture = document.createElement('canvas');
  const size = 256;
  texture.width = texture.height = size;
  const context = texture.getContext('2d');
  if (!context) return;
  const pixels = context.createImageData(size, size);
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      const x = column / size;
      const y = row / size;
      const u = x * 4.6 + noise(x * 3.8 + 8, y * 3.8) * 1.7;
      const v = y * 4.6 + noise(x * 3.8, y * 3.8 + 5) * 1.7;
      const gas = noise(u, v) * .38 + noise(u * 3.1, v * 2.7) * .27 +
        noise(u * 9.5, v * 8.4) * .23 + noise(u * 23, v * 21) * .12;
      const light = smooth(.15, .87, gas);
      const index = (row * size + column) * 4;
      pixels.data[index] = 127 + 128 * light;
      pixels.data[index + 1] = 45 + 164 * light;
      pixels.data[index + 2] = 34 + 106 * light;
      pixels.data[index + 3] = 235;
    }
  }
  context.putImageData(pixels, 0, 0);
  surface = texture;
  surfaceReadyAt = performance.now() / 1000;
}

function drawSurface(context: CanvasRenderingContext2D, now: number) {
  if (!surfaceRequested) {
    surfaceRequested = true;
    window.setTimeout(makeSurface, 140);
  }
  if (!surface) return;
  context.save();
  context.beginPath();
  context.arc(0, 0, SURFACE_RADIUS - .002, 0, TAU);
  context.clip();
  context.rotate(Math.sin(solarTime * .019) * .19);
  context.globalAlpha = .53 * smooth(surfaceReadyAt, surfaceReadyAt + .65, now);
  context.drawImage(surface, -.323 + .012 * Math.sin(solarTime * .066), -.321, .645, .645);

  const light = context.createRadialGradient(-.083, -.11, .015, -.037, -.036, .335);
  light.addColorStop(0, 'rgba(255, 234, 169, .37)');
  light.addColorStop(.61, 'transparent');
  light.addColorStop(1, 'rgba(102, 30, 41, .42)');
  context.globalAlpha = 1;
  context.fillStyle = light;
  context.fillRect(-.27, -.27, .54, .54);
  context.restore();
}

function traceLoop(
  context: CanvasRenderingContext2D, loop: Prominence, thread: Filament, height: number,
  from = 0, to = 1, detached = 0,
) {
  const steps = Math.max(6, Math.ceil((to - from) * 26));
  const phase = thread.phase + solarTime * .5;
  const lift = loop.height * height * thread.lift;
  context.beginPath();
  for (let index = 0; index <= steps; index++) {
    const u = from + (to - from) * index / steps;
    const side = u < thread.crest ? u / thread.crest : (1 - u) / (1 - thread.crest);
    const arch = Math.max(0, Math.sin(Math.PI * .5 * side)) ** .93;
    const sway = .10 * Math.sin(u * TAU + phase) +
      (.035 + .061 * thread.turbulence) * Math.sin(u * 2 * TAU - phase * .74);
    const curl = thread.curl * arch * (u - thread.crest);
    const angle = loop.angle + (u - .5) * loop.span * thread.span + thread.offset * .09 +
      arch * ((loop.bend + sway + curl) * height + thread.offset * .13);
    const radius = SURFACE_RADIUS - .006 + detached * (.65 + .35 * u) + arch * (
      lift * (1 + .062 * thread.turbulence * Math.sin(u * 3 * TAU + phase)) +
      .009 * Math.sin(u * TAU + thread.phase)
    );
    const x = Math.cos(angle) * radius;
    const y = Math.sin(angle) * radius;
    if (index === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  }
}

function stroke(context: CanvasRenderingContext2D, width: number, color: string, alpha: number) {
  context.lineWidth = width;
  context.strokeStyle = color;
  context.globalAlpha = alpha;
  context.stroke();
}

function drawFlareGlow(context: CanvasRenderingContext2D, angle: number, intensity: number, radius: number, altitude = 0) {
  const distance = SURFACE_RADIUS + altitude;
  context.save();
  context.translate(Math.cos(angle) * distance, Math.sin(angle) * distance);
  context.rotate(angle);
  context.scale(1.13, .83);
  const glow = context.createRadialGradient(-radius * .17, 0, 0, 0, 0, radius);
  glow.addColorStop(0, '#fff9dd');
  glow.addColorStop(.16, 'rgba(255, 222, 155, .88)');
  glow.addColorStop(.42, 'rgba(255, 154, 75, .41)');
  glow.addColorStop(.72, 'rgba(246, 94, 43, .12)');
  glow.addColorStop(1, 'transparent');
  context.fillStyle = glow;
  context.globalAlpha = intensity;
  context.fillRect(-radius, -radius, radius * 2, radius * 2);
  context.restore();
}

function drawEruption(context: CanvasRenderingContext2D, event: Storm, progress: number) {
  const height = .18 + .82 * smooth(.01, .52, progress);
  const heat = smooth(0, .18, progress) * (1 - smooth(.31, .93, progress));
  const glowRadius = .026 + .029 * event.strength;
  drawFlareGlow(context, event.angle - event.span / 2, heat * .93, glowRadius);
  drawFlareGlow(context, event.angle + event.span / 2, heat * event.returnGlow, glowRadius * .73);
  const tiltedLoop = {
    angle: event.angle,
    span: event.span,
    height: event.height,
    bend: event.bend + event.shear * smooth(.19, .83, progress) * .44,
  };
  const plumeGlow = smooth(.14, .48, progress) * (1 - smooth(.49, .90, progress));
  drawFlareGlow(context, event.angle + tiltedLoop.bend * height, plumeGlow * (.16 + .30 * event.strength),
    glowRadius * 1.14, event.height * height * .62);

  for (const thread of event.filaments) {
    const fade = (1 - smooth(thread.dim, 1, progress)) * smooth(thread.ignite, thread.ignite + .18, progress);
    if (fade <= 0) continue;
    const localHeight = height * (.63 + .37 * smooth(thread.ignite, thread.ignite + .38, progress));
    traceLoop(context, tiltedLoop, thread, localHeight, 0, thread.tip);
    stroke(context, .015 + event.strength * .011, '#ff7638', fade * .056 * thread.weight);
    stroke(context, .005, '#ffb164', fade * .14 * thread.weight);
    stroke(context, .0011 + thread.weight * .0015, thread.color, fade * thread.weight * .59);

    const front = (progress - thread.ignite) / (.42 + .21 * thread.turbulence);
    const hotStart = Math.max(0, front - .24);
    const hotEnd = Math.min(thread.tip, front + .07);
    if (hotStart < hotEnd) {
      traceLoop(context, tiltedLoop, thread, localHeight, hotStart, hotEnd);
      stroke(context, .0017, '#fff2cb', fade * .60 * thread.weight);
    }

    // Threads tear at different heights and continue to drift along the flare.
    const peel = smooth(thread.peelAt, thread.peelAt + .28, progress);
    const fragment = peel * (1 - smooth(thread.peelAt + .13, 1, progress));
    if (fragment <= 0 || thread.tip < .60) continue;
    const drifted = {
      ...tiltedLoop,
      angle: event.angle + event.shear * peel,
      span: event.span * (.93 + thread.turbulence * .33 * peel),
    };
    traceLoop(context, drifted, thread, localHeight * .73, .09 + .35 * peel, thread.tip, thread.drift * peel);
    stroke(context, .008, '#ff8550', fragment * .06);
    stroke(context, .0009 + thread.weight * .0012, thread.color, fragment * thread.weight * .45);
  }
  for (const ember of event.embers) {
    const age = (progress - ember.birth) / ember.life;
    if (age <= 0 || age >= 1) continue;
    const angle = event.angle + ember.direction + age * (ember.turn + event.shear * .53);
    const distance = SURFACE_RADIUS + event.height * (.16 + ember.birth * .56) + Math.sin(age * Math.PI / 2) * ember.speed;
    const x = Math.cos(angle);
    const y = Math.sin(angle);
    context.beginPath();
    const tail = distance - ember.trail * (.48 + age);
    context.moveTo(x * tail + y * ember.turn * .012, y * tail - x * ember.turn * .012);
    context.lineTo(x * distance, y * distance);
    stroke(context, ember.size, ember.color, smooth(0, .20, age) * (1 - smooth(.46, 1, age)) * .88);
  }
}

export function drawSolarEmber(context: CanvasRenderingContext2D, now: number, moving: boolean) {
  const { width, height } = context.canvas;
  if (moving && now > lastSolarFrame) {
    solarTime += Math.min(.064, now - (lastSolarFrame || now));
    lastSolarFrame = now;
    if (!storm) storm = makeStorm(solarTime, true);
    else if (solarTime > storm.start + storm.duration) storm = makeStorm(solarTime);
  }
  context.clearRect(0, 0, width, height);
  context.save();
  context.translate(width / 2, height / 2);
  const diameter = Math.min(width, height);
  context.scale(diameter, diameter);
  drawSurface(context, now);
  context.globalCompositeOperation = 'lighter';
  context.lineCap = 'round';
  if (storm && solarTime > storm.start && solarTime < storm.start + storm.duration) {
    drawEruption(context, storm, (solarTime - storm.start) / storm.duration);
  }
  context.restore();
}
