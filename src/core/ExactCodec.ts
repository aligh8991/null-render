import { BitDepth, PcmData } from "./Pcm";

/**
 * NRX1: the lossless container behind Null Render.
 *
 * Per block of 4096 frames each channel (after an optional stereo transform) is predicted with a
 * fixed polynomial predictor of order 0-3. The integer residual is zig-zag mapped, split into four
 * byte planes and DEFLATE-compressed. Decoding is integer-only: repeated cumulative sums, so the
 * Python decoder (NumPy) and this TypeScript decoder reproduce every sample exactly.
 *
 * Layout: "NRX1" | u32 headerLen | header JSON | u32 chunkCount | chunks[{u32 raw, u32 comp, bytes}]
 * Chunks: meta, then per slot: warm-up samples (int32 LE), residual byte planes 0..3.
 */
export interface NrxHeader {
  v: 1;
  sampleRate: number;
  channels: number;
  bits: BitDepth;
  frames: number;
  blockSize: number;
  sha256: string;
  [extra: string]: unknown;
}

const MAGIC = [0x4e, 0x52, 0x58, 0x31];
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
if (!LITTLE_ENDIAN) throw new Error("Big-endian hosts are not supported");

async function pipe(data: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const src = new Blob([data as unknown as BlobPart]).stream().pipeThrough(stream as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(src as unknown as ReadableStream).arrayBuffer());
}
const deflate = (d: Uint8Array) => pipe(d, new CompressionStream("deflate"));
const inflate = (d: Uint8Array) => pipe(d, new DecompressionStream("deflate"));

/** Sum of |residual| of the order-p fixed predictor over x[0..n). */
function cost(x: Int32Array, n: number, p: number): number {
  let s = 0;
  switch (p) {
    case 0: for (let i = 0; i < n; i++) s += Math.abs(x[i]); break;
    case 1: for (let i = 1; i < n; i++) s += Math.abs(x[i] - x[i - 1]); break;
    case 2: for (let i = 2; i < n; i++) s += Math.abs(x[i] - 2 * x[i - 1] + x[i - 2]); break;
    default: for (let i = 3; i < n; i++) s += Math.abs(x[i] - 3 * x[i - 1] + 3 * x[i - 2] - x[i - 3]);
  }
  return s;
}

function bestOrder(x: Int32Array, n: number): { p: number; c: number } {
  let p = 0, c = cost(x, n, 0);
  for (let q = 1; q <= 3 && q <= n; q++) { const k = cost(x, n, q); if (k < c) { c = k; p = q; } }
  return { p, c };
}

export class ExactCodec {
  static readonly BLOCK = 4096;

  async encode(pcm: PcmData, extra: Record<string, unknown> = {}): Promise<Uint8Array> {
    const B = ExactCodec.BLOCK, C = pcm.channelCount, F = pcm.frames;
    const blocks = Math.ceil(F / B), stereo = C === 2;
    const metaStride = stereo ? 3 : C;
    const meta = new Uint8Array(blocks * metaStride);
    const res = Array.from({ length: C }, () => new Uint32Array(F));
    const resLen = new Array<number>(C).fill(0);
    const warm = Array.from({ length: C }, () => new Int32Array(blocks * 3));
    const warmLen = new Array<number>(C).fill(0);
    const mid = new Int32Array(B), side = new Int32Array(B);

    const emit = (slot: number, x: Int32Array, n: number, p: number) => {
      for (let i = 0; i < p; i++) warm[slot][warmLen[slot]++] = x[i];
      const out = res[slot];
      let o = resLen[slot];
      for (let i = p; i < n; i++) {
        let r: number;
        if (p === 0) r = x[i];
        else if (p === 1) r = x[i] - x[i - 1];
        else if (p === 2) r = x[i] - 2 * x[i - 1] + x[i - 2];
        else r = x[i] - 3 * x[i - 1] + 3 * x[i - 2] - x[i - 3];
        out[o++] = ((r << 1) ^ (r >> 31)) >>> 0;
      }
      resLen[slot] = o;
    };

    for (let b = 0, s = 0; b < blocks; b++, s += B) {
      const n = Math.min(B, F - s);
      if (!stereo) {
        for (let c = 0; c < C; c++) {
          const x = pcm.channels[c].subarray(s, s + n);
          const { p } = bestOrder(x, n);
          meta[b * metaStride + c] = p;
          emit(c, x, n, p);
        }
        continue;
      }
      const L = pcm.channels[0].subarray(s, s + n), R = pcm.channels[1].subarray(s, s + n);
      for (let i = 0; i < n; i++) { side[i] = L[i] - R[i]; mid[i] = (L[i] + R[i]) >> 1; }
      const oL = bestOrder(L, n), oR = bestOrder(R, n), oM = bestOrder(mid, n), oS = bestOrder(side, n);
      const cand = [oL.c + oR.c, oL.c + oS.c, oS.c + oR.c, oM.c + oS.c];
      let mode = 0;
      for (let m = 1; m < 4; m++) if (cand[m] < cand[mode]) mode = m;
      const pick = [[L, oL, R, oR], [L, oL, side, oS], [side, oS, R, oR], [mid, oM, side, oS]][mode] as [Int32Array, { p: number }, Int32Array, { p: number }];
      meta[b * 3] = mode; meta[b * 3 + 1] = pick[1].p; meta[b * 3 + 2] = pick[3].p;
      emit(0, pick[0], n, pick[1].p);
      emit(1, pick[2], n, pick[3].p);
    }

    const header: NrxHeader = { v: 1, sampleRate: pcm.sampleRate, channels: C, bits: pcm.bits, frames: F, blockSize: B, sha256: pcm.sha256(), ...extra };
    const raws: Uint8Array[] = [meta];
    for (let c = 0; c < C; c++) {
      raws.push(new Uint8Array(warm[c].buffer, 0, warmLen[c] * 4));
      const r = res[c], len = resLen[c];
      for (let plane = 0; plane < 4; plane++) {
        const sh = plane * 8, u = new Uint8Array(len);
        for (let i = 0; i < len; i++) u[i] = (r[i] >>> sh) & 255;
        raws.push(u);
      }
    }
    const comps = await Promise.all(raws.map(deflate));
    const head = new TextEncoder().encode(JSON.stringify(header));
    let total = 4 + 4 + head.length + 4;
    comps.forEach((c) => (total += 8 + c.length));
    const out = new Uint8Array(total), dv = new DataView(out.buffer);
    out.set(MAGIC, 0);
    dv.setUint32(4, head.length, true);
    out.set(head, 8);
    let o = 8 + head.length;
    dv.setUint32(o, comps.length, true); o += 4;
    comps.forEach((c, i) => { dv.setUint32(o, raws[i].length, true); dv.setUint32(o + 4, c.length, true); out.set(c, o + 8); o += 8 + c.length; });
    return out;
  }

  async decode(bytes: Uint8Array): Promise<{ pcm: PcmData; header: NrxHeader }> {
    if (MAGIC.some((m, i) => bytes[i] !== m)) throw new Error("Not an NRX1 payload");
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const hl = dv.getUint32(4, true);
    const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + hl))) as NrxHeader;
    let o = 8 + hl;
    const count = dv.getUint32(o, true); o += 4;
    const parts: Promise<Uint8Array>[] = [];
    for (let i = 0; i < count; i++) {
      const comp = dv.getUint32(o + 4, true);
      parts.push(inflate(bytes.subarray(o + 8, o + 8 + comp)));
      o += 8 + comp;
    }
    const chunks = await Promise.all(parts);
    const { channels: C, frames: F, blockSize: B } = header;
    const blocks = Math.ceil(F / B), stereo = C === 2, metaStride = stereo ? 3 : C;
    const meta = chunks[0];
    const warm: Int32Array[] = [], res: Int32Array[] = [];
    for (let c = 0; c < C; c++) {
      const w = chunks[1 + c * 5];
      warm.push(new Int32Array(w.buffer.slice(w.byteOffset, w.byteOffset + w.length)));
      const planes = [1, 2, 3, 4].map((k) => chunks[1 + c * 5 + k]);
      const len = planes[0].length, r = new Int32Array(len);
      for (let i = 0; i < len; i++) {
        const u = (planes[0][i] | (planes[1][i] << 8) | (planes[2][i] << 16) | (planes[3][i] << 24)) >>> 0;
        r[i] = (u >>> 1) ^ -(u & 1);
      }
      res.push(r);
    }
    const out = Array.from({ length: C }, () => new Int32Array(F));
    const wp = new Array<number>(C).fill(0), rp = new Array<number>(C).fill(0);
    const slotA = new Int32Array(B), slotB = new Int32Array(B);

    const rebuild = (slot: number, p: number, n: number, dst: Int32Array) => {
      const w = warm[slot], r = res[slot];
      const wo = wp[slot], ro = rp[slot];
      for (let i = 0; i < p; i++) dst[i] = w[wo + i];
      for (let i = p; i < n; i++) {
        const e = r[ro + i - p];
        dst[i] = p === 0 ? e : p === 1 ? e + dst[i - 1] : p === 2 ? e + 2 * dst[i - 1] - dst[i - 2] : e + 3 * dst[i - 1] - 3 * dst[i - 2] + dst[i - 3];
      }
      wp[slot] += p; rp[slot] += n - p;
    };

    for (let b = 0, s = 0; b < blocks; b++, s += B) {
      const n = Math.min(B, F - s);
      if (!stereo) {
        for (let c = 0; c < C; c++) rebuild(c, meta[b * metaStride + c], n, out[c].subarray(s, s + n));
        continue;
      }
      const mode = meta[b * 3];
      rebuild(0, meta[b * 3 + 1], n, slotA);
      rebuild(1, meta[b * 3 + 2], n, slotB);
      const L = out[0], R = out[1];
      for (let i = 0; i < n; i++) {
        const a = slotA[i], d = slotB[i];
        if (mode === 0) { L[s + i] = a; R[s + i] = d; }
        else if (mode === 1) { L[s + i] = a; R[s + i] = a - d; }
        else if (mode === 2) { L[s + i] = a + d; R[s + i] = d; }
        else { const sum = (a * 2) + (d & 1); L[s + i] = (sum + d) >> 1; R[s + i] = (sum - d) >> 1; }
      }
    }
    return { pcm: new PcmData(out, header.sampleRate, header.bits), header };
  }
}
