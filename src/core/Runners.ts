import { SourceInfo } from "./AudioDecoder";
import { PcmData } from "./Pcm";
import { Pipeline, PipelineResult, StageProgress } from "./Pipeline";

export interface JobRunner { run(pcm: PcmData, info: SourceInfo, progress: StageProgress): Promise<PipelineResult> }

/** Same thread. Used where Workers are unavailable. */
export class InlineRunner implements JobRunner {
  run(pcm: PcmData, info: SourceInfo, progress: StageProgress) { return new Pipeline().run(pcm, info, progress); }
}

type WorkerMessage =
  | { type: "progress"; f: number; msg: string }
  | { type: "done"; result: PipelineResult }
  | { type: "error"; message: string };

/** Keeps the interface at 60 fps: all heavy work happens in a module worker; sample buffers are transferred, not copied. */
export class WorkerRunner implements JobRunner {
  run(pcm: PcmData, info: SourceInfo, progress: StageProgress): Promise<PipelineResult> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL("../worker/pipeline.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (e: MessageEvent<WorkerMessage>) => {
        const m = e.data;
        if (m.type === "progress") progress(m.f, m.msg);
        else if (m.type === "done") { worker.terminate(); resolve(m.result); }
        else { worker.terminate(); reject(new Error(m.message)); }
      };
      worker.onerror = (e) => { worker.terminate(); reject(new Error(e.message || "Worker failed")); };
      const channels = pcm.channels;
      worker.postMessage({ channels, sampleRate: pcm.sampleRate, bits: pcm.bits, info }, channels.map((c) => c.buffer));
    });
  }
}

export function createRunner(): JobRunner {
  const forced = typeof location !== "undefined" && new URLSearchParams(location.search).get("runner");
  return typeof Worker !== "undefined" && forced !== "inline" ? new WorkerRunner() : new InlineRunner();
}
