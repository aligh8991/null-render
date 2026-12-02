import { AnalysisReport } from "./Analysis";
import { ExactCodec } from "./ExactCodec";
import { PcmData } from "./Pcm";
import { SignalAnalyzer } from "./SignalAnalyzer";
import { SourceInfo } from "./AudioDecoder";

export interface Verification {
  identical: boolean;
  differingSamples: number;
  hashMatch: boolean;
  payloadBytes: number;
  rawBytes: number;
  ratio: number;
  roundTripMs: number;
}
export interface PipelineResult { report: AnalysisReport; payload: Uint8Array; sha256: string; verification: Verification }
export type StageProgress = (fraction: number, message: string) => void;

/** Analyse, encode, then prove the payload decodes back to identical samples. Runs in a worker or inline. */
export class Pipeline {
  async run(pcm: PcmData, info: SourceInfo, progress: StageProgress = () => undefined): Promise<PipelineResult> {
    const report = new SignalAnalyzer().analyse(pcm, (f, m) => progress(f * 0.6, m));
    progress(0.62, "Hashing source samples");
    const sha256 = pcm.sha256();
    progress(0.7, "Encoding lossless payload");
    const codec = new ExactCodec();
    const payload = await codec.encode(pcm, { source: info.fileName, container: info.container, exactness: info.exactness, createdBy: "Null Render" });
    progress(0.86, "Null test: decoding and comparing every sample");
    const t0 = performance.now();
    const back = await codec.decode(payload);
    const cmp = pcm.equals(back.pcm);
    const hashMatch = back.pcm.sha256() === sha256;
    const rawBytes = pcm.frames * pcm.channelCount * (pcm.bits >> 3);
    progress(1, "Done");
    return {
      report, payload, sha256,
      verification: {
        identical: cmp.identical, differingSamples: cmp.differingSamples, hashMatch,
        payloadBytes: payload.length, rawBytes, ratio: payload.length / rawBytes, roundTripMs: performance.now() - t0,
      },
    };
  }
}
