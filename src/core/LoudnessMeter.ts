export interface LoudnessResult {
  integrated: number | null;
  range: number | null;
  momentaryMax: number | null;
  shortTermMax: number | null;
}

interface Biquad { b0: number; b1: number; b2: number; a1: number; a2: number }

/** ITU-R BS.1770-4 / EBU R128 loudness: K-weighting, 400 ms blocks (75 % overlap), two-stage gating, EBU Tech 3342 LRA. */
export class LoudnessMeter {
  /** K-weighting stages derived for any sample rate from the BS.1770 analogue prototypes. */
  static kWeighting(fs: number): Biquad[] {
    const f1 = 1681.974450955533, G = 3.999843853973347, Q1 = 0.7071752369554196;
    let K = Math.tan((Math.PI * f1) / fs);
    const Vh = 10 ** (G / 20), Vb = Vh ** 0.4996667741545416;
    let a0 = 1 + K / Q1 + K * K;
    const shelf: Biquad = {
      b0: (Vh + (Vb * K) / Q1 + K * K) / a0, b1: (2 * (K * K - Vh)) / a0, b2: (Vh - (Vb * K) / Q1 + K * K) / a0,
      a1: (2 * (K * K - 1)) / a0, a2: (1 - K / Q1 + K * K) / a0,
    };
    const f2 = 38.13547087602444, Q2 = 0.5003270373238773;
    K = Math.tan((Math.PI * f2) / fs);
    a0 = 1 + K / Q2 + K * K;
    const high: Biquad = { b0: 1, b1: -2, b2: 1, a1: (2 * (K * K - 1)) / a0, a2: (1 - K / Q2 + K * K) / a0 };
    return [shelf, high];
  }

  private static weights(channels: number): number[] {
    if (channels >= 6) return [1, 1, 1, 0, 1.41, 1.41, ...new Array(channels - 6).fill(0)];
    return new Array(channels).fill(1);
  }

  static measure(planes: Float32Array[], fs: number): LoudnessResult {
    const frames = planes[0].length, hop = Math.max(1, Math.round(fs * 0.1));
    const hops = Math.floor(frames / hop);
    if (hops < 4) return { integrated: null, range: null, momentaryMax: null, shortTermMax: null };
    const energy = new Float64Array(hops);
    const [s1, s2] = LoudnessMeter.kWeighting(fs);
    const w = LoudnessMeter.weights(planes.length);
    planes.forEach((x, c) => {
      if (!w[c]) return;
      // two cascaded direct-form-I biquads: shelf (stage 1) then high-pass (stage 2)
      let a1 = 0, a2 = 0, b1 = 0, b2 = 0; // stage 1 inputs / outputs history
      let c1 = 0, c2 = 0, d1 = 0, d2 = 0; // stage 2 inputs / outputs history
      let acc = 0, h = 0, count = 0;
      const lim = hops * hop;
      for (let n = 0; n < lim; n++) {
        const v = x[n];
        const y = s1.b0 * v + s1.b1 * a1 + s1.b2 * a2 - s1.a1 * b1 - s1.a2 * b2;
        a2 = a1; a1 = v; b2 = b1; b1 = y;
        const z = s2.b0 * y + s2.b1 * c1 + s2.b2 * c2 - s2.a1 * d1 - s2.a2 * d2;
        c2 = c1; c1 = y; d2 = d1; d1 = z;
        acc += z * z;
        if (++count === hop) { energy[h++] += w[c] * acc; acc = 0; count = 0; }
      }
    });
    for (let i = 0; i < hops; i++) energy[i] /= hop;

    const windowed = (len: number): Float64Array => {
      const n = hops - len + 1, out = new Float64Array(Math.max(0, n));
      let sum = 0;
      for (let i = 0; i < len; i++) sum += energy[i];
      for (let j = 0; j < n; j++) { out[j] = sum / len; sum += (energy[j + len] ?? 0) - energy[j]; }
      return out;
    };
    const lufs = (z: number) => -0.691 + 10 * Math.log10(z);
    const mom = windowed(4), st = hops >= 30 ? windowed(30) : new Float64Array(0);
    const absGate = 10 ** ((-70 + 0.691) / 10);
    const gated = Array.from(mom).filter((z) => z > absGate);
    let integrated: number | null = null;
    if (gated.length) {
      const rel = lufs(gated.reduce((a, b) => a + b, 0) / gated.length) - 10;
      const relGate = 10 ** ((rel + 0.691) / 10);
      const fin = gated.filter((z) => z > relGate);
      if (fin.length) integrated = lufs(fin.reduce((a, b) => a + b, 0) / fin.length);
    }
    let range: number | null = null;
    const stAbs = Array.from(st).filter((z) => z > absGate);
    if (stAbs.length) {
      const rel = lufs(stAbs.reduce((a, b) => a + b, 0) / stAbs.length) - 20;
      const vals = stAbs.map(lufs).filter((l) => l > rel).sort((a, b) => a - b);
      if (vals.length > 1) {
        const pick = (q: number) => { const i = q * (vals.length - 1), lo = Math.floor(i), f = i - lo; return vals[lo] * (1 - f) + (vals[Math.min(lo + 1, vals.length - 1)]) * f; };
        range = pick(0.95) - pick(0.1);
      } else range = 0;
    }
    const maxOf = (a: Float64Array) => { let m = 0; for (const z of a) if (z > m) m = z; return m > absGate ? lufs(m) : null; };
    return { integrated, range, momentaryMax: maxOf(mom), shortTermMax: maxOf(st) };
  }

}
