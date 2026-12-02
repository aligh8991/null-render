import { PcmData } from "./Pcm";
import { AnalysisReport, Overview, toDb } from "./Analysis";
import { LoudnessMeter } from "./LoudnessMeter";
import { SpectralAnalyzer } from "./SpectralAnalyzer";
import { TempoEstimator } from "./TempoEstimator";

export type Progress = (fraction: number, message: string) => void;

/** Facade that runs every measurement and returns one serialisable report. */
export class SignalAnalyzer {
  /** 4x oversampling kernels: 3 fractional phases x 32 taps, Blackman-windowed sinc, unity DC gain. */
  private static readonly TAPS = 32;
  private static readonly PHASES: Float64Array[] = [0.25, 0.5, 0.75].map((f) => {
    const T = SignalAnalyzer.TAPS, taps = new Float64Array(T);
    let sum = 0;
    for (let i = 0; i < T; i++) {
      const x = i - (T / 2 - 1) - f, u = (x + T / 2) / T;
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      taps[i] = sinc * (0.42 - 0.5 * Math.cos(2 * Math.PI * u) + 0.08 * Math.cos(4 * Math.PI * u));
      sum += taps[i];
    }
    return taps.map((t) => t / sum);
  });

  /** Approximate inter-sample (true) peak. Regions far below the sample peak are skipped for speed. */
  static truePeak(x: Float32Array, samplePeak: number): number {
    const T = SignalAnalyzer.TAPS, back = T / 2 - 1;
    let tp = samplePeak;
    const thr = samplePeak * 0.5, P = SignalAnalyzer.PHASES;
    for (let n = back; n < x.length - (T - back); n++) {
      if (Math.max(Math.abs(x[n]), Math.abs(x[n + 1])) < thr) continue;
      for (let p = 0; p < 3; p++) {
        const h = P[p];
        let y = 0;
        for (let i = 0; i < T; i++) y += h[i] * x[n - back + i];
        if (Math.abs(y) > tp) tp = Math.abs(y);
      }
    }
    return tp;
  }

  static overview(planes: Float32Array[], columns = 900): Overview {
    const frames = planes[0].length, cols = Math.max(1, Math.min(columns, frames));
    const chans = planes.slice(0, 2).map((x) => {
      const out = new Float32Array(cols * 2);
      for (let c = 0; c < cols; c++) {
        const a = Math.floor((c * frames) / cols), b = Math.max(a + 1, Math.floor(((c + 1) * frames) / cols));
        let lo = 1, hi = -1;
        for (let i = a; i < b; i++) { const v = x[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
        out[c * 2] = lo; out[c * 2 + 1] = hi;
      }
      return out;
    });
    return { columns: cols, channels: chans };
  }

  analyse(pcm: PcmData, progress: Progress = () => undefined): AnalysisReport {
    const fs = pcm.sampleRate, C = pcm.channelCount, F = pcm.frames;
    progress(0.02, "Measuring levels");
    const planes = Array.from({ length: C }, (_, c) => pcm.toFloat(c));
    const peaks = planes.map((x) => { let m = 0; for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > m) m = a; } return m; });
    const rms = planes.map((x) => { let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * x[i]; return Math.sqrt(s / F); });
    const dc = planes.map((x) => { let s = 0; for (let i = 0; i < x.length; i++) s += x[i]; return s / F; });
    const clipped = pcm.channels.map((ch) => { let n = 0; const hi = pcm.maxCode, lo = pcm.minCode; for (let i = 0; i < ch.length; i++) if (ch[i] >= hi || ch[i] <= lo) n++; return n; });
    const rmsTotal = Math.sqrt(rms.reduce((a, r) => a + r * r, 0) / C);

    progress(0.12, "Finding true peak");
    const tp = Math.max(...planes.map((x, c) => SignalAnalyzer.truePeak(x, peaks[c])));

    progress(0.25, "Measuring loudness (BS.1770-4)");
    const ld = LoudnessMeter.measure(planes, fs);
    const truePeakDb = toDb(tp);

    let stereo: AnalysisReport["stereo"] = null;
    if (C >= 2) {
      const L = planes[0], R = planes[1];
      let ll = 0, rr = 0, lr = 0, mm = 0, ss = 0;
      for (let i = 0; i < F; i++) {
        const l = L[i], r = R[i], m = (l + r) * 0.5, s = (l - r) * 0.5;
        ll += l * l; rr += r * r; lr += l * r; mm += m * m; ss += s * s;
      }
      const midDb = toDb(Math.sqrt(mm / F)), sideDb = toDb(Math.sqrt(ss / F));
      stereo = { correlation: ll > 0 && rr > 0 ? lr / Math.sqrt(ll * rr) : null, midRmsDb: midDb, sideRmsDb: sideDb, widthDb: sideDb - midDb };
    }

    progress(0.45, "Analysing spectrum and tones");
    const mono = SpectralAnalyzer.mono(planes);
    const lt = SpectralAnalyzer.longTerm(mono, fs);
    const spectrum = SpectralAnalyzer.curve(lt, fs);
    const tones = SpectralAnalyzer.tones(lt, fs);
    const key = SpectralAnalyzer.key(lt, fs);

    progress(0.65, "Estimating tempo");
    const tempo = TempoEstimator.estimate(mono, fs);

    progress(0.85, "Drawing spectrogram");
    const spectrogram = SpectralAnalyzer.spectrogram(mono, fs);
    const overview = SignalAnalyzer.overview(planes);

    return {
      format: { sampleRate: fs, channels: C, bits: pcm.bits, frames: F, durationSec: F / fs },
      levels: {
        samplePeakDb: peaks.map(toDb), truePeakDb, rmsDb: rms.map(toDb), rmsTotalDb: toDb(rmsTotal),
        crestDb: toDb(Math.max(...peaks)) - toDb(rmsTotal), dcOffset: dc, clippedSamples: clipped,
      },
      loudness: { ...ld, plr: ld.integrated === null ? null : truePeakDb - ld.integrated },
      stereo, tempo, key, tones, spectrum, spectrogram, overview,
    };
  }
}
