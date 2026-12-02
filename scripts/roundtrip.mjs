// Round-trip proof: WAV -> NRX1 (TypeScript encoder) -> Python decoder -> WAV, compared byte for byte.
// Run: node scripts/roundtrip.mjs [optional.wav ...]     (needs python3 + numpy)
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "nrx-"));
const bundle = join(dir, "codec.mjs");
await build({
  stdin: {
    contents: `export * from "${root}/src/core/ExactCodec"; export * from "${root}/src/core/Containers"; export * from "${root}/src/core/Pcm"; export * from "${root}/src/core/FlacReader";`,
    resolveDir: root, loader: "ts",
  },
  bundle: true, format: "esm", platform: "node", outfile: bundle, logLevel: "error",
});
const { ExactCodec, WavReader, FlacReader } = await import(bundle);

function makeWav(ch, rate, bits, frames, gen) {
  const bytes = bits >> 3, data = Buffer.alloc(frames * ch * bytes);
  let o = 0;
  for (let i = 0; i < frames; i++) for (let c = 0; c < ch; c++) {
    const v = gen(i, c);
    if (bits === 8) data[o++] = v + 128;
    else if (bits === 16) { data.writeInt16LE(v, o); o += 2; }
    else { data.writeIntLE(v, o, 3); o += 3; }
  }
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(ch, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * ch * bytes, 28);
  h.writeUInt16LE(ch * bytes, 32); h.writeUInt16LE(bits, 34); h.write("data", 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
function rng(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }
const dataOf = (wav) => { let p = 12; while (p < wav.length) { const id = wav.toString("ascii", p, p + 4), n = wav.readUInt32LE(p + 4); if (id === "data") return wav.subarray(p + 8, p + 8 + n); p += 8 + n + (n & 1); } };

const cases = [];
const max = (b) => 2 ** (b - 1) - 1;
for (const bits of [8, 16, 24]) {
  const r = rng(bits), M = max(bits);
  cases.push([`stereo ${bits}-bit music-like`, makeWav(2, 44100, bits, 50000, (i, c) => Math.round(M * 0.6 * Math.sin(i * 0.031 * (c + 1)) + M * 0.1 * (r() - 0.5)))]);
    cases.push([`stereo ${bits}-bit full-scale square`, makeWav(2, 48000, bits, 9000, (i, c) => (((i >> 3) & 1) ^ c ? M : -M - 1))]);
  cases.push([`mono ${bits}-bit noise`, makeWav(1, 22050, bits, 12345, () => Math.round((r() * 2 - 1) * M))]);
}
for (const n of [1, 2, 3, 4, 4095, 4096, 4097, 8193]) cases.push([`stereo 16-bit ${n} frames`, makeWav(2, 44100, 16, n, (i, c) => Math.round(20000 * Math.sin(i * 0.2 + c)))]);
cases.push(["6-channel 24-bit", makeWav(6, 48000, 24, 6000, (i, c) => Math.round(3e6 * Math.sin(i * 0.01 * (c + 1))))]);
cases.push(["digital silence", makeWav(2, 44100, 16, 10000, () => 0)]);
for (const f of process.argv.slice(2)) cases.push([f, readFileSync(f)]);

let failed = 0;
for (const [name, wav] of cases) {
  const buf = wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.length);
  const parsed = WavReader.parse(buf);
  const payload = await new ExactCodec().encode(parsed.pcm, { source: name });
  const back = await new ExactCodec().decode(payload);
  const tsEq = parsed.pcm.equals(back.pcm);
  const nrx = join(dir, "t.nrx"), out = join(dir, "t.wav");
  writeFileSync(nrx, payload);
  const py = spawnSync("python3", [join(root, "python", "null_render_decoder.py"), "--payload", nrx, "--out", out], { encoding: "utf8" });
  let pyEq = false;
  if (py.status === 0) pyEq = Buffer.compare(dataOf(readFileSync(out)), dataOf(wav)) === 0 && /PASS/.test(py.stdout);
  const ratio = (payload.length / dataOf(wav).length * 100).toFixed(1);
  const ok = tsEq.identical && pyEq && back.header.sha256 === parsed.pcm.sha256();
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(36)} ts:${tsEq.identical ? "identical" : tsEq.differingSamples + " diff"}  py:${pyEq ? "identical" : "MISMATCH " + (py.stderr || "").slice(-200)}  size ${ratio}%`);
}
// FLAC: native decoder must reproduce the source exactly and match the MD5 stored by the encoder (needs ffmpeg).
if (spawnSync("ffmpeg", ["-version"]).status === 0) {
  const src = join(dir, "src.wav");
  for (const [label, wav, extra] of [["16-bit stereo", cases[3][1], []], ["24-bit stereo", cases[6][1], ["-sample_fmt", "s32"]], ["16-bit mono", cases[5][1], []]]) {
    writeFileSync(src, wav);
    for (const level of [0, 5, 8, 12]) {
      const flac = join(dir, "t.flac");
      const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-i", src, ...extra, "-compression_level", String(level), flac]);
      if (r.status !== 0) continue;
      const bytes = readFileSync(flac);
      let ok = false, msg = "";
      try {
        const out = FlacReader.parse(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length));
        ok = out.md5 === "verified" && out.pcm.sha256() === WavReader.parse(wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.length)).pcm.sha256();
      } catch (e) { msg = e.message; }
      if (!ok) failed++;
      console.log(`${ok ? "PASS" : "FAIL"}  FLAC ${label} level ${level}`.padEnd(46) + msg);
    }
  }
} else console.log("SKIP  FLAC tests (ffmpeg not found)");
rmSync(dir, { recursive: true, force: true });
if (failed) { console.error(`${failed} case(s) failed`); process.exit(1); }
console.log(`all ${cases.length} cases bit-exact`);
