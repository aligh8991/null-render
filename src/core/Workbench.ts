import { AnalysisReport } from "./Analysis";
import { AudioDecoder, SourceInfo } from "./AudioDecoder";
import { FileIO, fmt } from "./FileIO";
import { LibraryItem, LibraryStore } from "./LibraryStore";
import { Verification } from "./Pipeline";
import { createRunner, JobRunner } from "./Runners";
import { AudioPlayer } from "./AudioPlayer";
import { PythonExporter } from "./PythonExporter";

export type Stage = "idle" | "reading" | "working" | "ready" | "error";
export type ExportKind = "script-embedded" | "script" | "payload" | "bundle" | "report";

export interface WorkState {
  stage: Stage;
  progress: number;
  message: string;
  error: string | null;
  source: SourceInfo | null;
  report: AnalysisReport | null;
  verification: Verification | null;
  sha256: string | null;
  playable: boolean;
  library: LibraryItem[];
  libraryNote: string | null;
  savedId: string | null;
  exporting: ExportKind | null;
}

const INITIAL: WorkState = {
  stage: "idle", progress: 0, message: "", error: null, source: null, report: null, verification: null, sha256: null,
  playable: false, library: [], libraryNote: null, savedId: null, exporting: null,
};

/** Application controller. Owns the session state; React subscribes and renders it. */
export class Workbench {
  readonly player = new AudioPlayer();
  private readonly decoder = new AudioDecoder();
  private readonly library = new LibraryStore();
  private readonly runner: JobRunner = createRunner();
  private readonly listeners = new Set<() => void>();
  private state: WorkState = INITIAL;
  private file: File | null = null;
  private payload: Uint8Array | null = null;
  private job = 0;

  subscribe(fn: () => void): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  get snapshot(): WorkState { return this.state; }
  private set(patch: Partial<WorkState>): void { this.state = { ...this.state, ...patch }; this.listeners.forEach((l) => l()); }

  async open(file: File, savedId: string | null = null): Promise<void> {
    const id = ++this.job;
    this.player.unload();
    this.payload = null;
    this.file = file;
    this.set({ stage: "reading", progress: 0.02, message: "Reading file", error: null, source: null, report: null, verification: null, sha256: null, playable: false, savedId });
    try {
      if (file.size === 0) throw new Error("The file is empty.");
      const { pcm, info } = await this.decoder.decode(file);
      if (id !== this.job) return;
      // Playback copy first: the integer buffers are transferred to the worker and become unusable here.
      const playable = this.player.load(Array.from({ length: pcm.channelCount }, (_, c) => pcm.toFloat(c)), pcm.sampleRate);
      this.set({ stage: "working", source: info, playable, progress: 0.05, message: "Starting analysis" });
      const result = await this.runner.run(pcm, info, (f, message) => { if (id === this.job) this.set({ progress: 0.05 + f * 0.95, message }); });
      if (id !== this.job) return;
      this.payload = result.payload;
      this.set({ stage: "ready", progress: 1, message: "Done", report: result.report, verification: result.verification, sha256: result.sha256 });
    } catch (e) {
      if (id !== this.job) return;
      const raw = e instanceof Error ? e.message : String(e);
      this.set({ stage: "error", error: /memory|allocation/i.test(raw) ? "Not enough memory for this file on this device. Try a shorter file." : raw });
    }
  }

  exporter(): PythonExporter | null {
    const { report, source, sha256 } = this.state;
    if (!report || !source || !sha256 || !this.payload) return null;
    return new PythonExporter({ baseName: source.fileName, payload: this.payload, report, sourceName: source.fileName, exactness: source.exactness, sha256 });
  }

  private async build(kind: ExportKind): Promise<{ blob: Blob; name: string } | null> {
    const x = this.exporter();
    if (!x) return null;
    switch (kind) {
      case "script-embedded": return { blob: x.scriptBlob(true), name: x.scriptName };
      case "script": return { blob: x.scriptBlob(false), name: x.scriptName };
      case "payload": return { blob: x.payloadBlob(), name: x.payloadName };
      case "report": return { blob: x.reportBlob(), name: `${x.slug}.report.json` };
      default: return { blob: await x.bundleBlob(), name: `${x.slug}.null-render.zip` };
    }
  }

  async download(kind: ExportKind, viaShare = false): Promise<void> {
    this.set({ exporting: kind });
    try {
      const out = await this.build(kind);
      if (!out) return;
      if (viaShare) { await FileIO.share(out.blob, out.name); } else FileIO.save(out.blob, out.name);
    } catch (e) {
      this.set({ error: e instanceof Error ? e.message : String(e) });
    } finally { this.set({ exporting: null }); }
  }

  async refreshLibrary(): Promise<void> {
    try { this.set({ library: await this.library.list(), libraryNote: null }); }
    catch { this.set({ libraryNote: "Library storage is not available in this browser mode (private browsing?)." }); }
  }

  async saveToLibrary(): Promise<void> {
    const { source, report } = this.state;
    if (!this.file || !source || !report) return;
    try {
      const id = LibraryStore.newId(), l = report.loudness;
      const summary = [l.integrated === null ? null : `${fmt.db(l.integrated)} LUFS`, report.tempo ? `${report.tempo.bpm.toFixed(1)} BPM` : null, report.key ? `${report.key.name} ${report.key.mode}` : null].filter(Boolean).join(" · ");
      await this.library.persist();
      await this.library.put({ id, name: source.fileName, size: source.fileSize, type: source.mime, savedAt: Date.now(), duration: report.format.durationSec, sampleRate: report.format.sampleRate, exactness: source.exactness, summary, file: this.file });
      this.set({ savedId: id });
      await this.refreshLibrary();
    } catch (e) {
      this.set({ libraryNote: `Could not save: ${e instanceof Error ? e.message : String(e)}` });
    }
  }

  async openFromLibrary(id: string): Promise<void> {
    const item = await this.library.get(id);
    if (!item) return;
    await this.open(new File([item.file], item.name, { type: item.type }), id);
  }

  async downloadFromLibrary(id: string): Promise<void> {
    const item = await this.library.get(id);
    if (item) FileIO.save(item.file, item.name);
  }

  async removeFromLibrary(id: string): Promise<void> {
    await this.library.remove(id);
    if (this.state.savedId === id) this.set({ savedId: null });
    await this.refreshLibrary();
  }

  clearError(): void { this.set({ error: null, stage: this.state.report ? "ready" : "idle" }); }
}
