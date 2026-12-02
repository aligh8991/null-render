import { Fft } from "./Fft";
import { TempoEstimate } from "./Analysis";

/** Tempo from a log-compressed spectral-flux onset envelope: comb-weighted autocorrelation, refined over 8 beats. */
export class TempoEstimator {
  static estimate(x: Float32Array, fs: number): TempoEstimate | null {
    const N = 1024, H = Math.max(128, Math.round(fs / 172));
    const T = Math.floor((x.length - N) / H);
    if (T < 200) return null;
    const fps = fs / H, fft = new Fft(N), win = Fft.hann(N);
    const kMax = Math.min(N / 2, Math.floor(10000 / (fs / N)));
    const re = new Float64Array(N), im = new Float64Array(N);
    let prev = new Float64Array(kMax), cur = new Float64Array(kMax);
    const env = new Float64Array(T);
    for (let t = 0; t < T; t++) {
      const s = t * H;
      for (let i = 0; i < N; i++) { re[i] = x[s + i] * win[i]; im[i] = 0; }
      fft.forward(re, im);
      let flux = 0;
      for (let k = 0; k < kMax; k++) {
        cur[k] = Math.log1p((Math.hypot(re[k], im[k]) / N) * 1000);
        if (t > 0) flux += Math.max(0, cur[k] - prev[k]);
      }
      env[t] = flux;
      [prev, cur] = [cur, prev];
    }
    // detrend with a ~0.8 s moving mean, half-wave rectify, unit variance
    const half = Math.round(fps * 0.4), o = new Float64Array(T);
    const cum = new Float64Array(T + 1);
    for (let i = 0; i < T; i++) cum[i + 1] = cum[i] + env[i];
    let ss = 0;
    for (let i = 0; i < T; i++) {
      const a = Math.max(0, i - half), b = Math.min(T, i + half + 1);
      o[i] = Math.max(0, env[i] - (cum[b] - cum[a]) / (b - a));
      ss += o[i] * o[i];
    }
    const sd = Math.sqrt(ss / T) || 1;
    for (let i = 0; i < T; i++) o[i] /= sd;

    const cache = new Map<number, number>();
    const ac = (lag: number): number => {
      if (lag <= 0 || lag >= T - 1) return 0;
      let v = cache.get(lag);
      if (v === undefined) {
        let s = 0;
        for (let i = 0; i + lag < T; i++) s += o[i] * o[i + lag];
        v = s / (T - lag);
        cache.set(lag, v);
      }
      return v;
    };
    const lagMin = Math.ceil((fps * 60) / 200), lagMax = Math.floor((fps * 60) / 60);
    const scores: { lag: number; score: number }[] = [];
    for (let l = lagMin; l <= lagMax; l++) {
      let s = 0;
      for (let k = 1; k <= 4; k++) s += Math.max(0, ac(Math.round(k * l)));
      const bpm = (60 * fps) / l;
      scores.push({ lag: l, score: (s / 4) * Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.8) ** 2) });
    }
    scores.sort((a, b) => b.score - a.score);
    const best = scores[0];
    if (!best || best.score <= 0) return null;
    const mean = scores.reduce((a, b) => a + b.score, 0) / scores.length;

    // refine: find the autocorrelation peak near k beats and divide
    let lag = best.lag;
    for (const k of [8, 4, 2, 1]) {
      if (k * lag * 3 > T) continue;
      const centre = k * lag, a = Math.round(centre * 0.985), b = Math.round(centre * 1.015);
      let pk = centre, pv = -Infinity;
      for (let l = a; l <= b; l++) { const v = ac(l); if (v > pv) { pv = v; pk = l; } }
      const y0 = ac(pk - 1), y1 = ac(pk), y2 = ac(pk + 1), d = y0 - 2 * y1 + y2;
      lag = (pk + (d === 0 ? 0 : (0.5 * (y0 - y2)) / d)) / k;
      break;
    }
    const bpm = (60 * fps) / lag;
    return {
      bpm: Math.round(bpm * 100) / 100,
      confidence: Math.max(0, Math.min(1, (best.score / mean - 1) / 4)),
      alternates: [bpm / 2, bpm * 2].filter((v) => v >= 40 && v <= 240).map((v) => Math.round(v * 100) / 100),
    };
  }
}
