import { Sha256 } from "./Sha256";

export type BitDepth = 8 | 16 | 24;
/** "bit-exact": integer PCM read straight from the file. "decoded-24bit": decoder output quantised to 24 bit. */
export type Exactness = "bit-exact" | "decoded-24bit";

/** Planar integer PCM. Sample codes are signed integers in the range of `bits`. */
export class PcmData {
  constructor(
    readonly channels: Int32Array[],
    readonly sampleRate: number,
    readonly bits: BitDepth,
  ) {
    if (channels.length === 0) throw new Error("No audio channels");
    const n = channels[0].length;
    if (channels.some((c) => c.length !== n)) throw new Error("Channel length mismatch");
  }

  get frames(): number { return this.channels[0].length; }
  get channelCount(): number { return this.channels.length; }
  get maxCode(): number { return 2 ** (this.bits - 1) - 1; }
  get minCode(): number { return -(2 ** (this.bits - 1)); }
  get duration(): number { return this.frames / this.sampleRate; }
  get scale(): number { return 2 ** (this.bits - 1); }

  /** Normalised float copy of one channel (value / 2^(bits-1)). */
  toFloat(ch: number): Float32Array {
    const src = this.channels[ch], out = new Float32Array(src.length), k = 1 / this.scale;
    for (let i = 0; i < src.length; i++) out[i] = src[i] * k;
    return out;
  }

  /**
   * Digest of the canonical byte layout: interleaved, little-endian, signed two's complement,
   * `bits/8` bytes per sample. For WAV, AIFF and FLAC sources this equals the audio payload bytes
   * (8-bit WAV is unsigned on disk; the canonical form is signed).
   */
  digest(hash: { update(d: Uint8Array, n?: number): unknown; digestHex(): string }): string {
    const bytes = this.bits >> 3, chn = this.channelCount, framesPerChunk = 8192;
    const buf = new Uint8Array(framesPerChunk * chn * bytes);
    for (let f0 = 0; f0 < this.frames; f0 += framesPerChunk) {
      const n = Math.min(framesPerChunk, this.frames - f0);
      let o = 0;
      for (let i = 0; i < n; i++) {
        for (let c = 0; c < chn; c++) {
          const v = this.channels[c][f0 + i];
          buf[o++] = v & 255;
          if (bytes > 1) buf[o++] = (v >> 8) & 255;
          if (bytes > 2) buf[o++] = (v >> 16) & 255;
        }
      }
      hash.update(buf, o);
    }
    return hash.digestHex();
  }

  sha256(): string { return this.digest(new Sha256()); }

  equals(other: PcmData): { identical: boolean; differingSamples: number; maxAbsDiff: number } {
    let diff = 0, max = 0;
    if (other.channelCount !== this.channelCount || other.frames !== this.frames || other.bits !== this.bits || other.sampleRate !== this.sampleRate) {
      return { identical: false, differingSamples: -1, maxAbsDiff: -1 };
    }
    for (let c = 0; c < this.channelCount; c++) {
      const a = this.channels[c], b = other.channels[c];
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { diff++; max = Math.max(max, Math.abs(a[i] - b[i])); }
    }
    return { identical: diff === 0, differingSamples: diff, maxAbsDiff: max };
  }

  /**
   * Lossless sources decoded through floats carry unused low bits (16-bit audio sits in a 24-bit container as multiples of 256).
   * Drops those bits when every sample has them clear, restoring the original bit depth. Returns this if nothing can be dropped.
   */
  reduced(): PcmData {
    if (this.bits !== 24) return this;
    let any = 0;
    for (const ch of this.channels) for (let i = 0; i < ch.length; i++) any |= ch[i];
    if ((any & 255) !== 0) return this;
    return new PcmData(this.channels.map((ch) => ch.map((v) => v >> 8)), this.sampleRate, 16);
  }

  /** Quantise float planes to 24-bit codes (x * 2^23, rounded, clamped). */
  static fromFloat(planes: Float32Array[], sampleRate: number): PcmData {
    const lo = -8388608, hi = 8388607;
    const ch = planes.map((p) => {
      const o = new Int32Array(p.length);
      for (let i = 0; i < p.length; i++) {
        const v = Math.round(p[i] * 8388608);
        o[i] = v < lo ? lo : v > hi ? hi : v;
      }
      return o;
    });
    return new PcmData(ch, sampleRate, 24);
  }
}
