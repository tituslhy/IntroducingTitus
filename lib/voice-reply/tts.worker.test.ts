/**
 * @jest-environment node
 */
// The worker run for real, with the model and kokoro-js faked: what reaches the page as progress and audio.

import { MAX_PIECE_CHARS, splitForVoice, type LoadEvent } from "./worker-logic";

type Chunk = { audio: { audio: Float32Array; sampling_rate: number } };

const posted: Array<Record<string, unknown>> = [];
const scope: { postMessage(m: unknown): void; onmessage: ((e: { data: unknown }) => void) | null } = {
  postMessage: (m) => void posted.push(m as Record<string, unknown>),
  onmessage: null,
};

let modelCallback: ((p: LoadEvent) => void) | null = null;
let tokenizerCallback: ((p: LoadEvent) => void) | null = null;
let finishModel: (() => void) | null = null;
let chunks: Chunk[] = [];
/** The options the model was loaded with (captured when the worker loads it). */
let modelOptions: { session_options?: Record<string, unknown> } | null = null;
/** The text each splitter was given, in the order kokoro streamed them. */
let streamed: string[] = [];
/** When set, makes each streamed piece's audio from its own text, instead of the shared `chunks`. */
let audioFor: ((text: string) => Chunk[]) | null = null;

jest.mock("./stream-polyfill", () => ({}));
jest.mock("@huggingface/transformers", () => ({
  env: { backends: { onnx: { wasm: {} } }, allowLocalModels: true },
  StyleTextToSpeech2Model: {
    from_pretrained: (_id: string, opts: { progress_callback: (p: LoadEvent) => void; session_options?: Record<string, unknown> }) => {
      modelCallback = opts.progress_callback;
      modelOptions = opts;
      return new Promise((resolve) => (finishModel = () => resolve({})));
    },
  },
  AutoTokenizer: {
    from_pretrained: async (_id: string, opts: { progress_callback: (p: LoadEvent) => void }) => {
      tokenizerCallback = opts.progress_callback;
      return {};
    },
  },
}));
jest.mock("kokoro-js", () => ({
  TextSplitterStream: class {
    text = "";
    push(text: string) {
      this.text += text;
    }
    close() {}
  },
  KokoroTTS: class {
    async *stream(splitter: { text: string }) {
      streamed.push(splitter.text);
      for (const chunk of audioFor ? audioFor(splitter.text) : chunks) yield chunk;
    }
  },
}));

const send = (data: unknown) => scope.onmessage!({ data });
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
/** Waits until `done` holds (or gives up): a long sentence takes many more turns than a short one. */
const settleUntil = async (done: () => boolean) => {
  for (let i = 0; i < 2000 && !done(); i++) await Promise.resolve();
};

beforeAll(async () => {
  (globalThis as unknown as { self: unknown }).self = scope;
  await import("./tts.worker");
});

it("reports the model file's progress, not the small files that finish first", async () => {
  send({ type: "load" });
  await settle();
  // config.json and the tokenizer arrive whole before the onnx has started.
  modelCallback!({ status: "progress", file: "config.json", loaded: 2_000, total: 2_000 });
  tokenizerCallback!({ status: "progress", file: "tokenizer.json", loaded: 3_000, total: 3_000 });
  modelCallback!({ status: "progress", file: "onnx/model_fp16.onnx", loaded: 17_200_000, total: 172_000_000 });
  modelCallback!({ status: "progress", file: "onnx/model_fp16.onnx", loaded: 86_000_000, total: 172_000_000 });

  const fractions = posted
    .filter((m) => m.type === "progress")
    .map((m) => (m.loaded as number) / (m.total as number));
  expect(fractions).toEqual([0.1, 0.5]);
});

it("is ready once the model and tokenizer are in", async () => {
  finishModel!();
  await settle();
  expect(posted.some((m) => m.type === "ready")).toBe(true);
});

it("loads the model with basic graph optimisations and the runtime's default WebGPU settings (lazyRelease crashed iPhone Safari)", () => {
  expect(modelOptions).not.toBeNull();
  expect(modelOptions!.session_options).toEqual({ graphOptimizationLevel: "basic" });
  expect(modelOptions!.session_options).not.toHaveProperty("executionProviders");
});

it("speaks every chunk kokoro splits a sentence into, as one clip", async () => {
  // kokoro's own splitter breaks "…in 2023. 2 years later…" in two, where ours keeps it whole.
  chunks = [
    { audio: { audio: new Float32Array([1, 2, 3]), sampling_rate: 24000 } },
    { audio: { audio: new Float32Array([4, 5]), sampling_rate: 24000 } },
  ];
  finishModel!();
  posted.length = 0;
  send({ type: "speak", id: 7, text: "I joined UOB in 2023. 2 years later I led the team." });
  await settle();

  const audio = posted.find((m) => m.type === "audio")!;
  expect(audio.id).toBe(7);
  expect(audio.sampleRate).toBe(24000);
  expect(Array.from(audio.audio as Float32Array)).toEqual([1, 2, 3, 4, 5]);
});

it("a sentence kokoro makes nothing of is an error for that sentence", async () => {
  chunks = [];
  posted.length = 0;
  send({ type: "speak", id: 8, text: "…" });
  await settle();

  expect(posted).toEqual([expect.objectContaining({ type: "error", id: 8 })]);
});

it("makes a long sentence in several pieces, and sends their audio as one clip", async () => {
  const sentence =
    "I led the team at Illumina, where we shipped the retrieval service, then moved on to build the evaluation harness " +
    "that the whole company now uses every day, which took most of a year and three rewrites to get right.";
  const expected = splitForVoice(sentence);
  expect(expected.length).toBeGreaterThan(1);
  // Each piece's audio is one sample per character of that piece, so the clip shows where each piece went.
  audioFor = (text) => [{ audio: { audio: new Float32Array([text.length]), sampling_rate: 24000 } }];
  streamed = [];
  posted.length = 0;
  try {
    send({ type: "speak", id: 9, text: sentence });
    await settleUntil(() => posted.some((m) => m.type === "audio" || m.type === "error"));

    expect(streamed).toEqual(expected);
    for (const piece of streamed) expect(piece.length).toBeLessThanOrEqual(MAX_PIECE_CHARS);
    const clips = posted.filter((m) => m.type === "audio");
    expect(clips).toHaveLength(1);
    expect(clips[0].id).toBe(9);
    expect(Array.from(clips[0].audio as Float32Array)).toEqual(expected.map((piece) => piece.length));
  } finally {
    audioFor = null;
  }
});

it("a piece that fails fails the whole sentence: no partial clip is sent", async () => {
  const sentence = "x".repeat(100) + ", " + "y ".repeat(60).trim();
  expect(splitForVoice(sentence).length).toBeGreaterThan(1);
  let calls = 0;
  audioFor = () => {
    calls += 1;
    if (calls === 2) throw new Error("out of memory");
    return [{ audio: { audio: new Float32Array([1]), sampling_rate: 24000 } }];
  };
  streamed = [];
  posted.length = 0;
  try {
    send({ type: "speak", id: 10, text: sentence });
    await settleUntil(() => posted.some((m) => m.type === "audio" || m.type === "error"));

    expect(posted.filter((m) => m.type === "audio")).toEqual([]);
    expect(posted).toEqual([expect.objectContaining({ type: "error", id: 10, message: "out of memory" })]);
  } finally {
    audioFor = null;
  }
});

it("a short sentence is streamed as one piece, as before", async () => {
  chunks = [{ audio: { audio: new Float32Array([7]), sampling_rate: 24000 } }];
  streamed = [];
  posted.length = 0;
  send({ type: "speak", id: 11, text: "A short line." });
  await settleUntil(() => posted.some((m) => m.type === "audio" || m.type === "error"));

  expect(streamed).toEqual(["A short line."]);
  expect(posted).toEqual([expect.objectContaining({ type: "audio", id: 11 })]);
});

describe("speak with max and debug", () => {
  const sentence =
    "I led the team at Illumina, where we shipped the retrieval service, then moved on to build the evaluation harness " +
    "that the whole company now uses every day, which took most of a year and three rewrites to get right.";

  it("cuts the sentence at the max it is sent with, when one is sent", async () => {
    const expected = splitForVoice(sentence, 60);
    expect(expected.length).toBeGreaterThan(splitForVoice(sentence).length);
    audioFor = (text) => [{ audio: { audio: new Float32Array([text.length]), sampling_rate: 24000 } }];
    streamed = [];
    posted.length = 0;
    try {
      send({ type: "speak", id: 20, text: sentence, max: 60 });
      await settleUntil(() => posted.some((m) => m.type === "audio" || m.type === "error"));

      expect(streamed).toEqual(expected);
      for (const piece of streamed) expect(piece.length).toBeLessThanOrEqual(60);
    } finally {
      audioFor = null;
    }
  });

  it("with debug, posts one w-piece message per piece, with its size, time, sample count and loudness", async () => {
    audioFor = () => [{ audio: { audio: new Float32Array([0.5, -0.7126, NaN, Infinity, -Infinity]), sampling_rate: 24000 } }];
    streamed = [];
    posted.length = 0;
    try {
      send({ type: "speak", id: 21, text: sentence, max: 60, debug: true });
      await settleUntil(() => posted.some((m) => m.type === "audio" || m.type === "error"));

      const pieces = splitForVoice(sentence, 60);
      const debugs = posted.filter((m) => m.type === "debug");
      expect(debugs).toHaveLength(pieces.length);
      debugs.forEach((m, i) => {
        expect(m).toEqual({
          type: "debug",
          ev: "w-piece",
          d: {
            id: 21,
            chars: pieces[i].length,
            chunks: 1,
            ms: expect.any(Number),
            samples: 5,
            peak: 0.713,
            nonFinite: 3,
          },
        });
        expect((m.d as { ms: number }).ms).toBeGreaterThanOrEqual(0);
      });
    } finally {
      audioFor = null;
    }
  });

  it("with debug, posts each w-piece before the sentence's audio", async () => {
    audioFor = () => [{ audio: { audio: new Float32Array([0.2]), sampling_rate: 24000 } }];
    streamed = [];
    posted.length = 0;
    try {
      send({ type: "speak", id: 22, text: sentence, max: 60, debug: true });
      await settleUntil(() => posted.some((m) => m.type === "audio" || m.type === "error"));

      const kinds = posted.map((m) => m.type);
      expect(kinds.at(-1)).toBe("audio");
      expect(kinds.slice(0, -1).every((k) => k === "debug")).toBe(true);
    } finally {
      audioFor = null;
    }
  });

  it("with debug, counts every chunk kokoro made for a piece", async () => {
    chunks = [
      { audio: { audio: new Float32Array([0.1]), sampling_rate: 24000 } },
      { audio: { audio: new Float32Array([0.2, -0.3]), sampling_rate: 24000 } },
    ];
    posted.length = 0;
    send({ type: "speak", id: 23, text: "Two chunks here.", debug: true });
    await settleUntil(() => posted.some((m) => m.type === "audio" || m.type === "error"));

    const [piece] = posted.filter((m) => m.type === "debug");
    expect(piece.d).toMatchObject({ id: 23, chunks: 2, samples: 3, peak: 0.3, nonFinite: 0 });
  });

  it("with debug, reports a piece kokoro makes nothing of as zero samples, and the sentence still plays from its other pieces", async () => {
    let calls = 0;
    audioFor = () => {
      calls += 1;
      return calls === 1 ? [] : [{ audio: { audio: new Float32Array([0.4]), sampling_rate: 24000 } }];
    };
    streamed = [];
    posted.length = 0;
    try {
      send({ type: "speak", id: 24, text: sentence, max: 60, debug: true });
      await settleUntil(() => posted.some((m) => m.type === "audio" || m.type === "error"));

      const [first] = posted.filter((m) => m.type === "debug");
      expect(first.d).toMatchObject({ id: 24, chunks: 0, samples: 0, peak: 0, nonFinite: 0 });
      expect(posted.filter((m) => m.type === "audio")).toHaveLength(1);
    } finally {
      audioFor = null;
    }
  });

  it("without debug, posts no debug messages at all", async () => {
    chunks = [{ audio: { audio: new Float32Array([0.6]), sampling_rate: 24000 } }];
    posted.length = 0;
    send({ type: "speak", id: 25, text: sentence, max: 60 });
    await settleUntil(() => posted.some((m) => m.type === "audio" || m.type === "error"));

    expect(posted.filter((m) => m.type === "debug")).toEqual([]);
    expect(posted.filter((m) => m.type === "audio")).toHaveLength(1);
  });
});
