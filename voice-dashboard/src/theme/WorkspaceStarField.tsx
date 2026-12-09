import { useCallback, useMemo, useRef } from 'react';
import { useTheme } from './ThemeContext';
import { useThemeCanvas } from './useThemeCanvas';

function makeStars() {
  return Array.from({ length: 1200 }, () => {
    const angle = Math.random() * Math.PI * 2;
    const depth = Math.random() * 2 - 1;
    const radius = 3 + Math.random() * 6;
    const plane = Math.sqrt(1 - depth * depth) * radius;
    return {
      x: Math.cos(angle) * plane,
      y: Math.sin(angle) * plane,
      z: depth * radius,
      size: .5 + Math.pow(Math.random(), 3) * 2.3,
      opacity: .3 + Math.random() * .7,
    };
  });
}

function starSprite(color: string) {
  const sprite = document.createElement('canvas');
  sprite.width = sprite.height = 16;
  const context = sprite.getContext('2d');
  if (!context) return sprite;
  const light = context.createRadialGradient(8, 8, 0, 8, 8, 8);
  light.addColorStop(0, '#fff');
  light.addColorStop(.23, color);
  light.addColorStop(.48, `${color}70`);
  light.addColorStop(1, 'transparent');
  context.fillStyle = light;
  context.fillRect(0, 0, 16, 16);
  return sprite;
}

/** Rotate one projected starfield across themes and workspace handoffs. */
export default function WorkspaceStarField({ paused }: { paused: boolean }) {
  const { theme, isStaticTheme } = useTheme();
  const stars = useMemo(makeStars, []);
  const naturalMotion = theme.id !== 'cosmic-black';
  const sprite = useMemo(() => starSprite(naturalMotion ? theme.three.star : theme.login.starColor), [naturalMotion, theme]);
  const motion = useRef({ elapsed: 0, last: 0, roll: 0 });
  const draw = useCallback((context: CanvasRenderingContext2D, now: number, moving: boolean) => {
    const { width, height } = context.canvas;
    const clock = motion.current;
    const delta = moving ? Math.min(.06, now - (clock.last || now)) : 0;
    clock.last = now;
    clock.elapsed += delta;
    clock.roll -= delta * .075 * (naturalMotion ? 1 + .22 * Math.sin(clock.elapsed * .041) : 1);
    const sin = Math.sin(clock.roll);
    const cos = Math.cos(clock.roll);
    const yaw = naturalMotion ? .10 * Math.sin(clock.elapsed * .027) : 0;
    const pitch = naturalMotion ? .08 * Math.sin(clock.elapsed * .039) : 0;
    const focal = height / (2 * Math.tan(26 * Math.PI / 180));
    const scale = Math.min(1.35, height / 640);
    const brightness = naturalMotion ? Math.max(theme.login.starOpacity, .7) : theme.login.starOpacity;

    context.clearRect(0, 0, width, height);
    for (const star of stars) {
      const x = star.x * cos - star.y * sin;
      const y = star.x * sin + star.y * cos;
      const distance = 11 - star.z + x * yaw + y * pitch;
      const screenX = width / 2 + (x + star.z * yaw) * focal / distance;
      const screenY = height / 2 - (y + star.z * pitch - 1.3) * focal / distance;
      if (screenX < -5 || screenX > width + 5 || screenY < -5 || screenY > height + 5) continue;
      const size = Math.min(5.8, Math.max(1.35, star.size * scale * 14 / distance));
      context.globalAlpha = brightness * star.opacity * Math.min(1, 12 / distance);
      context.drawImage(sprite, screenX - size / 2, screenY - size / 2, size, size);
    }
    context.globalAlpha = 1;
  }, [naturalMotion, sprite, stars, theme]);
  const canvas = useThemeCanvas(draw, paused || isStaticTheme, 1600, 1000);
  return <canvas ref={canvas} className="core-workspace-starfield" aria-hidden="true" />;
}
