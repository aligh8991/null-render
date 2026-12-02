export interface Tone { freq: number; db: number; note: string; midi: number; cents: number }
export interface KeyEstimate { name: string; mode: "major" | "minor"; confidence: number; runnerUp: string }
export interface TempoEstimate { bpm: number; confidence: number; alternates: number[] }
export interface Spectrogram { cols: number; rows: number; minHz: number; maxHz: number; floorDb: number; ceilDb: number; data: Uint8Array }
export interface Overview { columns: number; channels: Float32Array[] }

export interface AnalysisReport {
  format: { sampleRate: number; channels: number; bits: number; frames: number; durationSec: number };
  levels: {
    samplePeakDb: number[]; truePeakDb: number; rmsDb: number[]; rmsTotalDb: number; crestDb: number;
    dcOffset: number[]; clippedSamples: number[];
  };
  loudness: { integrated: number | null; range: number | null; momentaryMax: number | null; shortTermMax: number | null; plr: number | null };
  stereo: { correlation: number | null; midRmsDb: number; sideRmsDb: number; widthDb: number } | null;
  tempo: TempoEstimate | null;
  key: KeyEstimate | null;
  tones: Tone[];
  spectrum: { freqs: number[]; db: number[] };
  spectrogram: Spectrogram;
  overview: Overview;
}

/** JSON-safe subset for the Python bundle (no heavy image data). */
export function reportForExport(r: AnalysisReport): Omit<AnalysisReport, "spectrogram" | "overview"> {
  const { spectrogram: _s, overview: _o, ...rest } = r;
  void _s; void _o;
  return rest;
}

export const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export const noteName = (midi: number) => `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
export const toDb = (x: number) => (x > 1e-10 ? 20 * Math.log10(x) : -200);
