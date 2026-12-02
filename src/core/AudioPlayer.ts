type Listener = () => void;

/** Web Audio transport with a live analyser. The context is created on the first tap (browser autoplay rules). */
export class AudioPlayer {
  private ctx: AudioContext | null = null;
  private buffer: AudioBuffer | null = null;
  private source: AudioBufferSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private startedAt = 0;
  private offset = 0;
  private _playing = false;
  private readonly listeners = new Set<Listener>();
  private td: Float32Array | null = null;

  get playing(): boolean { return this._playing; }
  get duration(): number { return this.buffer?.duration ?? 0; }
  get loaded(): boolean { return this.buffer !== null; }
  get position(): number {
    if (!this.buffer) return 0;
    const t = this._playing && this.ctx ? this.offset + (this.ctx.currentTime - this.startedAt) : this.offset;
    return Math.min(this.buffer.duration, Math.max(0, t));
  }
  onChange(fn: Listener): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  private emit(): void { this.listeners.forEach((l) => l()); }

  /** Returns false if the platform cannot create a buffer at this sample rate. */
  load(planes: Float32Array[], sampleRate: number): boolean {
    this.stop();
    try {
      const buf = new AudioBuffer({ length: planes[0].length, numberOfChannels: Math.min(2, planes.length), sampleRate });
      for (let c = 0; c < buf.numberOfChannels; c++) buf.copyToChannel(planes[c] as Float32Array<ArrayBuffer>, c);
      this.buffer = buf;
      this.offset = 0;
      this.emit();
      return true;
    } catch { this.buffer = null; this.emit(); return false; }
  }

  unload(): void { this.stop(); this.buffer = null; this.emit(); }

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctor({ latencyHint: "playback" });
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 4096;
      this.analyser.smoothingTimeConstant = 0.78;
      this.analyser.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  async play(): Promise<void> {
    if (!this.buffer) return;
    const ctx = this.ensureContext();
    if (ctx.state === "suspended") await ctx.resume();
    if (this.offset >= this.buffer.duration - 0.01) this.offset = 0;
    this.startSource();
  }

  private startSource(): void {
    const ctx = this.ctx!, src = ctx.createBufferSource();
    src.buffer = this.buffer;
    src.connect(this.analyser!);
    src.onended = () => { if (this.source === src && this._playing) { this._playing = false; this.offset = this.duration; this.emit(); } };
    this.detach();
    this.source = src;
    this.startedAt = ctx.currentTime;
    src.start(0, this.offset);
    this._playing = true;
    this.emit();
  }

  private detach(): void {
    if (this.source) { this.source.onended = null; try { this.source.stop(); } catch { /* already stopped */ } this.source.disconnect(); this.source = null; }
  }

  pause(): void {
    if (!this._playing) return;
    this.offset = this.position;
    this.detach();
    this._playing = false;
    this.emit();
  }

  stop(): void { this.detach(); this._playing = false; this.offset = 0; this.emit(); }

  seek(seconds: number): void {
    if (!this.buffer) return;
    this.offset = Math.min(this.buffer.duration, Math.max(0, seconds));
    if (this._playing) this.startSource(); else this.emit();
  }

  /** Magnitude spectrum in dB (analyser units) or null when idle. */
  readSpectrum(out: Float32Array): number | null {
    if (!this.analyser || !this._playing) return null;
    this.analyser.getFloatFrequencyData(out as Float32Array<ArrayBuffer>);
    return this.ctx!.sampleRate;
  }
  get binCount(): number { return this.analyser?.frequencyBinCount ?? 2048; }

  /** Instantaneous peak level of the last 4096 samples, 0..1. */
  readPeak(): number {
    if (!this.analyser || !this._playing) return 0;
    if (!this.td) this.td = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(this.td as Float32Array<ArrayBuffer>);
    let m = 0;
    for (let i = 0; i < this.td.length; i++) { const a = Math.abs(this.td[i]); if (a > m) m = a; }
    return m;
  }
}
