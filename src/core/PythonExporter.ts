import TEMPLATE from "../../python/null_render_decoder.py?raw";
import { AnalysisReport, reportForExport } from "./Analysis";
import { ZipWriter } from "./Zip";

export interface ExportContext {
  baseName: string;
  payload: Uint8Array;
  report: AnalysisReport;
  sourceName: string;
  exactness: string;
  sha256: string;
}

const slug = (s: string) => s.replace(/\.[^.]+$/, "").normalize("NFKD").replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "track";

/** Builds the deliverables: a standalone Python rebuild script (payload embedded or external), the payload, the report and a ZIP. */
export class PythonExporter {
  constructor(private readonly ctx: ExportContext) {}

  get slug(): string { return slug(this.ctx.baseName); }
  get payloadName(): string { return `${this.slug}.nrx`; }
  get scriptName(): string { return `rebuild_${this.slug}.py`; }

  private reportJson(): string {
    return JSON.stringify({ source: this.ctx.sourceName, exactness: this.ctx.exactness, canonicalSha256: this.ctx.sha256, ...reportForExport(this.ctx.report) });
  }

  private static b64Parts(data: Uint8Array): string[] {
    const out: string[] = [], step = 3 * 32768;
    for (let i = 0; i < data.length; i += step) {
      const slice = data.subarray(i, i + step);
      let s = "";
      for (let j = 0; j < slice.length; j += 8192) s += String.fromCharCode(...slice.subarray(j, j + 8192));
      out.push(btoa(s));
    }
    return out;
  }

  /** Python source as Blob parts, so a 30 MB payload never becomes one JS string. */
  private scriptParts(embed: boolean): BlobPart[] {
    const withMeta = TEMPLATE
      .replace("REPORT_JSON = None", `REPORT_JSON = ${JSON.stringify(this.reportJson())}`)
      .replace('DEFAULT_NAME = "rebuilt.wav"', `DEFAULT_NAME = ${JSON.stringify(`${this.slug}_rebuilt.wav`)}`);
    if (!embed) return [withMeta.replace("DEFAULT_PAYLOAD = None", `DEFAULT_PAYLOAD = ${JSON.stringify(this.payloadName)}`)];
    const [head, tail] = withMeta.split("EMBEDDED_B64 = None");
    return [head, 'EMBEDDED_B64 = "', ...PythonExporter.b64Parts(this.ctx.payload), '"', tail];
  }

  scriptBlob(embed: boolean): Blob { return new Blob(this.scriptParts(embed), { type: "text/x-python" }); }
  payloadBlob(): Blob { return new Blob([this.ctx.payload as unknown as BlobPart], { type: "application/octet-stream" }); }
  reportBlob(): Blob { return new Blob([JSON.stringify(JSON.parse(this.reportJson()), null, 2)], { type: "application/json" }); }

  /** Script that reads the .nrx beside it, payload, report and a short README. */
  async bundleBlob(): Promise<Blob> {
    const readme = [
      `Null Render bundle for ${this.ctx.sourceName}`,
      "",
      "1. Install NumPy once:   python3 -m pip install numpy",
      `2. Rebuild:             python3 ${this.scriptName} --payload ${this.payloadName}`,
      "3. The script prints both SHA-256 hashes and exits with code 2 if a single sample differs.",
      "",
      `Source audio SHA-256 (canonical PCM): ${this.ctx.sha256}`,
      `Exactness: ${this.ctx.exactness}`,
      "Null test in a DAW: import both files, invert one, sum. The result is digital silence.",
    ].join("\n");
    const zip = new ZipWriter();
    const script = new Uint8Array(await new Blob(this.scriptParts(false)).arrayBuffer());
    zip.add(this.scriptName, script).add(this.payloadName, this.ctx.payload).add(`${this.slug}.report.json`, JSON.stringify(JSON.parse(this.reportJson()), null, 2)).add("README.txt", readme);
    return zip.toBlob();
  }

  /** First lines of the generated script for on-screen preview. */
  preview(lines = 40): string { return TEMPLATE.split("\n").slice(0, lines).join("\n"); }
}
