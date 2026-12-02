/** Minimal ZIP writer (stored, no compression): the payload is already DEFLATE-packed. */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export class ZipWriter {
  private readonly files: { name: Uint8Array; data: Uint8Array; crc: number; offset: number }[] = [];
  private readonly parts: Uint8Array[] = [];
  private offset = 0;

  add(name: string, data: Uint8Array | string): this {
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
    const nm = new TextEncoder().encode(name), crc = crc32(bytes);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true);
    h.setUint16(10, 0, true); h.setUint16(12, 0x21, true); // 1980-01-01
    h.setUint32(14, crc, true); h.setUint32(18, bytes.length, true); h.setUint32(22, bytes.length, true); h.setUint16(26, nm.length, true);
    this.files.push({ name: nm, data: bytes, crc, offset: this.offset });
    for (const p of [new Uint8Array(h.buffer), nm, bytes]) { this.parts.push(p); this.offset += p.length; }
    return this;
  }

  toBlob(): Blob {
    const start = this.offset, central: Uint8Array[] = [];
    for (const f of this.files) {
      const h = new DataView(new ArrayBuffer(46));
      h.setUint32(0, 0x02014b50, true); h.setUint16(4, 20, true); h.setUint16(6, 20, true); h.setUint16(8, 0x0800, true);
      h.setUint16(14, 0x21, true); h.setUint32(16, f.crc, true); h.setUint32(20, f.data.length, true); h.setUint32(24, f.data.length, true);
      h.setUint16(28, f.name.length, true); h.setUint32(42, f.offset, true);
      central.push(new Uint8Array(h.buffer), f.name);
    }
    const size = central.reduce((a, b) => a + b.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, this.files.length, true); end.setUint16(10, this.files.length, true);
    end.setUint32(12, size, true); end.setUint32(16, start, true);
    return new Blob([...this.parts, ...central, new Uint8Array(end.buffer)] as unknown as BlobPart[], { type: "application/zip" });
  }
}
