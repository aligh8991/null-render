import { AiffReader, WavReader } from "./Containers";
import { FlacReader } from "./FlacReader";
import { Exactness, PcmData } from "./Pcm";

export interface SourceInfo {
  fileName: string;
  fileSize: number;
  mime: string;
  container: string;
  exactness: Exactness;
  /** False when the sample rate of a compressed file could not be read from its headers. */
  rateVerified: boolean;
  notes: string[];
}
export interface DecodedAudio { pcm: PcmData; info: SourceInfo }

/** Reads the native sample rate from compressed containers so the browser decoder never resamples. */
export class RateSniffer {
  static detect(b: Uint8Array): { rate: number; kind: string } | null {
    const ascii = (o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n));
    if (ascii(0, 4) === "fLaC" && b.length > 22) return { rate: (b[18] << 12) | (b[19] << 4) | (b[20] >> 4), kind: "FLAC" };
    if (ascii(0, 4) === "OggS") {
      const head = new TextDecoder("latin1").decode(b.subarray(0, Math.min(b.length, 4096)));
      const o = head.indexOf("\x01vorbis");
      if (o >= 0) return { rate: new DataView(b.buffer, b.byteOffset + o + 12, 4).getUint32(0, true), kind: "Ogg Vorbis" };
      if (head.includes("OpusHead")) return { rate: 48000, kind: "Ogg Opus" };
    }
    if (ascii(4, 4) === "ftyp") {
      const lim = Math.min(b.length - 36, 1 << 22);
      for (let i = 0; i < lim; i++) {
        if (b[i] === 0x6d && b[i + 1] === 0x70 && b[i + 2] === 0x34 && b[i + 3] === 0x61) { // 'mp4a'
          const r = (b[i + 28] << 8) | b[i + 29];
          if (r >= 8000) return { rate: r, kind: "AAC / M4A" };
        }
      }
    }
    let p = 0;
    if (ascii(0, 3) === "ID3" && b.length > 10) p = 10 + (((b[6] & 127) << 21) | ((b[7] & 127) << 14) | ((b[8] & 127) << 7) | (b[9] & 127));
    for (let i = p; i < Math.min(b.length - 4, p + 65536); i++) {
      if (b[i] === 0xff && (b[i + 1] & 0xe0) === 0xe0) {
        const ver = (b[i + 1] >> 3) & 3, layer = (b[i + 1] >> 1) & 3, idx = (b[i + 2] >> 2) & 3;
        if (ver === 1 || layer === 0 || idx === 3) continue;
        const base = [44100, 48000, 32000][idx];
        return { rate: ver === 3 ? base : ver === 2 ? base / 2 : base / 4, kind: "MP3" };
      }
    }
    return null;
  }
}

/** Chooses the most exact route: native WAV/AIFF integer PCM, otherwise the browser's own decoder. */
export class AudioDecoder {
  async decode(file: File): Promise<DecodedAudio> {
    const buf = await file.arrayBuffer();
    const base = { fileName: file.name, fileSize: file.size, mime: file.type || "application/octet-stream" };
    if (WavReader.matches(buf) || AiffReader.matches(buf)) {
      const parsed = WavReader.matches(buf) ? WavReader.parse(buf) : AiffReader.parse(buf);
      return {
        pcm: parsed.pcm,
        info: { ...base, container: parsed.label, exactness: parsed.exact ? "bit-exact" : "decoded-24bit", rateVerified: true, notes: parsed.notes },
      };
    }
    const bytes = new Uint8Array(buf);
    const flacNotes: string[] = [];
    if (FlacReader.matches(bytes)) {
      try {
        const flac = FlacReader.parse(bytes);
        return {
          pcm: flac.pcm,
          info: { ...base, container: `FLAC ${flac.pcm.bits}-bit (lossless)`, exactness: "bit-exact", rateVerified: true,
            notes: [flac.md5 === "verified" ? "Decoded natively. The MD5 stored in the file by the encoder matches the decoded samples." : "Decoded natively. This file stores no MD5, so the samples could not be checked against the encoder's checksum."] },
        };
      } catch (e) {
        flacNotes.push(`Native FLAC decode failed (${e instanceof Error ? e.message : "unknown"}); the browser decoder was used instead, which is not guaranteed bit-exact.`);
      }
    }
    const sniff = RateSniffer.detect(bytes);
    const notes: string[] = [...flacNotes,
      "Lossy source: the audio is exactly what your browser's decoder outputs, stored at 24-bit. For the original bits, upload the WAV, AIFF or FLAC master.",
    ];
    if (!sniff) notes.push("Could not read the sample rate from the file header; the browser's default rate was used, which may resample.");
    const rate = sniff?.rate ?? 44100;
    const Offline = window.OfflineAudioContext ?? (window as unknown as { webkitOfflineAudioContext: typeof OfflineAudioContext }).webkitOfflineAudioContext;
    let audio: AudioBuffer;
    try {
      audio = await new Offline(2, 1, Math.min(96000, Math.max(8000, rate))).decodeAudioData(buf.slice(0));
    } catch {
      throw new Error("This file could not be decoded. Try WAV, AIFF, FLAC, MP3 or M4A.");
    }
    if (audio.sampleRate !== rate) notes.push(`Browser decoded at ${audio.sampleRate} Hz, source reports ${rate} Hz.`);
    const planes = Array.from({ length: audio.numberOfChannels }, (_, c) => audio.getChannelData(c));
    const rateOk = !!sniff && audio.sampleRate === rate;
    return {
      pcm: PcmData.fromFloat(planes, audio.sampleRate),
      info: { ...base, container: sniff?.kind ?? "Compressed audio", exactness: "decoded-24bit", rateVerified: rateOk, notes },
    };
  }
}
