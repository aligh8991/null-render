import { Pipeline } from "../core/Pipeline";
import { PcmData, BitDepth } from "../core/Pcm";
import { SourceInfo } from "../core/AudioDecoder";

interface WorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent) => void) | null;
}
const scope = self as unknown as WorkerScope;

scope.onmessage = async (e: MessageEvent<{ channels: Int32Array[]; sampleRate: number; bits: BitDepth; info: SourceInfo }>) => {
  try {
    const { channels, sampleRate, bits, info } = e.data;
    const result = await new Pipeline().run(new PcmData(channels, sampleRate, bits), info, (f, msg) => scope.postMessage({ type: "progress", f, msg }));
    scope.postMessage({ type: "done", result }, [result.payload.buffer]);
  } catch (err) {
    scope.postMessage({ type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};
