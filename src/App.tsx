import { Component } from "react";
import { FileIO } from "./core/FileIO";
import { ExportKind, WorkState, Workbench } from "./core/Workbench";
import { Button } from "./components/Button";
import { Footer, Header, TabBar } from "./components/Chrome";
import { ExportPanel, ImportPanel, LibraryPanel, ProgressPanel, StatGrid, TonesList, VerificationCard } from "./components/Panels";
import { SoundWave } from "./components/SoundWave";
import { SpectrogramView, SpectrumView, Transport, WaveformView } from "./components/Visuals";

interface State { w: WorkState; share: boolean }

export class App extends Component<object, State> {
  private readonly bench = new Workbench();
  private off?: () => void;
  state: State = { w: this.bench.snapshot, share: false };

  componentDidMount() {
    this.off = this.bench.subscribe(() => this.setState({ w: this.bench.snapshot }));
    this.setState({ share: FileIO.supportsFileShare() });
    void this.bench.refreshLibrary();
  }
  componentWillUnmount() { this.off?.(); }

  private onFile = (f: File) => { void this.bench.open(f); };
  private onSave = (k: ExportKind, share: boolean) => { void this.bench.download(k, share); };

  render() {
    const { w, share } = this.state, { report, source, verification, sha256, stage } = w, busy = stage === "reading" || stage === "working";
    const ex = this.bench.exporter();
    return (
      <>
        <a className="skip-link" href="#main">Skip to content</a>
        <Header />
        <main id="main">
          <section id="import" className="hero" aria-labelledby="hero-title">
            <div className="container hero__inner">
              <p className="eyebrow hero__eyebrow">Audio · Exact render</p>
              <h1 id="hero-title" className="hero__title">Render it back.<br /><em>Null it to silence.</em></h1>
              <p className="hero__intro"><strong>Import a track.</strong> Null Render measures it, then writes the Python that rebuilds every sample. Bit for bit, on your device.</p>
              <ImportPanel stage={stage} source={source} report={report} onFile={this.onFile} />
              {busy && <ProgressPanel progress={w.progress} message={w.message} />}
              {w.error && (
                <div className="alert" role="alert">
                  <p>{w.error}</p>
                  <Button variant="ghost" onClick={() => this.bench.clearError()}>Dismiss</Button>
                </div>
              )}
              <p className="note">Importing from SoundCloud? A web page cannot pull audio from a stream. Export your master from your DAW, or download your own upload, then choose the file here.</p>
              <SoundWave />
            </div>
          </section>

          <section id="analyse" className="section section--rule" aria-labelledby="analyse-title">
            <div className="container">
              <p className="eyebrow">01 · Analyse</p>
              <h2 id="analyse-title">What is in <em>the file</em></h2>
              {!report ? <p className="lead">Levels, loudness, tones, tempo and key appear here once a file is loaded.</p> : (
                <div className="stack">
                  <div className="viz">
                    <WaveformView overview={report.overview} player={this.bench.player} />
                    <Transport player={this.bench.player} disabled={!w.playable} />
                    {!w.playable && <p className="muted">Playback is not available for this sample rate on this device. Analysis and export still work.</p>}
                  </div>
                  <StatGrid report={report} />
                  <h3 className="h-sm">Spectrum</h3>
                  <div className="viz"><SpectrumView freqs={report.spectrum.freqs} db={report.spectrum.db} player={this.bench.player} sampleRate={report.format.sampleRate} />
                    <p className="viz__cap mono">Average level, 1/6 octave, dBFS. Brass line: live while playing.</p></div>
                  <h3 className="h-sm">Spectrogram</h3>
                  <div className="viz"><SpectrogramView data={report.spectrogram} /><p className="viz__cap mono">20 Hz to {Math.round(report.spectrogram.maxHz / 1000)} kHz, log scale. −100 to −10 dBFS.</p></div>
                  <h3 className="h-sm">Tones</h3>
                  <p className="muted">Strongest sustained pitches by average level, with note name and tuning offset from A440.</p>
                  <TonesList tones={report.tones} />
                </div>
              )}
            </div>
          </section>

          <section id="render" className="section section--rule" aria-labelledby="render-title">
            <div className="container">
              <p className="eyebrow">02 · Render</p>
              <h2 id="render-title">Python that <em>rebuilds it</em></h2>
              {!report || !verification || !sha256 || !source || !ex ? <p className="lead">The script, payload and null-test result appear here after analysis.</p> : (
                <div className="stack">
                  <VerificationCard v={verification} sha={sha256} exact={source.exactness === "bit-exact"} samples={report.format.frames * report.format.channels} />
                  <ExportPanel exporting={w.exporting} payloadBytes={verification.payloadBytes} share={share} onSave={this.onSave}
                    scriptName={ex.scriptName} payloadName={ex.payloadName} preview={ex.preview()} />
                </div>
              )}
            </div>
          </section>

          <section id="library" className="section section--rule" aria-labelledby="library-title">
            <div className="container">
              <p className="eyebrow">03 · Library</p>
              <h2 id="library-title">Kept <em>on this device</em></h2>
              <LibraryPanel items={w.library} note={w.libraryNote} savedId={w.savedId} canSave={stage === "ready"}
                onSave={() => void this.bench.saveToLibrary()} onOpen={(id) => void this.bench.openFromLibrary(id)}
                onDownload={(id) => void this.bench.downloadFromLibrary(id)} onRemove={(id) => void this.bench.removeFromLibrary(id)} />
            </div>
          </section>
        </main>
        <Footer />
        <TabBar />
      </>
    );
  }
}
