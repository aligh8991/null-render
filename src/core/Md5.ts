/** Incremental MD5 (RFC 1321). Only used to check the checksum stored inside FLAC files. */
const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const K = Uint32Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0);

export class Md5 {
  private a = 0x67452301; private b = 0xefcdab89 | 0; private c = 0x98badcfe | 0; private d = 0x10325476;
  private readonly block = new Uint8Array(64);
  private readonly w = new Uint32Array(16);
  private fill = 0;
  private total = 0;

  update(data: Uint8Array, length = data.length): this {
    this.total += length;
    let i = 0;
    while (i < length) {
      const take = Math.min(64 - this.fill, length - i);
      this.block.set(data.subarray(i, i + take), this.fill);
      this.fill += take; i += take;
      if (this.fill === 64) { this.compress(); this.fill = 0; }
    }
    return this;
  }

  digestHex(): string {
    const bits = this.total * 8, pad = new Uint8Array(((this.fill < 56 ? 56 : 120) - this.fill) + 8);
    pad[0] = 0x80;
    const n = pad.length, lo = bits >>> 0, hi = Math.floor(bits / 4294967296);
    for (let i = 0; i < 4; i++) { pad[n - 8 + i] = (lo >>> (8 * i)) & 255; pad[n - 4 + i] = (hi >>> (8 * i)) & 255; }
    const saved = this.total;
    this.update(pad);
    this.total = saved;
    return [this.a, this.b, this.c, this.d].map((v) => Array.from({ length: 4 }, (_, i) => ((v >>> (8 * i)) & 255).toString(16).padStart(2, "0")).join("")).join("");
  }

  private compress(): void {
    const { w, block } = this;
    for (let i = 0; i < 16; i++) w[i] = block[i * 4] | (block[i * 4 + 1] << 8) | (block[i * 4 + 2] << 16) | (block[i * 4 + 3] << 24);
    let a = this.a, b = this.b, c = this.c, d = this.d;
    for (let i = 0; i < 64; i++) {
      let f: number, g: number;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) & 15; }
      else { f = c ^ (b | ~d); g = (7 * i) & 15; }
      const s = S[(i >> 4) * 4 + (i & 3)], t = (a + f + K[i] + w[g]) | 0;
      a = d; d = c; c = b; b = (b + ((t << s) | (t >>> (32 - s)))) | 0;
    }
    this.a = (this.a + a) | 0; this.b = (this.b + b) | 0; this.c = (this.c + c) | 0; this.d = (this.d + d) | 0;
  }
}
