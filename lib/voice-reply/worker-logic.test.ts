import {
  dropCancelled,
  joinAudio,
  modelProgress,
  sumProgress,
  type FileProgress,
} from "@/lib/voice-reply/worker-logic";

describe("sumProgress", () => {
  it("adds up bytes across files into one loaded/total", () => {
    const files: FileProgress = {};
    expect(sumProgress(files, "model.onnx", 10, 100)).toEqual({ loaded: 10, total: 100 });
    expect(sumProgress(files, "tokenizer.json", 5, 20)).toEqual({ loaded: 15, total: 120 });
  });

  it("replaces a file's earlier numbers rather than adding to them", () => {
    const files: FileProgress = {};
    sumProgress(files, "model.onnx", 10, 100);
    expect(sumProgress(files, "model.onnx", 60, 100)).toEqual({ loaded: 60, total: 100 });
  });

  it("treats missing numbers as zero", () => {
    const files: FileProgress = {};
    expect(sumProgress(files, "a", undefined, undefined)).toEqual({ loaded: 0, total: 0 });
  });

  it("never lets a file's numbers go down, even when a later event is missing them", () => {
    const files: FileProgress = {};
    sumProgress(files, "model.onnx", 60, 100);
    expect(sumProgress(files, "model.onnx", undefined, undefined)).toEqual({ loaded: 60, total: 100 });
    expect(sumProgress(files, "model.onnx", 20, 50)).toEqual({ loaded: 60, total: 100 });
  });

  it("clamps loaded to at most total", () => {
    const files: FileProgress = {};
    expect(sumProgress(files, "model.onnx", 150, 100)).toEqual({ loaded: 100, total: 100 });
  });
});

describe("dropCancelled", () => {
  const job = (id: number) => ({ id, text: `s${id}` });

  it("drops queued sentences with id <= upTo and keeps the rest in order", () => {
    expect(dropCancelled([job(1), job(2), job(3), job(4)], 2).map((j) => j.id)).toEqual([3, 4]);
  });

  it("keeps everything when upTo is below every id", () => {
    expect(dropCancelled([job(5), job(6)], 4)).toHaveLength(2);
  });

  it("empties the queue when upTo covers every id", () => {
    expect(dropCancelled([job(1), job(2)], 9)).toEqual([]);
  });

  it("does not change the queue it is given", () => {
    const queue = [job(1), job(2)];
    dropCancelled(queue, 1);
    expect(queue).toHaveLength(2);
  });
});

describe("modelProgress", () => {
  const event = (file: string, loaded: number, total: number) => ({ status: "progress", file, loaded, total });

  it("counts only the model file: the small files finishing first never report the download as done", () => {
    const files: FileProgress = {};
    // transformers fetches config.json and the tokenizer before the onnx, and they finish at once.
    expect(modelProgress(files, event("config.json", 2_000, 2_000))).toBeNull();
    expect(modelProgress(files, event("tokenizer.json", 3_000, 3_000))).toBeNull();
    expect(modelProgress(files, event("tokenizer_config.json", 1_000, 1_000))).toBeNull();
    // Then the 172 MB model, a little at a time.
    expect(modelProgress(files, event("onnx/model_fp16.onnx", 17_000_000, 172_000_000))).toEqual({
      loaded: 17_000_000,
      total: 172_000_000,
    });
    expect(modelProgress(files, event("onnx/model_fp16.onnx", 86_000_000, 172_000_000))).toEqual({
      loaded: 86_000_000,
      total: 172_000_000,
    });
  });

  it("ignores events that are not progress (initiate, download, done, ready)", () => {
    const files: FileProgress = {};
    expect(modelProgress(files, { status: "download", file: "onnx/model_fp16.onnx" })).toBeNull();
    expect(modelProgress(files, { status: "done", file: "onnx/model_fp16.onnx" })).toBeNull();
    expect(modelProgress(files, { status: "progress" })).toBeNull();
  });

  it("keeps the model file's numbers from going down", () => {
    const files: FileProgress = {};
    modelProgress(files, event("onnx/model_fp16.onnx", 60, 100));
    expect(modelProgress(files, event("onnx/model_fp16.onnx", 20, 100))).toEqual({ loaded: 60, total: 100 });
  });
});

describe("joinAudio", () => {
  it("puts every chunk end to end, in order", () => {
    const joined = joinAudio([new Float32Array([1, 2]), new Float32Array([3]), new Float32Array([4, 5, 6])]);
    expect(Array.from(joined)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("hands back a single chunk as it is", () => {
    const only = new Float32Array([1, 2, 3]);
    expect(joinAudio([only])).toBe(only);
  });

  it("is empty for no chunks", () => {
    expect(joinAudio([])).toHaveLength(0);
  });
});
