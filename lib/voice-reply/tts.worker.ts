// Runs Kokoro (kokoro-js) off the main thread, so the page never freezes while it speaks.
// Protocol: in  { type: "load" } | { type: "speak", id, text, max?, debug? } | { type: "cancel", upTo }
//           out { type: "progress", loaded, total } | { type: "ready" }
//               | { type: "audio", id, audio, sampleRate } | { type: "error", id?, message }
//               | { type: "debug", ev, d } (only for a speak with `debug`: TEMPORARY, see debug.ts)
// `cancel` drops the queued sentences with id <= upTo (the one being made finishes). The model, its dtype and the
// voice are fixed in config.ts.

// First, before kokoro-js: Safari needs it to unpack the phonemizer's dictionary (see the file).
import "./stream-polyfill";
import { AutoTokenizer, StyleTextToSpeech2Model, env } from "@huggingface/transformers";
import { KokoroTTS, TextSplitterStream } from "kokoro-js";
import { KOKORO_DTYPE, KOKORO_MODEL, KOKORO_VOICE, ORT_PATH } from "./config";
import { dropCancelled, joinAudio, modelProgress, splitForVoice, type FileProgress, type LoadEvent } from "./worker-logic";

type Voice = Parameters<KokoroTTS["generate"]>[1] extends infer O ? (O extends { voice?: infer V } ? V : never) : never;

type InMessage =
  | { type: "load" }
  | { type: "speak"; id: number; text: string; max?: number; debug?: boolean }
  | { type: "cancel"; upTo: number };

// The worker's own scope, typed by hand: the "webworker" lib would retype `self` and `addEventListener` across
// the whole project.
type WorkerScope = {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<InMessage>) => void) | null;
};
const ctx = self as unknown as WorkerScope;

let loading: Promise<KokoroTTS> | null = null;
// Sentences wait here and are made one at a time, in the order they arrived.
let queue: { id: number; text: string; max?: number; debug?: boolean }[] = [];
let draining = false;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

function load(): Promise<KokoroTTS> {
  if (!loading) {
    const files: FileProgress = {};
    // The model file only: the small files finish first and would read as 100% (see modelProgress).
    const progress_callback = (p: LoadEvent) => {
      const sum = modelProgress(files, p);
      if (sum) ctx.postMessage({ type: "progress", ...sum });
    };
    // Built by hand rather than KokoroTTS.from_pretrained, to pass session options: ONNX Runtime's "extended" graph
    // fusions merge the patched model's fp32 averages back into fp16 ones, which overflow into NaN on WebGPU.
    // "basic" keeps them apart (found in Chrome, 2026-11-28: patched model + basic = clean; + all = NaN).
    // The env settings sit inside the chain so a failure there is posted as an error, not thrown out of onmessage.
    loading = Promise.resolve()
      .then(() => {
        // The ONNX Runtime's wasm files come from this site (scripts/copy-ort.mjs), not from jsDelivr; models only
        // from Hugging Face.
        env.backends.onnx.wasm!.wasmPaths = ORT_PATH;
        env.allowLocalModels = false;
        return Promise.all([
          StyleTextToSpeech2Model.from_pretrained(KOKORO_MODEL, {
            dtype: KOKORO_DTYPE,
            device: "webgpu",
            progress_callback,
            session_options: {
              graphOptimizationLevel: "basic",
              // Every sentence is a different length, so its GPU buffers come in new sizes. By default the runtime
              // keeps freed buffers to reuse, rounded up to size buckets, for as long as the voice lives: sentence
              // after sentence the GPU memory only grows, and on an iPhone a long reply ran Safari out of memory (it
              // reloads the page). "lazyRelease" frees them at the end of each run instead.
              executionProviders: [{ name: "webgpu", storageBufferCacheMode: "lazyRelease" }],
            },
          }),
          AutoTokenizer.from_pretrained(KOKORO_MODEL, { progress_callback }),
        ]);
      })
      .then(([m, tokenizer]) => {
        const tts = new KokoroTTS(m as ConstructorParameters<typeof KokoroTTS>[0], tokenizer);
        ctx.postMessage({ type: "ready" });
        return tts;
      });
    loading.catch((error: unknown) => {
      loading = null;
      ctx.postMessage({ type: "error", message: messageOf(error) });
    });
  }
  return loading;
}

/** TEMPORARY diagnostics: how a piece of audio came out (its loudest sample, any NaN or Infinity in it). */
function audioStats(audio: Float32Array): { samples: number; peak: number; nonFinite: number } {
  let peak = 0;
  let nonFinite = 0;
  for (let i = 0; i < audio.length; i++) {
    const v = audio[i];
    if (!Number.isFinite(v)) nonFinite += 1;
    else if (Math.abs(v) > peak) peak = Math.abs(v);
  }
  return { samples: audio.length, peak: Math.round(peak * 1000) / 1000, nonFinite };
}

async function makeAudio(tts: KokoroTTS, job: { id: number; text: string; max?: number; debug?: boolean }) {
  const { text, debug } = job;
  // A long sentence is made in pieces, to keep the model's memory small (splitForVoice), and kokoro's own splitter
  // can cut a piece further (". " before a digit, "?" before lowercase): every chunk is kept and joined, or only the
  // last part would be spoken.
  const parts: Float32Array[] = [];
  let sampleRate = 0;
  for (const piece of splitForVoice(text, job.max)) {
    const began = debug ? performance.now() : 0;
    const before = parts.length;
    // Given a plain string, stream() never closes its splitter and waits forever after the last sentence: hand it
    // a closed one.
    const splitter = new TextSplitterStream();
    splitter.push(piece);
    splitter.close();
    for await (const chunk of tts.stream(splitter, { voice: KOKORO_VOICE as Voice })) {
      parts.push(chunk.audio.audio as Float32Array);
      sampleRate = chunk.audio.sampling_rate;
    }
    if (debug) {
      const made = parts.slice(before);
      const stats = audioStats(joinAudio(made.length ? made : [new Float32Array(0)]));
      ctx.postMessage({
        type: "debug",
        ev: "w-piece",
        d: { id: job.id, chars: piece.length, chunks: made.length, ms: Math.round(performance.now() - began), ...stats },
      });
    }
  }
  if (parts.length === 0) throw new Error("Nothing to say.");
  return { audio: joinAudio(parts), sampleRate };
}

async function drain() {
  if (draining) return;
  draining = true;
  try {
    for (let job = queue.shift(); job; job = queue.shift()) {
      try {
        if (!loading) throw new Error("Load the model first.");
        const { audio, sampleRate } = await makeAudio(await loading, job);
        ctx.postMessage({ type: "audio", id: job.id, audio, sampleRate }, [audio.buffer]);
      } catch (error) {
        ctx.postMessage({ type: "error", id: job.id, message: messageOf(error) });
      }
    }
  } finally {
    draining = false;
  }
}

ctx.onmessage = (event: MessageEvent<InMessage>) => {
  const msg = event.data;
  if (msg.type === "load") {
    void load().catch(() => {});
  } else if (msg.type === "speak") {
    queue.push({ id: msg.id, text: msg.text, max: msg.max, debug: msg.debug });
    void drain();
  } else if (msg.type === "cancel") {
    queue = dropCancelled(queue, msg.upTo);
  }
};
