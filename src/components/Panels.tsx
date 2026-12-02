import { ChangeEvent, Component, createRef, DragEvent, ReactNode } from "react";
import { AnalysisReport, Tone } from "../core/Analysis";
import { SourceInfo } from "../core/AudioDecoder";
import { fmt } from "../core/FileIO";
import { LibraryItem } from "../core/LibraryStore";
import { Verification } from "../core/Pipeline";
import { ExportKind, Stage } from "../core/Workbench";
import { Button } from "./Button";
import { Icon } from "./Icon";

export const ACCEPT = "audio/*,.wav,.wave,.aif,.aiff,.aifc,.flac,.mp3,.m4a,.aac,.ogg,.opus";

/** Status chip. Colour is always paired with an icon and a word (brand rule). */
export class Badge extends Component<{ tone: "ok" | "warn" | "bad"; children: ReactNode }> {
  render() {
    const { tone, children } = this.props;
    return <span className={`badge badge--${tone}`}><Icon name={tone === "ok" ? "check" : "alert"} />{children}</span>;
  }
}

interface ImportProps { stage: Stage; source: SourceInfo | null; report: AnalysisReport | null; onFile: (f: File) => void }
interface ImportState { over: boolean }

export class ImportPanel extends Component<ImportProps, ImportState> {
  state: ImportState = { over: false };
  private readonly input = createRef<HTMLInputElement>();

  private pick = () => this.input.current?.click();
  private change = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) this.props.onFile(f);
    e.target.value = "";
  };
  private over = (e: DragEvent<HTMLDivElement>) => { e.preventDefault(); this.setState({ over: true }); };
  private leave = () => this.setState({ over: false });
  private drop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault(); this.setState({ over: false });
    const f = e.dataTransfer.files?.[0];
    if (f) this.props.onFile(f);
  };

  render() {
    const { stage, source, report } = this.props, busy = stage === "reading" || stage === "working";
    return (
      <div className={`drop${this.state.over ? " is-over" : ""}`} onDragOver={this.over} onDragLeave={this.leave} onDrop={this.drop}>
        <input ref={this.input} className="sr-only" type="file" accept={ACCEPT} onChange={this.change} tabIndex={-1} aria-label="Choose an audio file" />
        <div className="btn-row">
          <Button icon="upload" onClick={this.pick} disabled={busy}>{source ? "Choose another file" : "Choose audio file"}</Button>
        </div>
        <p className="drop__hint mono">WAV · AIFF · FLAC · MP3 · M4A · OGG<span className="drop__desk"> · or drop a file here</span></p>
        {source && (
          <dl className="file">
            <div><dt>File</dt><dd className="mono">{source.fileName}</dd></div>
            <div><dt>Source</dt><dd>{source.container} · {fmt.bytes(source.fileSize)}</dd></div>
            {report && <div><dt>Format</dt><dd className="mono">{report.format.sampleRate / 1000} kHz · {report.format.bits}-bit · {report.format.channels} ch · {fmt.time(report.format.durationSec)}</dd></div>}
            <div><dt>Exactness</dt><dd>{source.exactness === "bit-exact"
              ? <Badge tone="ok">Bit-exact source</Badge> : <Badge tone="warn">Decoded to 24-bit</Badge>}</dd></div>
            {source.notes.map((n) => <p key={n} className="file__note">{n}</p>)}
          </dl>
        )}
      </div>
    );
  }
}

export class ProgressPanel extends Component<{ progress: number; message: string }> {
  render() {
    const pct = Math.round(this.props.progress * 100);
    return (
      <div className="progress" role="status" aria-live="polite">
        <div className="progress__row"><span className="mono">{this.props.message}</span><span className="mono">{pct}%</span></div>
        <div className="progress__bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><span style={{ width: `${pct}%` }} /></div>
      </div>
    );
  }
}

interface Tile { label: string; value: string; unit?: string; sub?: string; tone?: "ok" | "warn" | "bad"; note?: string }

export class StatGrid extends Component<{ report: AnalysisReport }> {
  private tiles(): Tile[] {
    const r = this.props.report, l = r.loudness, v = r.levels;
    const dc = Math.max(...v.dcOffset.map(Math.abs)) * 100, clipped = v.clippedSamples.reduce((a, b) => a + b, 0);
    const tp = v.truePeakDb;
    return [
      { label: "Integrated", value: fmt.db(l.integrated), unit: "LUFS", sub: "BS.1770-4, gated" },
      { label: "Loudness range", value: l.range === null ? "–" : l.range.toFixed(1), unit: "LU", sub: "EBU Tech 3342" },
      { label: "True peak", value: fmt.db(tp, 2), unit: "dBTP", sub: "4× oversampled, ±0.2 dB", tone: tp > 0 ? "bad" : tp > -1 ? "warn" : "ok", note: tp > 0 ? "Over" : tp > -1 ? "Hot" : "Safe" },
      { label: "PLR", value: l.plr === null ? "–" : l.plr.toFixed(1), unit: "dB", sub: "true peak − integrated" },
      { label: "RMS", value: fmt.db(v.rmsTotalDb), unit: "dBFS", sub: `crest ${v.crestDb.toFixed(1)} dB` },
      { label: "Tempo", value: r.tempo ? r.tempo.bpm.toFixed(2) : "–", unit: "BPM", sub: r.tempo ? `confidence ${Math.round(r.tempo.confidence * 100)}% · or ${r.tempo.alternates.join(" / ")}` : "not enough rhythm" },
      { label: "Key", value: r.key ? `${r.key.name} ${r.key.mode}` : "–", sub: r.key ? `fit ${Math.round(r.key.confidence * 100)}% · next ${r.key.runnerUp}` : undefined },
      { label: "Stereo", value: r.stereo?.correlation == null ? "mono" : r.stereo.correlation.toFixed(2), unit: r.stereo ? "corr" : undefined, sub: r.stereo ? `side ${fmt.db(r.stereo.widthDb)} dB vs mid` : undefined, tone: r.stereo?.correlation != null && r.stereo.correlation < 0 ? "warn" : undefined, note: r.stereo?.correlation != null && r.stereo.correlation < 0 ? "Phase risk" : undefined },
      { label: "DC offset", value: dc.toFixed(3), unit: "% FS", tone: dc > 0.5 ? "warn" : "ok", note: dc > 0.5 ? "High" : "Clean" },
      { label: "Clipped samples", value: clipped.toLocaleString("en-US"), tone: clipped > 0 ? "bad" : "ok", note: clipped > 0 ? "Clipping" : "None", sub: "at full-scale codes" },
    ];
  }
  render() {
    return (
      <ul className="stats">
        {this.tiles().map((t) => (
          <li key={t.label} className={`stat${t.tone ? ` stat--${t.tone}` : ""}`}>
            <span className="stat__label">{t.label}</span>
            <strong className="stat__value mono">{t.value}{t.unit && <small>{t.unit}</small>}</strong>
            {t.note && <span className="stat__note"><Icon name={t.tone === "ok" ? "check" : "alert"} />{t.note}</span>}
            {t.sub && <span className="stat__sub">{t.sub}</span>}
          </li>
        ))}
      </ul>
    );
  }
}

export class TonesList extends Component<{ tones: Tone[] }, { all: boolean }> {
  state = { all: false };
  render() {
    const { tones } = this.props, shown = this.state.all ? tones : tones.slice(0, 10);
    if (!tones.length) return <p className="muted">No stable tones found. The material is mostly noise or percussion.</p>;
    const top = tones[0].db;
    return (
      <>
        <ol className="tones">
          {shown.map((t) => (
            <li key={t.freq}>
              <span className="tones__note">{t.note}</span>
              <span className="tones__freq mono">{fmt.hz(t.freq)}</span>
              <span className="tones__cents mono">{t.cents >= 0 ? "+" : "−"}{Math.abs(t.cents).toFixed(0)}¢</span>
              <span className="tones__db mono">{fmt.db(t.db)} dB</span>
              <span className="tones__bar" aria-hidden="true"><span style={{ width: `${Math.max(4, 100 - (top - t.db) * 2)}%` }} /></span>
            </li>
          ))}
        </ol>
        {tones.length > 10 && <div className="btn-row"><Button variant="ghost" onClick={() => this.setState({ all: !this.state.all })}>{this.state.all ? "Show fewer" : `Show all ${tones.length}`}</Button></div>}
      </>
    );
  }
}

export class VerificationCard extends Component<{ v: Verification; sha: string; samples: number; exact: boolean }> {
  render() {
    const { v, sha, samples, exact } = this.props, pass = v.identical && v.hashMatch;
    return (
      <div className={`verify verify--${pass ? "ok" : "bad"}`} role="status">
        <div className="verify__head">
          <Icon name={pass ? "shield" : "alert"} className="icon icon--lg" />
          <div>
            <h3>{pass ? "Null test passed" : "Null test failed"}</h3>
            <p>{pass ? `0 of ${samples.toLocaleString("en-US")} samples differ. The payload decodes to the same audio, bit for bit.`
              : `${v.differingSamples} samples differ. Do not use this payload.`}</p>
          </div>
        </div>
        <dl className="verify__grid">
          <div><dt>Payload</dt><dd className="mono">{fmt.bytes(v.payloadBytes)}</dd></div>
          <div><dt>Of raw PCM</dt><dd className="mono">{(v.ratio * 100).toFixed(1)}%</dd></div>
          <div><dt>Decode check</dt><dd className="mono">{Math.round(v.roundTripMs)} ms</dd></div>
        </dl>
        <p className="verify__sha"><span>SHA-256 of canonical PCM</span><code className="mono">{sha}</code></p>
        <p className="verify__note">{exact ? "The source is integer PCM read straight from the file, so these are the original bits."
          : "The source was compressed or floating point. It is exact to the decoded 24-bit audio; no earlier bits exist to recover."}</p>
      </div>
    );
  }
}

interface ExportProps {
  exporting: ExportKind | null; payloadBytes: number; share: boolean; scriptName: string; payloadName: string; preview: string;
  onSave: (k: ExportKind, share: boolean) => void;
}

export class ExportPanel extends Component<ExportProps, { copied: boolean }> {
  state = { copied: false };
  private copy = async () => {
    const { scriptName, payloadName } = this.props;
    try { await navigator.clipboard.writeText(`python3 -m pip install numpy\npython3 ${scriptName} --payload ${payloadName}`); this.setState({ copied: true }); setTimeout(() => this.setState({ copied: false }), 2000); } catch { /* clipboard blocked */ }
  };

  private row(kind: ExportKind, title: string, desc: string, size: string, primary = false) {
    const { exporting, share, onSave } = this.props;
    return (
      <li className="dl" key={kind}>
        <div className="dl__text"><strong>{title}</strong><span>{desc}</span><span className="mono">{size}</span></div>
        <div className="dl__act">
          <Button variant={primary ? "primary" : "secondary"} icon="download" busy={exporting === kind} onClick={() => onSave(kind, false)} label={`Save ${title}`}>Save</Button>
          {share && <Button variant="ghost" icon="share" busy={exporting === kind} onClick={() => onSave(kind, true)} label={`Share ${title}`}>Share</Button>}
        </div>
      </li>
    );
  }

  render() {
    const { payloadBytes, scriptName, payloadName, preview } = this.props, big = payloadBytes > 24 * 1024 * 1024;
    return (
      <>
        <ul className="downloads">
          {this.row("bundle", "Bundle (.zip)", "Script, payload, report and README. Best for large tracks.", fmt.bytes(payloadBytes + 6000), big)}
          {this.row("script-embedded", "Single Python file", big ? "Payload embedded. Large: prefer the bundle." : "Payload embedded. Run it anywhere.", fmt.bytes(Math.ceil(payloadBytes * 1.34) + 6000), !big)}
          {this.row("payload", "Payload (.nrx)", "Lossless data only. Pair it with the script.", fmt.bytes(payloadBytes))}
          {this.row("report", "Analysis report (.json)", "Loudness, tones, tempo, key, spectrum.", "≈ 20 KB")}
        </ul>
        <h3 className="h-sm">Run it</h3>
        <pre className="code" tabIndex={0}><code>{`python3 -m pip install numpy\npython3 ${scriptName} --payload ${payloadName}`}</code></pre>
        <div className="btn-row"><Button variant="ghost" icon="copy" onClick={this.copy}>{this.state.copied ? "Copied" : "Copy commands"}</Button></div>
        <p className="muted">The script rebuilds the WAV with integer maths, hashes it, and exits with an error if a single bit differs.
          In your DAW, invert one file against the original and sum them: the result is silence.</p>
        <details className="peek"><summary>Preview the Python</summary><pre className="code code--small" tabIndex={0}><code>{preview}</code></pre></details>
      </>
    );
  }
}

interface LibProps {
  items: LibraryItem[]; note: string | null; savedId: string | null; canSave: boolean;
  onSave: () => void; onOpen: (id: string) => void; onDownload: (id: string) => void; onRemove: (id: string) => void;
}

export class LibraryPanel extends Component<LibProps> {
  render() {
    const { items, note, savedId, canSave, onSave, onOpen, onDownload, onRemove } = this.props;
    return (
      <>
        <div className="btn-row">
          <Button variant="secondary" icon="save" onClick={onSave} disabled={!canSave || !!savedId}>{savedId ? "Saved to library" : "Save current track"}</Button>
        </div>
        {note && <p className="file__note" role="alert">{note}</p>}
        {items.length === 0 ? <p className="muted">Nothing saved yet. Saved tracks stay on this device and open offline.</p> : (
          <ul className="lib">
            {items.map((it) => (
              <li key={it.id} className={it.id === savedId ? "is-current" : ""}>
                <div className="lib__text">
                  <strong className="mono">{it.name}</strong>
                  <span>{it.summary || "No summary"}</span>
                  <span className="mono">{fmt.bytes(it.size)} · {fmt.time(it.duration)} · {new Date(it.savedAt).toLocaleDateString()}</span>
                </div>
                <div className="lib__act">
                  <button className="icon-btn" type="button" onClick={() => onOpen(it.id)} aria-label={`Open ${it.name}`}><Icon name="play" /></button>
                  <button className="icon-btn" type="button" onClick={() => onDownload(it.id)} aria-label={`Save a copy of ${it.name}`}><Icon name="download" /></button>
                  <button className="icon-btn" type="button" onClick={() => onRemove(it.id)} aria-label={`Delete ${it.name}`}><Icon name="trash" /></button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </>
    );
  }
}
