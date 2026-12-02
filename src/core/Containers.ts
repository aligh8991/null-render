import { BitDepth, PcmData } from "./Pcm";

export interface ParsedAudio { pcm: PcmData; label: string; exact: boolean; notes: string[] }

const tag = (v: DataView, o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));

/** Reads integer PCM from RIFF/WAVE. 8, 16 and 24 bit are kept bit-exact; 32-bit int and float are quantised to 24 bit. */
export class WavReader {
  static matches(buf: ArrayBuffer): boolean {
    if (buf.byteLength < 12) return false;
    const v = new DataView(buf);
    return tag(v, 0) === "RIFF" && tag(v, 8) === "WAVE";
  }

  static parse(buf: ArrayBuffer): ParsedAudio {
    const v = new DataView(buf);
    let fmt: { tag: number; ch: number; rate: number; align: number; bits: number } | null = null;
    let dataOff = -1, dataLen = 0;
    for (let p = 12; p + 8 <= buf.byteLength;) {
      const id = tag(v, p);
      let size = v.getUint32(p + 4, true);
      const body = p + 8;
      if (id === "fmt ") {
        let t = v.getUint16(body, true);
        const bits = v.getUint16(body + 14, true);
        if (t === 0xfffe && size >= 26) t = v.getUint16(body + 24, true);
        fmt = { tag: t, ch: v.getUint16(body + 2, true), rate: v.getUint32(body + 4, true), align: v.getUint16(body + 12, true), bits };
      } else if (id === "data") {
        dataOff = body;
        if (size === 0xffffffff || body + size > buf.byteLength) size = buf.byteLength - body;
        dataLen = size;
        break;
      }
      p = body + size + (size & 1);
    }
    if (!fmt || dataOff < 0) throw new Error("WAV file is missing its fmt or data chunk");
    const { ch, rate, bits, tag: t } = fmt;
    if (ch < 1 || ch > 8) throw new Error(`Unsupported channel count: ${ch}`);
    const bytes = bits >> 3;
    if (bits % 8 !== 0 || (fmt.align !== 0 && fmt.align !== bytes * ch)) throw new Error("Unsupported WAV sample packing");
    const frames = Math.floor(dataLen / (bytes * ch));
    const planes = Array.from({ length: ch }, () => new Int32Array(frames));
    const notes: string[] = [];
    const stride = bytes * ch;

    if (t === 1 && (bits === 8 || bits === 16 || bits === 24)) {
      for (let c = 0; c < ch; c++) {
        const out = planes[c];
        let q = dataOff + c * bytes;
        if (bits === 8) for (let i = 0; i < frames; i++, q += stride) out[i] = v.getUint8(q) - 128;
        else if (bits === 16) for (let i = 0; i < frames; i++, q += stride) out[i] = v.getInt16(q, true);
        else for (let i = 0; i < frames; i++, q += stride) out[i] = ((v.getUint8(q) | (v.getUint8(q + 1) << 8) | (v.getUint8(q + 2) << 16)) << 8) >> 8;
      }
      return { pcm: new PcmData(planes, rate, bits as BitDepth), label: `WAV PCM ${bits}-bit`, exact: true, notes };
    }
    if (t === 1 && bits === 32) {
      for (let c = 0; c < ch; c++) for (let i = 0, q = dataOff + c * 4; i < frames; i++, q += stride) planes[c][i] = Math.max(-8388608, Math.min(8388607, (v.getInt32(q, true) + 128) >> 8));
      notes.push("32-bit integer source quantised to 24-bit.");
      return { pcm: new PcmData(planes, rate, 24), label: "WAV PCM 32-bit", exact: false, notes };
    }
    if (t === 3 && (bits === 32 || bits === 64)) {
      for (let c = 0; c < ch; c++) for (let i = 0, q = dataOff + c * bytes; i < frames; i++, q += stride) {
        const x = bits === 32 ? v.getFloat32(q + 0, true) : v.getFloat64(q, true);
        planes[c][i] = Math.max(-8388608, Math.min(8388607, Math.round(x * 8388608)));
      }
      notes.push(`${bits}-bit float source quantised to 24-bit integer.`);
      return { pcm: new PcmData(planes, rate, 24), label: `WAV float ${bits}-bit`, exact: false, notes };
    }
    throw new Error(`Unsupported WAV encoding (format ${t}, ${bits}-bit)`);
  }
}

/** Reads AIFF and AIFF-C ('NONE' and little-endian 'sowt') integer PCM. */
export class AiffReader {
  static matches(buf: ArrayBuffer): boolean {
    if (buf.byteLength < 12) return false;
    const v = new DataView(buf);
    return tag(v, 0) === "FORM" && (tag(v, 8) === "AIFF" || tag(v, 8) === "AIFC");
  }

  private static extended(v: DataView, o: number): number {
    const exp = (v.getUint16(o) & 0x7fff) - 16383;
    const mant = v.getUint32(o + 2) * 4294967296 + v.getUint32(o + 6);
    return Math.round(mant * 2 ** (exp - 63));
  }

  static parse(buf: ArrayBuffer): ParsedAudio {
    const v = new DataView(buf);
    const aifc = tag(v, 8) === "AIFC";
    let ch = 0, frames = 0, bits = 0, rate = 0, little = false, off = -1;
    for (let p = 12; p + 8 <= buf.byteLength;) {
      const id = tag(v, p), size = v.getUint32(p + 4), body = p + 8;
      if (id === "COMM") {
        ch = v.getUint16(body); frames = v.getUint32(body + 2); bits = v.getUint16(body + 6); rate = AiffReader.extended(v, body + 8);
        if (aifc) {
          const comp = tag(v, body + 18);
          if (comp === "sowt") little = true;
          else if (comp !== "NONE") throw new Error(`Unsupported AIFF-C compression: ${comp}`);
        }
      } else if (id === "SSND") off = body + 8 + v.getUint32(body);
      p = body + size + (size & 1);
    }
    if (!ch || off < 0) throw new Error("AIFF file is missing its COMM or SSND chunk");
    if (bits !== 8 && bits !== 16 && bits !== 24) throw new Error(`Unsupported AIFF bit depth: ${bits}`);
    const bytes = bits >> 3, stride = bytes * ch;
    frames = Math.min(frames, Math.floor((buf.byteLength - off) / stride));
    const planes = Array.from({ length: ch }, () => new Int32Array(frames));
    for (let c = 0; c < ch; c++) for (let i = 0, q = off + c * bytes; i < frames; i++, q += stride) {
      let x: number;
      if (bits === 8) x = v.getInt8(q);
      else if (bits === 16) x = v.getInt16(q, little);
      else x = little ? ((v.getUint8(q) | (v.getUint8(q + 1) << 8) | (v.getUint8(q + 2) << 16)) << 8) >> 8
                      : ((v.getUint8(q + 2) | (v.getUint8(q + 1) << 8) | (v.getUint8(q) << 16)) << 8) >> 8;
      planes[c][i] = x;
    }
    return { pcm: new PcmData(planes, rate, bits as BitDepth), label: `AIFF PCM ${bits}-bit`, exact: true, notes: [] };
  }
}
