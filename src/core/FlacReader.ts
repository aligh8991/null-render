import { BitDepth, PcmData } from "./Pcm";
import { Md5 } from "./Md5";

class BitReader {
  pos = 0;
  constructor(private readonly b: Uint8Array) {}
  get bytePos(): number { return this.pos >> 3; }
  bits(n: number): number {
    let v = 0;
    while (n > 0) {
      const byte = this.b[this.pos >> 3];
      if (byte === undefined) throw new Error("FLAC data ended early");
      const avail = 8 - (this.pos & 7), take = Math.min(avail, n);
      v = v * 2 ** take + ((byte >> (avail - take)) & ((1 << take) - 1));
      this.pos += take; n -= take;
    }
    return v;
  }
  signed(n: number): number { const v = this.bits(n); return v >= 2 ** (n - 1) ? v - 2 ** n : v; }
  unary(): number {
    let q = 0;
    for (;;) {
      const byte = this.b[this.pos >> 3];
      if (byte === undefined) throw new Error("FLAC data ended early");
      const off = this.pos & 7, rem = byte & (0xff >> off);
      if (rem === 0) { q += 8 - off; this.pos += 8 - off; continue; }
      const zeros = Math.clz32(rem) - 24 - off;
      this.pos += zeros + 1;
      return q + zeros;
    }
  }
  align(): void { this.pos = (this.pos + 7) & ~7; }
}

export interface FlacResult { pcm: PcmData; md5: "verified" | "absent" }

/** Native FLAC decoder (fixed and LPC subframes, Rice and Rice2 residuals, all stereo modes). 8, 16 and 24 bit. */
export class FlacReader {
  static matches(b: Uint8Array): boolean { return b.length > 42 && b[0] === 0x66 && b[1] === 0x4c && b[2] === 0x61 && b[3] === 0x43; }

  static parse(b: Uint8Array): FlacResult {
    let p = 4, last = false, info: { rate: number; ch: number; bps: number; total: number; md5: string } | null = null;
    while (!last) {
      const h = b[p]; last = (h & 0x80) !== 0;
      const type = h & 0x7f, len = (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3];
      if (type === 0) {
        const r = new BitReader(b.subarray(p + 4, p + 4 + len)); r.bits(16); r.bits(16); r.bits(24); r.bits(24);
        const rate = r.bits(20), ch = r.bits(3) + 1, bps = r.bits(5) + 1;
        const t = r.bits(4) * 4294967296 + r.bits(32);
        let md5 = "";
        for (let i = 0; i < 16; i++) md5 += r.bits(8).toString(16).padStart(2, "0");
        info = { rate, ch, bps, total: t, md5 };
      }
      p += 4 + len;
    }
    if (!info) throw new Error("FLAC STREAMINFO missing");
    if (![8, 16, 24].includes(info.bps)) throw new Error(`Unsupported FLAC bit depth: ${info.bps}`);
    const { ch: C, bps } = info;
    const chunks: Int32Array[][] = [];
    let frames = 0;
    const r = new BitReader(b);
    r.pos = p * 8;
    const scratch = Array.from({ length: C }, () => new Int32Array(65536));
    while (r.bytePos + 6 < b.length && (b[r.bytePos] === 0xff) && ((b[r.bytePos + 1] & 0xfc) === 0xf8)) {
      const n = FlacReader.frame(r, info, scratch);
      chunks.push(scratch.map((s) => s.slice(0, n)));
      frames += n;
    }
    const planes = Array.from({ length: C }, () => new Int32Array(frames));
    let o = 0;
    for (const ck of chunks) { ck.forEach((s, c) => planes[c].set(s, o)); o += ck[0].length; }
    const pcm = new PcmData(planes, info.rate, bps as BitDepth);
    let md5: FlacResult["md5"] = "absent";
    if (/[1-9a-f]/.test(info.md5)) {
      const got = pcm.digest(new Md5());
      if (got !== info.md5) throw new Error("FLAC checksum mismatch");
      md5 = "verified";
    }
    return { pcm, md5 };
  }

  private static frame(r: BitReader, info: { ch: number; bps: number }, out: Int32Array[]): number {
    if (r.bits(14) !== 0x3ffe) throw new Error("FLAC frame sync lost");
    r.bits(2);
    const bsCode = r.bits(4), srCode = r.bits(4), chCode = r.bits(4), ssCode = r.bits(3);
    r.bits(1);
    const first = r.bits(8), extra = first < 0x80 ? 0 : first < 0xe0 ? 1 : first < 0xf0 ? 2 : first < 0xf8 ? 3 : first < 0xfc ? 4 : first < 0xfe ? 5 : 6;
    for (let i = 0; i < extra; i++) r.bits(8);
    const n = bsCode === 1 ? 192 : bsCode >= 2 && bsCode <= 5 ? 576 << (bsCode - 2) : bsCode === 6 ? r.bits(8) + 1 : bsCode === 7 ? r.bits(16) + 1 : bsCode >= 8 ? 256 << (bsCode - 8) : 0;
    if (!n) throw new Error("Invalid FLAC block size");
    if (srCode === 12) r.bits(8); else if (srCode === 13 || srCode === 14) r.bits(16);
    r.bits(8);
    const bps = [info.bps, 8, 12, 0, 16, 20, 24, 32][ssCode];
    if (bps !== info.bps) throw new Error("Per-frame bit depth change is not supported");
    const C = chCode < 8 ? chCode + 1 : 2;
    if (C !== info.ch) throw new Error("Channel count changed mid-stream");
    for (let c = 0; c < C; c++) {
      const side = (chCode === 8 && c === 1) || (chCode === 9 && c === 0) || (chCode === 10 && c === 1);
      FlacReader.subframe(r, n, bps + (side ? 1 : 0), out[c]);
    }
    if (chCode === 8) for (let i = 0; i < n; i++) out[1][i] = out[0][i] - out[1][i];
    else if (chCode === 9) for (let i = 0; i < n; i++) out[0][i] = out[0][i] + out[1][i];
    else if (chCode === 10) for (let i = 0; i < n; i++) {
      const side = out[1][i], sum = (out[0][i] * 2) + (side & 1);
      out[0][i] = (sum + side) >> 1; out[1][i] = (sum - side) >> 1;
    }
    r.align(); r.bits(16);
    return n;
  }

  private static subframe(r: BitReader, n: number, bps: number, x: Int32Array): void {
    if (r.bits(1) !== 0) throw new Error("Invalid FLAC subframe");
    const type = r.bits(6);
    const wasted = r.bits(1) ? r.unary() + 1 : 0;
    bps -= wasted;
    if (type === 0) x.fill(r.signed(bps), 0, n);
    else if (type === 1) for (let i = 0; i < n; i++) x[i] = r.signed(bps);
    else if (type >= 8 && type <= 12) {
      const p = type - 8;
      for (let i = 0; i < p; i++) x[i] = r.signed(bps);
      FlacReader.residual(r, n, p, x);
      for (let i = p; i < n; i++) {
        const e = x[i];
        x[i] = p === 0 ? e : p === 1 ? e + x[i - 1] : p === 2 ? e + 2 * x[i - 1] - x[i - 2] : p === 3 ? e + 3 * x[i - 1] - 3 * x[i - 2] + x[i - 3] : e + 4 * x[i - 1] - 6 * x[i - 2] + 4 * x[i - 3] - x[i - 4];
      }
    } else if (type >= 32) {
      const p = (type & 31) + 1;
      for (let i = 0; i < p; i++) x[i] = r.signed(bps);
      const prec = r.bits(4) + 1, shift = r.signed(5);
      if (prec === 16 || shift < 0) throw new Error("Unsupported FLAC LPC parameters");
      const coef = new Float64Array(p);
      for (let j = 0; j < p; j++) coef[j] = r.signed(prec);
      FlacReader.residual(r, n, p, x);
      const div = 2 ** shift;
      for (let i = p; i < n; i++) {
        let s = 0;
        for (let j = 0; j < p; j++) s += coef[j] * x[i - 1 - j];
        x[i] = x[i] + Math.floor(s / div);
      }
    } else throw new Error("Reserved FLAC subframe type");
    if (wasted) for (let i = 0; i < n; i++) x[i] = x[i] * 2 ** wasted;
  }

  private static residual(r: BitReader, n: number, p: number, x: Int32Array): void {
    const method = r.bits(2);
    if (method > 1) throw new Error("Reserved FLAC residual coding");
    const order = r.bits(4), parts = 1 << order, pb = method === 0 ? 4 : 5, esc = (1 << pb) - 1;
    let i = p;
    for (let part = 0; part < parts; part++) {
      const count = (n >> order) - (part === 0 ? p : 0), k = r.bits(pb);
      if (k === esc) {
        const raw = r.bits(5);
        for (let j = 0; j < count; j++) x[i++] = raw ? r.signed(raw) : 0;
      } else {
        for (let j = 0; j < count; j++) {
          const q = r.unary(), u = q * 2 ** k + (k ? r.bits(k) : 0);
          x[i++] = u % 2 === 0 ? u / 2 : -(u + 1) / 2;
        }
      }
    }
  }
}
