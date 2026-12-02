import { Component, createRef } from "react";

/** Base class for canvas visuals: handles device pixel ratio, resizing and repaint on prop change. */
export abstract class CanvasView<P extends object, S extends object = object> extends Component<P, S> {
  protected readonly canvas = createRef<HTMLCanvasElement>();
  private observer?: ResizeObserver;
  protected abstract readonly className: string;
  protected abstract readonly label: string;
  protected abstract draw(ctx: CanvasRenderingContext2D, w: number, h: number): void;

  componentDidMount() {
    const c = this.canvas.current;
    if (c && "ResizeObserver" in window) { this.observer = new ResizeObserver(() => this.paint()); this.observer.observe(c); }
    this.paint();
  }
  componentDidUpdate() { this.paint(); }
  componentWillUnmount() { this.observer?.disconnect(); }

  protected paint(): void {
    const c = this.canvas.current;
    if (!c) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1), w = c.clientWidth, h = c.clientHeight;
    if (!w || !h) return;
    const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph; }
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    this.draw(ctx, w, h);
  }

  render() { return <canvas ref={this.canvas} className={this.className} role="img" aria-label={this.label} />; }
}

/** Brand colours as drawn on canvas (tokens from the brand book). */
export const COLORS = {
  night950: "#140D10", night800: "#261A1F", night700: "#33242A", text: "#F1E8E4", muted: "#B8A8AE",
  burgundy300: "#CF9DB0", burgundy400: "#B56F88", burgundy600: "#832748", burgundy900: "#3F0F22",
  rose500: "#C0405E", brass300: "#D4AA72", verdigris400: "#52A08A",
};

/** Spectrum gradient from the brand book: night, burgundy, rose, brass, paper. */
export const SPECTRUM_STOPS: [number, [number, number, number]][] = [
  [0, [20, 13, 16]], [0.25, [63, 15, 34]], [0.5, [131, 39, 72]], [0.72, [192, 64, 94]], [0.88, [212, 170, 114]], [1, [251, 248, 246]],
];
export function spectrumColor(t: number): [number, number, number] {
  for (let i = 1; i < SPECTRUM_STOPS.length; i++) {
    const [t1, c1] = SPECTRUM_STOPS[i];
    if (t <= t1) {
      const [t0, c0] = SPECTRUM_STOPS[i - 1], k = (t - t0) / (t1 - t0);
      return [c0[0] + (c1[0] - c0[0]) * k, c0[1] + (c1[1] - c0[1]) * k, c0[2] + (c1[2] - c0[2]) * k];
    }
  }
  return SPECTRUM_STOPS[SPECTRUM_STOPS.length - 1][1];
}
