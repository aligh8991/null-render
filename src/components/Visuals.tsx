import { Component, createRef, PointerEvent } from "react";
import { Overview, Spectrogram } from "../core/Analysis";
import { AudioPlayer } from "../core/AudioPlayer";
import { fmt } from "../core/FileIO";
import { prefersReducedMotion } from "../lib/page";
import { CanvasView, COLORS, spectrumColor } from "./CanvasView";

const MONO = '11px "JetBrains Mono", ui-monospace, monospace';

class WaveCanvas extends CanvasView<{ overview: Overview }> {
  protected readonly className = "viz__canvas";
  protected readonly label = "Waveform overview of the loaded track";
  protected draw(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const { overview } = this.props, lanes = overview.channels.length, laneH = h / lanes;
    ctx.fillStyle = COLORS.night950; ctx.fillRect(0, 0, w, h);
    overview.channels.forEach((ch, l) => {
      const mid = laneH * l + laneH / 2, amp = laneH / 2 - 3;
      ctx.strokeStyle = COLORS.night700; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, mid + 0.5); ctx.lineTo(w, mid + 0.5); ctx.stroke();
      ctx.fillStyle = l === 0 ? COLORS.burgundy400 : COLORS.burgundy300;
      const step = w / overview.columns;
      for (let c = 0; c < overview.columns; c++) {
        const lo = ch[c * 2], hi = ch[c * 2 + 1];
        const y0 = mid - hi * amp, y1 = mid - lo * amp;
        ctx.fillRect(c * step, y0, Math.max(1, step - 0.2), Math.max(1, y1 - y0));
      }
    });
  }
}

interface WaveProps { overview: Overview; player: AudioPlayer }

/** Waveform with a playhead. Tap or drag anywhere to seek. The playhead moves via the DOM, not React state. */
export class WaveformView extends Component<WaveProps> {
  private readonly head = createRef<HTMLDivElement>();
  private readonly box = createRef<HTMLDivElement>();
  private raf = 0;
  private dragging = false;
  private off?: () => void;

  private tick = () => {
    const { player } = this.props, box = this.box.current, head = this.head.current;
    if (box && head && player.duration > 0) head.style.transform = `translateX(${(player.position / player.duration) * box.clientWidth}px)`;
    this.raf = player.playing || this.dragging ? requestAnimationFrame(this.tick) : 0;
  };
  private kick = () => { cancelAnimationFrame(this.raf); this.tick(); };

  componentDidMount() { this.off = this.props.player.onChange(this.kick); this.kick(); }
  componentWillUnmount() { cancelAnimationFrame(this.raf); this.off?.(); }

  private seek(e: PointerEvent<HTMLDivElement>) {
    const box = this.box.current;
    if (!box) return;
    const r = box.getBoundingClientRect();
    this.props.player.seek(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * this.props.player.duration);
  }
  private down = (e: PointerEvent<HTMLDivElement>) => { this.dragging = true; e.currentTarget.setPointerCapture(e.pointerId); this.seek(e); };
  private move = (e: PointerEvent<HTMLDivElement>) => { if (this.dragging) this.seek(e); };
  private up = () => { this.dragging = false; };

  render() {
    return (
      <div className="wave-seek" ref={this.box} onPointerDown={this.down} onPointerMove={this.move} onPointerUp={this.up} onPointerCancel={this.up}>
        <WaveCanvas overview={this.props.overview} />
        <div className="wave-seek__head" ref={this.head} aria-hidden="true" />
      </div>
    );
  }
}

/** Play / pause, timecode and a live peak meter. */
export class Transport extends Component<{ player: AudioPlayer; disabled: boolean }> {
  private readonly clock = createRef<HTMLSpanElement>();
  private readonly meter = createRef<HTMLSpanElement>();
  private raf = 0;
  private off?: () => void;
  private hold = 0;

  private tick = () => {
    const { player } = this.props;
    if (this.clock.current) this.clock.current.textContent = `${fmt.time(player.position)} / ${fmt.time(player.duration)}`;
    if (this.meter.current) {
      this.hold = Math.max(player.readPeak(), this.hold * 0.93);
      const db = this.hold > 0 ? 20 * Math.log10(this.hold) : -90;
      this.meter.current.style.transform = `scaleX(${Math.max(0, Math.min(1, (db + 60) / 60))})`;
    }
    this.raf = player.playing ? requestAnimationFrame(this.tick) : 0;
  };
  private kick = () => { cancelAnimationFrame(this.raf); this.tick(); this.forceUpdate(); };
  componentDidMount() { this.off = this.props.player.onChange(this.kick); this.tick(); }
  componentWillUnmount() { cancelAnimationFrame(this.raf); this.off?.(); }

  private toggle = () => { const p = this.props.player; if (p.playing) p.pause(); else void p.play(); };

  render() {
    const { player, disabled } = this.props;
    return (
      <div className="transport">
        <button className="transport__btn" type="button" onClick={this.toggle} disabled={disabled || !player.loaded}
          aria-label={player.playing ? "Pause" : "Play"}>
          <svg className="icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            {player.playing ? <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" /> : <path d="M8 5l11 7-11 7z" />}
          </svg>
        </button>
        <span className="transport__clock mono" ref={this.clock}>00:00.000 / 00:00.000</span>
        <span className="transport__meter" aria-hidden="true"><span ref={this.meter} /></span>
      </div>
    );
  }
}

interface SpecProps { freqs: number[]; db: number[]; player: AudioPlayer; sampleRate: number }

/** Long-term average spectrum (1/6 octave) with a live analyser trace while playing. */
export class SpectrumView extends CanvasView<SpecProps> {
  protected readonly className = "viz__canvas";
  protected readonly label = "Average frequency spectrum from 20 hertz to 20 kilohertz";
  private raf = 0;
  private off?: () => void;
  private live = new Float32Array(2048);

  private loop = () => { this.paint(); this.raf = this.props.player.playing && !prefersReducedMotion() ? requestAnimationFrame(this.loop) : 0; };
  componentDidMount() { super.componentDidMount(); this.off = this.props.player.onChange(() => { cancelAnimationFrame(this.raf); this.loop(); }); }
  componentWillUnmount() { super.componentWillUnmount(); cancelAnimationFrame(this.raf); this.off?.(); }

  protected draw(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const { freqs, db } = this.props, padL = 34, padB = 20, pw = w - padL - 6, ph = h - padB - 6;
    const top = Math.ceil((Math.max(...db) + 6) / 10) * 10, floor = top - 80;
    const fx = (f: number) => padL + (Math.log(f / 20) / Math.log(freqs[freqs.length - 1] / 20)) * pw;
    const dy = (v: number) => 6 + ph * (1 - (Math.max(floor, Math.min(top, v)) - floor) / (top - floor));
    ctx.fillStyle = COLORS.night950; ctx.fillRect(0, 0, w, h);
    ctx.font = MONO; ctx.textBaseline = "middle"; ctx.fillStyle = COLORS.muted; ctx.strokeStyle = COLORS.night700; ctx.lineWidth = 1;
    for (let v = top; v >= floor; v -= 20) {
      ctx.beginPath(); ctx.moveTo(padL, dy(v) + 0.5); ctx.lineTo(w - 6, dy(v) + 0.5); ctx.stroke();
      ctx.textAlign = "right"; ctx.fillText(String(v), padL - 5, dy(v));
    }
    ctx.textAlign = "center"; ctx.textBaseline = "alphabetic";
    for (const f of [50, 100, 500, 1000, 5000, 10000]) {
      if (f > freqs[freqs.length - 1]) continue;
      ctx.beginPath(); ctx.moveTo(fx(f) + 0.5, 6); ctx.lineTo(fx(f) + 0.5, 6 + ph); ctx.stroke();
      ctx.fillText(f >= 1000 ? `${f / 1000}k` : String(f), fx(f), h - 5);
    }
    const trace = (xs: number[], ys: number[], color: string, width: number, fill: boolean) => {
      ctx.beginPath();
      xs.forEach((x, i) => (i ? ctx.lineTo(x, ys[i]) : ctx.moveTo(x, ys[i])));
      if (fill) {
        ctx.lineTo(xs[xs.length - 1], 6 + ph); ctx.lineTo(xs[0], 6 + ph); ctx.closePath();
        const g = ctx.createLinearGradient(0, 6, 0, 6 + ph);
        g.addColorStop(0, "rgba(192,64,94,.55)"); g.addColorStop(1, "rgba(63,15,34,.1)");
        ctx.fillStyle = g; ctx.fill();
      }
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = "round"; ctx.stroke();
    };
    trace(freqs.map(fx), db.map(dy), COLORS.rose500, 1.6, true);

    const sr = this.props.player.readSpectrum(this.live);
    if (sr) {
      const binHz = sr / (this.props.player.binCount * 2), xs: number[] = [], ys: number[] = [];
      for (let x = 0; x < pw; x += 2) {
        const f = 20 * (freqs[freqs.length - 1] / 20) ** (x / pw);
        const k = Math.min(this.live.length - 1, Math.round(f / binHz));
        xs.push(padL + x); ys.push(dy(this.live[k] + 13.5));
      }
      trace(xs, ys, COLORS.brass300, 1.2, false);
    }
  }
}

/** Log-frequency spectrogram in the brand spectrum gradient. */
export class SpectrogramView extends CanvasView<{ data: Spectrogram }> {
  protected readonly className = "viz__canvas viz__canvas--tall";
  protected readonly label = "Spectrogram: frequency on the vertical axis, time on the horizontal axis";
  private image: HTMLCanvasElement | null = null;
  private source: Spectrogram | null = null;

  private bitmap(): HTMLCanvasElement {
    const s = this.props.data;
    if (this.image && this.source === s) return this.image;
    const c = document.createElement("canvas");
    c.width = s.cols; c.height = s.rows;
    const ctx = c.getContext("2d")!, img = ctx.createImageData(s.cols, s.rows);
    for (let r = 0; r < s.rows; r++) for (let x = 0; x < s.cols; x++) {
      const [R, G, B] = spectrumColor(s.data[r * s.cols + x] / 255), o = ((s.rows - 1 - r) * s.cols + x) * 4;
      img.data[o] = R; img.data[o + 1] = G; img.data[o + 2] = B; img.data[o + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    this.image = c; this.source = s;
    return c;
  }

  protected draw(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const s = this.props.data;
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
    ctx.drawImage(this.bitmap(), 0, 0, w, h);
    ctx.font = MONO; ctx.textAlign = "left"; ctx.textBaseline = "middle";
    for (const f of [100, 1000, 10000]) {
      if (f >= s.maxHz) continue;
      const y = h * (1 - Math.log(f / s.minHz) / Math.log(s.maxHz / s.minHz));
      ctx.strokeStyle = "rgba(241,232,228,.22)"; ctx.setLineDash([2, 5]);
      ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(w, y + 0.5); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = "rgba(20,13,16,.7)"; ctx.fillRect(4, y - 8, f >= 1000 ? 30 : 34, 14);
      ctx.fillStyle = COLORS.text; ctx.fillText(f >= 1000 ? `${f / 1000}k` : `${f}`, 8, y);
    }
  }
}
