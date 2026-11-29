import {
  MAX_PIECE_CHARS,
  dropCancelled,
  joinAudio,
  modelProgress,
  splitForVoice,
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

describe("splitForVoice", () => {
  it("keeps the piece length at 160 characters", () => {
    expect(MAX_PIECE_CHARS).toBe(160);
  });

  it("returns a sentence that fits as one piece, trimmed", () => {
    expect(splitForVoice("  I built the pipeline at Illumina.  ")).toEqual(["I built the pipeline at Illumina."]);
  });

  it("returns no pieces for an empty or blank sentence", () => {
    expect(splitForVoice("")).toEqual([]);
    expect(splitForVoice("   \n\t ")).toEqual([]);
  });

  it("keeps a sentence of exactly the longest piece whole, and splits one character longer", () => {
    expect(splitForVoice("a".repeat(MAX_PIECE_CHARS))).toEqual(["a".repeat(MAX_PIECE_CHARS)]);
    expect(splitForVoice("a".repeat(MAX_PIECE_CHARS + 1))).toEqual(["a".repeat(MAX_PIECE_CHARS), "a"]);
  });

  it("cuts a long sentence after a comma that fits, rather than at a later space", () => {
    const first = "A".repeat(100) + ",";
    const second = "b ".repeat(50).trim();
    expect(splitForVoice(`${"A".repeat(100)}, ${"b ".repeat(50)}`)).toEqual([first, second]);
  });

  it("cuts after a semicolon, colon or closing bracket that is followed by a space", () => {
    for (const mark of [";", ":", ")"]) {
      const pieces = splitForVoice(`${"A".repeat(100)}${mark} ${"b ".repeat(50)}`);
      expect(pieces[0]).toBe(`${"A".repeat(100)}${mark}`);
    }
  });

  it("does not cut at a comma with no space after it (a number such as 1,000 stays whole)", () => {
    const text = "word,".repeat(40).trim();
    expect(splitForVoice(text)).toEqual([text.slice(0, MAX_PIECE_CHARS), text.slice(MAX_PIECE_CHARS)]);
  });

  it("ignores a comma in the first third of a piece, and cuts at a later space instead", () => {
    const pieces = splitForVoice(`A, ${"bb ".repeat(70).trim()}`);
    expect(pieces[0]).not.toBe("A,");
    expect(pieces[0].length).toBeGreaterThan(Math.floor(MAX_PIECE_CHARS / 3));
    expect(pieces[0].length).toBeLessThanOrEqual(MAX_PIECE_CHARS);
    expect(pieces.length).toBeGreaterThan(1);
  });

  it.each(["—", "–", "-"])("cuts before a %s dash when no clause break fits", (dash) => {
    const pieces = splitForVoice(`${"a".repeat(100)} ${dash} ${"b ".repeat(40).trim()}`);
    expect(pieces[0]).toBe("a".repeat(100));
    expect(pieces[1].startsWith(`${dash} `)).toBe(true);
  });

  it("prefers a clause break over a dash that also fits", () => {
    const pieces = splitForVoice(`${"a".repeat(60)}, ${"b".repeat(40)} — ${"c ".repeat(30).trim()}`);
    expect(pieces[0]).toBe(`${"a".repeat(60)},`);
  });

  it("falls back to the last space that fits when there is no clause break or dash", () => {
    const text = "word ".repeat(40).trim();
    const pieces = splitForVoice(text);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) {
      expect(piece.length).toBeLessThanOrEqual(MAX_PIECE_CHARS);
      expect(piece.split(" ").every((w) => w === "word")).toBe(true);
    }
    expect(pieces[0].length).toBeGreaterThan(Math.floor(MAX_PIECE_CHARS / 3));
  });

  it("cuts one unbroken word at the longest piece length, leaving no word out", () => {
    const word = "x".repeat(400);
    const pieces = splitForVoice(word);
    expect(pieces.map((p) => p.length)).toEqual([160, 160, 80]);
    expect(pieces.join("")).toBe(word);
  });

  it("respects a shorter maximum when one is given", () => {
    expect(splitForVoice("one two three four five six", 10)).toEqual(["one two", "three four", "five six"]);
  });

  it("returns a sentence within a shorter maximum whole", () => {
    expect(splitForVoice("one two", 10)).toEqual(["one two"]);
  });

  it("gives pieces that are never empty and never longer than the maximum, for a long mixed sentence", () => {
    const parts = ["alpha", "beta,", "gamma;", "delta", "—", "epsilon:", "zeta)", "eta", "theta.", "iota", "kappa", "-"];
    const words = Array.from({ length: 300 }, (_, i) => parts[(i * 7) % parts.length]);
    const text = words.join(" ");
    const pieces = splitForVoice(text);
    expect(pieces.length).toBeGreaterThan(5);
    for (const piece of pieces) {
      expect(piece.length).toBeGreaterThan(0);
      expect(piece.length).toBeLessThanOrEqual(MAX_PIECE_CHARS);
      expect(piece).toBe(piece.trim());
    }
  });

  it("says every word, in order, when joined with single spaces", () => {
    const parts = ["alpha", "beta,", "gamma;", "delta", "—", "epsilon:", "zeta)", "eta", "theta.", "iota", "kappa", "-"];
    const words = Array.from({ length: 300 }, (_, i) => parts[(i * 5) % parts.length]);
    const text = words.join("  ");
    expect(splitForVoice(text).join(" ").split(/\s+/)).toEqual(text.split(/\s+/));
  });

  it("keeps the words in order for a sentence with newlines and runs of spaces", () => {
    const text = `${"first  part,\n".repeat(20)}${"second   half ".repeat(20)}`;
    const pieces = splitForVoice(text);
    expect(pieces.join(" ").split(/\s+/)).toEqual(text.trim().split(/\s+/));
  });
});
