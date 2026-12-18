"use client";

import * as React from "react";
import { rgbaString, sceneColors } from "@/lib/design-tokens";

export type SceneGrade = "password" | "email-otp" | "magic-link";

interface GradePalette {
  key: [number, number, number];
  rim: [number, number, number];
  streak: [number, number, number];
  core: [number, number, number];
}

const GRADE_PALETTES: Record<SceneGrade, GradePalette> = {
  // Warm tungsten amber + crimson halation
  password: {
    key: [217, 45, 39],
    rim: [229, 122, 53],
    streak: [255, 196, 130],
    core: [255, 232, 198],
  },
  // Cool cyan-teal anamorphic grade
  "email-otp": {
    key: [44, 181, 172],
    rim: [91, 141, 239],
    streak: [158, 236, 230],
    core: [220, 248, 246],
  },
  // Deep magenta-violet nocturnal grade
  "magic-link": {
    key: [155, 109, 240],
    rim: [224, 91, 154],
    streak: [236, 168, 214],
    core: [248, 226, 244],
  },
};

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpRgb(
  a: [number, number, number],
  b: [number, number, number],
  t: number,
): [number, number, number] {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

function rgba(rgb: [number, number, number], alpha: number): string {
  return rgbaString(rgb, alpha);
}

export function CinematicScene({
  grade = "password",
  compact = false,
}: {
  grade?: SceneGrade;
  compact?: boolean;
}) {
  const sceneCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const waveformCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const vectorCanvasRef = React.useRef<HTMLCanvasElement | null>(null);

  const gradeRef = React.useRef<SceneGrade>(grade);
  const currentPaletteRef = React.useRef<GradePalette>(GRADE_PALETTES[grade]);
  const typingEnergyRef = React.useRef(0);

  React.useEffect(() => {
    gradeRef.current = grade;
  }, [grade]);

  React.useEffect(() => {
    const onTyping = () => {
      typingEnergyRef.current = Math.min(1, typingEnergyRef.current + 0.45);
    };
    window.addEventListener("codec:auth-typing", onTyping);
    return () => window.removeEventListener("codec:auth-typing", onTyping);
  }, []);

  React.useEffect(() => {
    const canvas = sceneCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;

    const prefersReduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let rafId = 0;
    let lastFrameTime = 0;
    const frameInterval = 1000 / 30; // Cap at 30fps
    let t = 4.2;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = Math.max(1, Math.floor(rect.width * dpr));
      const h = Math.max(1, Math.floor(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
    };

    const drawSceneFrame = (time: number) => {
      const w = canvas.width;
      const h = canvas.height;
      if (w < 2 || h < 2) return;

      const target = GRADE_PALETTES[gradeRef.current];
      const cur = currentPaletteRef.current;
      // 200ms dissolve smoothing (~0.18 per 30fps step)
      const mix = prefersReduced ? 1 : 0.18;
      currentPaletteRef.current = {
        key: lerpRgb(cur.key, target.key, mix),
        rim: lerpRgb(cur.rim, target.rim, mix),
        streak: lerpRgb(cur.streak, target.streak, mix),
        core: lerpRgb(cur.core, target.core, mix),
      };
      const pal = currentPaletteRef.current;

      // Gentle camera drift parallax
      const driftX = Math.sin(time * 0.18) * w * 0.035;
      const driftY = Math.cos(time * 0.14) * h * 0.025;

      // Base film negative exposure
      ctx.fillStyle = sceneColors.floor;
      ctx.fillRect(0, 0, w, h);

      // Deep warm/cool key light bloom
      const keyX = w * 0.34 + driftX;
      const keyY = h * 0.44 + driftY;
      const keyGrad = ctx.createRadialGradient(
        keyX,
        keyY,
        0,
        keyX,
        keyY,
        Math.max(w, h) * 0.62,
      );
      keyGrad.addColorStop(0, rgba(pal.key, 0.32));
      keyGrad.addColorStop(0.45, rgba(pal.rim, 0.12));
      keyGrad.addColorStop(1, sceneColors.floorClear);
      ctx.fillStyle = keyGrad;
      ctx.fillRect(0, 0, w, h);

      // Secondary counter-rim bloom
      const rimX = w * 0.62 - driftX * 0.6;
      const rimY = h * 0.36 - driftY * 0.5;
      const rimGrad = ctx.createRadialGradient(
        rimX,
        rimY,
        0,
        rimX,
        rimY,
        Math.max(w, h) * 0.44,
      );
      rimGrad.addColorStop(0, rgba(pal.rim, 0.2));
      rimGrad.addColorStop(0.55, rgba(pal.key, 0.05));
      rimGrad.addColorStop(1, sceneColors.floorClear);
      ctx.fillStyle = rimGrad;
      ctx.fillRect(0, 0, w, h);

      // Anamorphic horizontal light streaks with soft halation
      ctx.save();
      ctx.globalCompositeOperation = "screen";

      const streaks = [
        { yRatio: 0.41, amp: 0.03, speed: 0.25, width: 0.9, alpha: 0.26, thick: 2.5 },
        { yRatio: 0.45, amp: 0.02, speed: -0.19, width: 0.72, alpha: 0.18, thick: 1.5 },
        { yRatio: 0.52, amp: 0.025, speed: 0.14, width: 0.58, alpha: 0.13, thick: 1.2 },
      ];

      for (const s of streaks) {
        const sy = h * s.yRatio + Math.sin(time * s.speed + s.yRatio * 10) * h * s.amp + driftY * 0.5;
        const sx = w * 0.38 + Math.cos(time * s.speed * 0.8) * w * 0.08 + driftX;
        const halfW = w * s.width * 0.5;

        // Wide anamorphic halation halo
        const halo = ctx.createLinearGradient(sx - halfW, sy, sx + halfW, sy);
        halo.addColorStop(0, sceneColors.clear);
        halo.addColorStop(0.35, rgba(pal.key, s.alpha * 0.45));
        halo.addColorStop(0.5, rgba(pal.streak, s.alpha * 0.9));
        halo.addColorStop(0.65, rgba(pal.key, s.alpha * 0.45));
        halo.addColorStop(1, sceneColors.clear);

        ctx.fillStyle = halo;
        ctx.fillRect(sx - halfW, sy - s.thick * 10, halfW * 2, s.thick * 20);

        // Crisp optical core
        const core = ctx.createLinearGradient(sx - halfW * 0.6, sy, sx + halfW * 0.6, sy);
        core.addColorStop(0, sceneColors.clear);
        core.addColorStop(0.5, rgba(pal.core, s.alpha * 1.4));
        core.addColorStop(1, sceneColors.clear);
        ctx.fillStyle = core;
        ctx.fillRect(sx - halfW * 0.6, sy - s.thick, halfW * 1.2, s.thick * 2);
      }

      // Soft bokeh / specular highlights
      const points = [
        { x: 0.28, y: 0.43, r: 44, phase: 0.4 },
        { x: 0.46, y: 0.46, r: 64, phase: 1.9 },
        { x: 0.57, y: 0.39, r: 30, phase: 3.1 },
      ];
      for (const pt of points) {
        const px = w * pt.x + Math.sin(time * 0.22 + pt.phase) * w * 0.02 + driftX * 0.8;
        const py = h * pt.y + Math.cos(time * 0.17 + pt.phase) * h * 0.02 + driftY * 0.8;
        const g = ctx.createRadialGradient(px, py, 0, px, py, pt.r);
        g.addColorStop(0, rgba(pal.core, 0.28));
        g.addColorStop(0.3, rgba(pal.streak, 0.14));
        g.addColorStop(1, sceneColors.clear);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(px, py, pt.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // Edge vignette baked into frame
      const vig = ctx.createRadialGradient(
        w * 0.42,
        h * 0.46,
        Math.min(w, h) * 0.18,
        w * 0.5,
        h * 0.5,
        Math.max(w, h) * 0.72,
      );
      vig.addColorStop(0, sceneColors.clear);
      vig.addColorStop(1, sceneColors.vignette);
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, w, h);

      // Update live Luma Waveform & Vectorscope
      drawWaveform(time, pal);
      drawVectorscope(time, pal);
    };

    const drawWaveform = (time: number, pal: GradePalette) => {
      const wf = waveformCanvasRef.current;
      if (!wf) return;
      const wCtx = wf.getContext("2d");
      if (!wCtx) return;

      const w = wf.width;
      const h = wf.height;
      wCtx.clearRect(0, 0, w, h);

      // Graticule lines (0, 50, 100 IRE)
      wCtx.strokeStyle = sceneColors.gridLine;
      wCtx.lineWidth = 1;
      for (const y of [h * 0.2, h * 0.5, h * 0.82]) {
        wCtx.beginPath();
        wCtx.moveTo(0, y);
        wCtx.lineTo(w, y);
        wCtx.stroke();
      }

      const energy = typingEnergyRef.current;
      const cols = 64;
      const stepX = w / cols;

      for (let i = 0; i < cols; i += 1) {
        const nx = i / cols;
        const base =
          0.28 +
          0.32 * Math.exp(-Math.pow((nx - 0.42) * 3.2, 2)) +
          0.14 * Math.sin(nx * 14 + time * 1.4) +
          energy * 0.22 * Math.sin(nx * 26 - time * 6);
        const clamped = Math.max(0.06, Math.min(0.92, base));
        const yTop = h * (0.9 - clamped * 0.72);
        const yBot = h * (0.92 - clamped * 0.22);

        wCtx.strokeStyle = rgba(pal.streak, 0.55 + energy * 0.3);
        wCtx.lineWidth = Math.max(1, stepX * 0.55);
        wCtx.beginPath();
        wCtx.moveTo(i * stepX + stepX * 0.5, yBot);
        wCtx.lineTo(i * stepX + stepX * 0.5, yTop);
        wCtx.stroke();
      }
    };

    const drawVectorscope = (time: number, pal: GradePalette) => {
      const vc = vectorCanvasRef.current;
      if (!vc) return;
      const vCtx = vc.getContext("2d");
      if (!vCtx) return;

      const w = vc.width;
      const h = vc.height;
      const cx = w / 2;
      const cy = h / 2;
      const r = Math.min(cx, cy) - 4;

      vCtx.clearRect(0, 0, w, h);

      // Outer graticule + crosshairs
      vCtx.strokeStyle = sceneColors.waveBaseline;
      vCtx.lineWidth = 1;
      vCtx.beginPath();
      vCtx.arc(cx, cy, r, 0, Math.PI * 2);
      vCtx.stroke();

      vCtx.beginPath();
      vCtx.moveTo(cx - r, cy);
      vCtx.lineTo(cx + r, cy);
      vCtx.moveTo(cx, cy - r);
      vCtx.lineTo(cx, cy + r);
      vCtx.stroke();

      // Chroma cluster trace shifted toward the active grade hue
      const baseAngle =
        gradeRef.current === "password"
          ? -0.45
          : gradeRef.current === "email-otp"
            ? 2.4
            : 1.15;
      const energy = typingEnergyRef.current;

      vCtx.fillStyle = rgba(pal.streak, 0.72);
      for (let i = 0; i < 28; i += 1) {
        const angle = baseAngle + Math.sin(time * 0.9 + i * 0.7) * 0.55;
        const dist =
          r *
          (0.24 +
            0.34 * ((Math.sin(i * 2.1 + time * 1.1) + 1) * 0.5) +
            energy * 0.18);
        const px = cx + Math.cos(angle) * dist;
        const py = cy + Math.sin(angle) * dist;
        vCtx.fillRect(px - 1, py - 1, 2, 2);
      }
    };

    resize();
    drawSceneFrame(t);

    if (prefersReduced) {
      window.addEventListener("resize", resize);
      return () => window.removeEventListener("resize", resize);
    }

    const loop = (now: number) => {
      rafId = window.requestAnimationFrame(loop);
      if (typeof document !== "undefined" && document.hidden) return;
      if (now - lastFrameTime < frameInterval) return;
      lastFrameTime = now;
      t += 0.033;
      typingEnergyRef.current = Math.max(0, typingEnergyRef.current * 0.88);
      resize();
      drawSceneFrame(t);
    };

    rafId = window.requestAnimationFrame(loop);
    window.addEventListener("resize", resize);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return (
    <div className="relative h-full w-full overflow-hidden bg-canvas">
      <canvas
        ref={sceneCanvasRef}
        aria-hidden="true"
        className="absolute inset-0 h-full w-full"
      />
      <div
        aria-hidden="true"
        className="cutting-room-grain pointer-events-none absolute inset-0"
      />

      {/* Subtle safe-area guides */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-5 border border-white/[0.06] sm:inset-8"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-9 border border-dashed border-white/[0.04] sm:inset-14"
      />

      {/* Lower-left Live Scopes: Luma Waveform + Vectorscope */}
      {!compact ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute bottom-8 left-8 z-10 flex items-end gap-2.5"
        >
          <div className="rounded-md border border-white/10 bg-canvas/80 p-1.5">
            <canvas ref={waveformCanvasRef} width={144} height={58} className="block" />
            <span className="mt-1 block font-mono text-xs uppercase tracking-widest text-muted-foreground">
              LUMA
            </span>
          </div>
          <div className="rounded-md border border-white/10 bg-canvas/80 p-1.5">
            <canvas ref={vectorCanvasRef} width={58} height={58} className="block" />
            <span className="mt-1 block text-center font-mono text-xs uppercase tracking-widest text-muted-foreground">
              VEC
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
