import { Fft } from "./Fft";
import { KeyEstimate, NOTE_NAMES, Spectrogram, Tone, noteName } from "./Analysis";

export interface LongTermSpectrum { power: Float64Array; binHz: number; size: number; windows: number }

const KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

/** Long-term spectrum, tonal peaks, key estimate and spectrogram. All levels are dBFS (full-scale sine = 0 dB). */
export class SpectralAnalyzer {
  static mono(planes: Float32Array[]): Float32Array {
    if (planes.length === 1) return planes[0];
    const out = new Float32Array(planes[0].length), a = planes[0], b = planes[1];
    for (let i = 0; i < out.length; i++) out[i] = (a[i] + b[i]) * 0.5;
    return out;
  }

  /** Welch average of Hann-windowed power spectra, 50 % overlap, up to 480 evenly spread windows. */
  static longTerm(x: Float32Array, fs: number): LongTermSpectrum {
    const size = x.length >= 32768 ? 32768 : Math.max(2048, 2 ** Math.floor(Math.log2(Math.max(x.length, 2048))));
    const fft = new Fft(size), win = Fft.hann(size), hop = size / 2;
    const total = Math.max(1, Math.floor((x.length - size) / hop) + 1), use = Math.min(total, 480);
    const re = new Float64Array(size), im = new Float64Array(size), power = new Float64Array(size / 2 + 1);
    for (let w = 0; w < use; w++) {
      const start = use === 1 ? 0 : Math.round((w * (total - 1)) / (use - 1)) * hop;
      for (let i = 0; i < size; i++) { re[i] = (x[start + i] ?? 0) * win[i]; im[i] = 0; }
      fft.forward(re, im);
      for (let k = 0; k <= size / 2; k++) power[k] += re[k] * re[k] + im[k] * im[k];
    }
    const norm = 1 / (use * (size / 4) ** 2);
    for (let k = 0; k < power.length; k++) power[k] *= norm;
    return { power, binHz: fs / size, size, windows: use };
  }

  /** 1/6-octave smoothed curve for display, 20 Hz to ~20 kHz, in dBFS. */
  static curve(lt: LongTermSpectrum, fs: number, points = 160): { freqs: number[]; db: number[] } {
    const hi = Math.min(20000, fs / 2 * 0.98), freqs: number[] = [], db: number[] = [];
    const half = 2 ** (1 / 12);
    for (let i = 0; i < points; i++) {
      const f = 20 * (hi / 20) ** (i / (points - 1));
      const a = (f / half) / lt.binHz, b = (f * half) / lt.binHz;
      let p = 0;
      if (b - a < 1) {
        const x = f / lt.binHz, k = Math.floor(x), t = x - k;
        p = lt.power[k] * (1 - t) + (lt.power[Math.min(k + 1, lt.power.length - 1)]) * t;
      } else {
        const k0 = Math.max(1, Math.ceil(a)), k1 = Math.min(lt.power.length - 1, Math.floor(b));
        let s = 0, n = 0;
        for (let k = k0; k <= k1; k++) { s += lt.power[k]; n++; }
        p = n ? s / n : 0;
      }
      freqs.push(f); db.push(Math.max(-200, 10 * Math.log10(p + 1e-20)));
    }
    return { freqs, db };
  }

  private static peaks(lt: LongTermSpectrum, fs: number, minProm: number, fMin: number, fMax: number): Tone[] {
    const p = lt.power, n = p.length;
    const db = new Float64Array(n);
    let top = -300;
    for (let k = 0; k < n; k++) { db[k] = 10 * Math.log10(p[k] + 1e-20); if (db[k] > top) top = db[k]; }
    const k0 = Math.max(3, Math.ceil(fMin / lt.binHz)), k1 = Math.min(n - 4, Math.floor(Math.min(fMax, fs / 2) / lt.binHz));
    const out: Tone[] = [];
    const win: number[] = [];
    for (let k = k0; k <= k1; k++) {
      const v = db[k];
      if (v < top - 70 || v < db[k - 1] || v <= db[k + 1] || v < db[k - 2] || v <= db[k + 2]) continue;
      win.length = 0;
      for (let j = Math.max(1, k - 48); j <= Math.min(n - 1, k + 48); j++) if (Math.abs(j - k) > 3) win.push(db[j]);
      win.sort((a, b) => a - b);
      const floor = win[win.length >> 1];
      if (v - floor < minProm) continue;
      const a = db[k - 1], c = db[k + 1], d = a - 2 * v + c;
      const delta = d === 0 ? 0 : (0.5 * (a - c)) / d;
      const freq = (k + delta) * lt.binHz, level = v - 0.25 * (a - c) * delta;
      const midiF = 69 + 12 * Math.log2(freq / 440), midi = Math.round(midiF);
      out.push({ freq, db: level, note: noteName(midi), midi, cents: (midiF - midi) * 100 });
    }
    return out;
  }

  /** Strongest sustained tones (average level over the whole file), sorted by level. */
  static tones(lt: LongTermSpectrum, fs: number, max = 24): Tone[] {
    return SpectralAnalyzer.peaks(lt, fs, 12, 30, 12000).sort((a, b) => b.db - a.db).slice(0, max);
  }

  /** Krumhansl-Schmuckler key estimate from the pitch-class energy of tonal peaks. */
  static key(lt: LongTermSpectrum, fs: number): KeyEstimate | null {
    const pk = SpectralAnalyzer.peaks(lt, fs, 8, 50, 4200).sort((a, b) => b.db - a.db).slice(0, 300);
    if (pk.length < 3) return null;
    const chroma = new Array<number>(12).fill(0);
    for (const t of pk) chroma[((t.midi % 12) + 12) % 12] += 10 ** (t.db / 20);
    const corr = (profile: number[], shift: number) => {
      const x = chroma.map((_, i) => chroma[(i + shift) % 12]);
      const mx = x.reduce((a, b) => a + b) / 12, my = profile.reduce((a, b) => a + b) / 12;
      let sxy = 0, sxx = 0, syy = 0;
      for (let i = 0; i < 12; i++) { sxy += (x[i] - mx) * (profile[i] - my); sxx += (x[i] - mx) ** 2; syy += (profile[i] - my) ** 2; }
      return sxy / Math.sqrt(sxx * syy || 1);
    };
    const cands: { name: string; mode: "major" | "minor"; r: number }[] = [];
    for (let s = 0; s < 12; s++) {
      cands.push({ name: NOTE_NAMES[s], mode: "major", r: corr(KS_MAJOR, s) });
      cands.push({ name: NOTE_NAMES[s], mode: "minor", r: corr(KS_MINOR, s) });
    }
    cands.sort((a, b) => b.r - a.r);
    return { name: cands[0].name, mode: cands[0].mode, confidence: Math.max(0, cands[0].r), runnerUp: `${cands[1].name} ${cands[1].mode}` };
  }

  /** Log-frequency spectrogram, 0..255 intensity over -100..-10 dBFS. Row 0 is the lowest band. */
  static spectrogram(x: Float32Array, fs: number, cols = 720, rows = 160): Spectrogram {
    const N = 2048, fft = new Fft(N), win = Fft.hann(N);
    const hop = Math.max(256, Math.floor((x.length - N) / Math.max(1, cols - 1)));
    const c = Math.max(1, Math.min(cols, Math.floor((x.length - N) / hop) + 1));
    const nyq = fs / 2, binHz = fs / N;
    const lo = new Uint16Array(rows), hi = new Uint16Array(rows);
    for (let r = 0; r < rows; r++) {
      const f0 = 20 * (nyq / 20) ** (r / rows), f1 = 20 * (nyq / 20) ** ((r + 1) / rows);
      lo[r] = Math.max(1, Math.floor(f0 / binHz)); hi[r] = Math.min(N / 2, Math.max(lo[r], Math.ceil(f1 / binHz)));
    }
    const data = new Uint8Array(rows * c), re = new Float64Array(N), im = new Float64Array(N);
    const floorDb = -100, ceilDb = -10, ref = 20 * Math.log10(N / 4);
    for (let col = 0; col < c; col++) {
      const s = col * hop;
      for (let i = 0; i < N; i++) { re[i] = (x[s + i] ?? 0) * win[i]; im[i] = 0; }
      fft.forward(re, im);
      for (let r = 0; r < rows; r++) {
        let m = 0;
        for (let k = lo[r]; k <= hi[r]; k++) { const v = re[k] * re[k] + im[k] * im[k]; if (v > m) m = v; }
        const d = 10 * Math.log10(m + 1e-20) - ref;
        data[r * c + col] = Math.max(0, Math.min(255, Math.round(((d - floorDb) / (ceilDb - floorDb)) * 255)));
      }
    }
    return { cols: c, rows, minHz: 20, maxHz: nyq, floorDb, ceilDb, data };
  }
}
