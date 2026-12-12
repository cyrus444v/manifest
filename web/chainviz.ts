// "Living chain": every receipt is a glowing node, linked in chain order. Plain canvas 2D.
// A node whose checks fail turns red and flickers, and its outgoing link breaks.
export type VizNode = { decision: "ALLOWED" | "BLOCKED" | "HELD" | "INVALID"; broken: boolean; label: string };
type Viz = { setNodes(nodes: VizNode[]): void; highlight(i: number | null): void; destroy(): void };
type P = { x: number; y: number; s: number; z: number };

const COLOR: Record<VizNode["decision"], string> = { ALLOWED: "61,220,132", BLOCKED: "255,77,77", HELD: "232,197,106", INVALID: "255,42,42" };
const BROKEN = "255,42,42";

export function createChainViz(canvas: HTMLCanvasElement, opts: { onHover(i: number | null): void; onClick(i: number): void; reducedMotion: boolean }): Viz {
  const ctx = canvas.getContext("2d")!;
  let nodes: VizNode[] = [];
  let seeds: { a: number; b: number; c: number }[] = [];
  let proj: P[] = [];
  let hover: number | null = null, outside: number | null = null;
  let w = 0, h = 0, raf = 0, born = performance.now();
  const t0 = performance.now();
  const dust = Array.from({ length: 46 }, () => ({ x: Math.random(), y: Math.random(), z: Math.random(), v: 0.2 + Math.random() }));

  const resize = () => {
    const r = canvas.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = r.width; h = r.height;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (opts.reducedMotion) draw(0);
  };
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);

  // Chain laid out on a slowly turning helix: chain order stays readable, depth gives the "brain" feel.
  function layout(time: number): P[] {
    const n = nodes.length, rot = opts.reducedMotion ? 0.5 : time * 0.00012, wide = w > 900;
    const cx = wide ? w * 0.7 : w * 0.5, cy = h * 0.5;
    const R = wide ? w * 0.23 : w * 0.4, turns = Math.max(1.6, n / 9);
    return nodes.map((_, i) => {
      const k = n > 1 ? i / (n - 1) : 0.5, sd = seeds[i];
      const wob = opts.reducedMotion ? 0 : 1;
      const ang = k * turns * Math.PI * 2 + rot;
      const x0 = (k - 0.5) * 2 * R + Math.sin(time * 0.0007 + sd.a) * 6 * wob;
      const y0 = Math.sin(ang) * h * 0.24 + Math.cos(time * 0.0009 + sd.b) * 5 * wob + sd.c * 14;
      const z0 = Math.cos(ang) * R * 0.55;
      // gentle tilt around Y so the whole cluster drifts
      const tilt = Math.sin(rot * 0.7) * 0.25, x = x0 * Math.cos(tilt) - z0 * Math.sin(tilt), z = x0 * Math.sin(tilt) + z0 * Math.cos(tilt);
      const s = 520 / (520 + z);
      const k2 = 0.8 + 0.2 * s; // mild perspective so the cluster stays in frame
      return { x: cx + x * k2, y: cy + y0 * k2, s, z };
    });
  }

  function glow(p: P, rgb: string, a: number, r: number) {
    const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r * 3.6);
    g.addColorStop(0, `rgba(${rgb},${0.55 * a})`); g.addColorStop(1, `rgba(${rgb},0)`);
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y, r * 3.6, 0, 7); ctx.fill();
    ctx.fillStyle = `rgba(${rgb},${a})`; ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 7); ctx.fill();
    ctx.fillStyle = `rgba(255,255,255,${0.7 * a})`; ctx.beginPath(); ctx.arc(p.x, p.y, r * 0.38, 0, 7); ctx.fill();
  }

  function draw(time: number) {
    ctx.clearRect(0, 0, w, h);
    const still = opts.reducedMotion;
    // dust
    for (const d of dust) {
      const x = ((d.x + (still ? 0 : time * 0.000004 * d.v)) % 1) * w, y = d.y * h;
      ctx.fillStyle = `rgba(255,255,255,${0.04 + d.z * 0.08})`;
      ctx.fillRect(x, y, 1 + d.z, 1 + d.z);
    }
    if (!nodes.length) return;
    proj = layout(time);
    const flick = () => (still ? 1 : 0.55 + Math.random() * 0.45);
    const intro = still ? 1 : Math.min(1, (performance.now() - born) / 1400);
    const visible = Math.ceil(intro * nodes.length);

    // faint neural cross-links between nearby, non-adjacent receipts (depth only, not the chain)
    ctx.lineWidth = 0.6;
    for (let i = 0; i < visible; i++) for (let j = i + 2; j < visible; j++) {
      const a = proj[i], b = proj[j], d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d < 120) { ctx.strokeStyle = `rgba(255,255,255,${0.07 * (1 - d / 120)})`; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
    }
    // links
    for (let i = 0; i < Math.min(visible, nodes.length) - 1; i++) {
      const a = proj[i], b = proj[i + 1];
      if (nodes[i].broken) {
        // broken link: two red stubs with a gap in the middle
        const f = flick(), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        ctx.strokeStyle = `rgba(${BROKEN},${0.85 * f})`; ctx.lineWidth = 2.2; ctx.setLineDash([5, 4]);
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(a.x + (mx - a.x) * 0.62, a.y + (my - a.y) * 0.62);
        ctx.moveTo(b.x + (mx - b.x) * 0.62, b.y + (my - b.y) * 0.62); ctx.lineTo(b.x, b.y); ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = `rgba(${BROKEN},${f})`; ctx.font = "600 13px 'IBM Plex Mono', ui-monospace, monospace"; ctx.textAlign = "center";
        ctx.fillText("× CHAIN BROKEN", mx, my - 10);
      } else {
        ctx.strokeStyle = `rgba(255,255,255,${0.10 + 0.12 * Math.min(a.s, b.s)})`; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
    }
    // pulse running along intact segments of the chain
    if (!still && nodes.length > 1) {
      const pos = ((time * 0.0022) % (nodes.length - 1 + 2)) - 1;
      for (const off of [0, -0.12, -0.24]) {
        const q = pos + off, i = Math.floor(q);
        if (i < 0 || i >= nodes.length - 1 || nodes[i].broken) continue;
        const f = q - i, a = proj[i], b = proj[i + 1];
        glow({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, s: 1, z: 0 }, "255,255,255", off === 0 ? 0.9 : 0.35, off === 0 ? 1.8 : 1.2);
      }
    }
    // nodes, far ones first
    const order = proj.map((p, i) => i).filter((i) => i < visible).sort((x, y) => proj[y].z - proj[x].z);
    for (const i of order) {
      const p = proj[i], nd = nodes[i];
      const rgb = nd.broken ? BROKEN : COLOR[nd.decision];
      const r = (nd.broken ? 7.5 : 4.2) * p.s;
      glow(p, rgb, (nd.broken ? flick() : 0.55 + 0.45 * p.s), r);
    }
    // hover ring + label
    const hi = hover ?? outside;
    if (hi !== null && proj[hi]) {
      const p = proj[hi];
      ctx.strokeStyle = "rgba(255,255,255,0.9)"; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(p.x, p.y, 12 * p.s, 0, 7); ctx.stroke();
      ctx.font = "500 12px 'IBM Plex Mono', ui-monospace, monospace"; ctx.textAlign = p.x > w - 260 ? "right" : "left";
      ctx.fillStyle = "rgba(255,255,255,0.95)";
      ctx.fillText(nodes[hi].label, p.x + (ctx.textAlign === "right" ? -18 : 18), p.y - 14);
    }
  }

  const loop = () => { draw(performance.now() - t0); raf = requestAnimationFrame(loop); };
  const start = () => { if (!opts.reducedMotion && !raf && !document.hidden) raf = requestAnimationFrame(loop); };
  const stop = () => { cancelAnimationFrame(raf); raf = 0; };
  const onVis = () => (document.hidden ? stop() : start());
  document.addEventListener("visibilitychange", onVis);

  const pick = (e: MouseEvent) => {
    const r = canvas.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
    let best: number | null = null, bd = 22 * 22;
    proj.forEach((p, i) => { const d = (p.x - mx) ** 2 + (p.y - my) ** 2; if (d < bd) { bd = d; best = i; } });
    return best;
  };
  const onMove = (e: MouseEvent) => {
    const best = pick(e);
    if (best !== hover) { hover = best; canvas.style.cursor = best === null ? "" : "pointer"; opts.onHover(best); if (opts.reducedMotion) draw(0); }
  };
  const onClick = (e: MouseEvent) => { const i = pick(e); if (i !== null) opts.onClick(i); };
  const onLeave = () => { if (hover !== null) { hover = null; opts.onHover(null); if (opts.reducedMotion) draw(0); } };
  canvas.addEventListener("mousemove", onMove);
  canvas.addEventListener("click", onClick);
  canvas.addEventListener("mouseleave", onLeave);
  resize(); start();

  return {
    setNodes(n) {
      const grew = n.length !== nodes.length;
      nodes = n;
      if (grew) { seeds = n.map(() => ({ a: Math.random() * 7, b: Math.random() * 7, c: Math.random() - 0.5 })); born = performance.now(); }
      if (opts.reducedMotion) draw(0);
    },
    highlight(i) { outside = i; if (opts.reducedMotion) draw(0); },
    destroy() { stop(); ro.disconnect(); document.removeEventListener("visibilitychange", onVis); canvas.removeEventListener("mousemove", onMove); canvas.removeEventListener("click", onClick); canvas.removeEventListener("mouseleave", onLeave); },
  };
}
