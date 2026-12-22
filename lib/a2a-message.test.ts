/** @jest-environment node */

import { Message } from "@a2a-js/sdk";
import { createTextBatcher, peekSkill, routeMessage, sourcesBlock } from "./a2a-message";

// Build an SDK Message through its codec, the same way the A2A layer receives one.
function msg(parts: unknown[]): Message {
  return Message.fromJSON({ messageId: "m1", role: "ROLE_USER", parts });
}

function errorOf(result: unknown): string {
  if (typeof result !== "object" || result === null || !("error" in result)) {
    throw new Error(`expected an error result, got ${JSON.stringify(result)}`);
  }
  return (result as { error: string }).error;
}

const jd = (n: number): string => "a".repeat(n);

describe("routeMessage: job descriptions (fit_brief)", () => {
  it("routes a jobDescription data part to fit_brief", () => {
    const text = jd(120);
    expect(routeMessage(msg([{ data: { jobDescription: text } }]))).toEqual({
      skill: "fit_brief",
      jd: text,
    });
  });

  it("rejects a 50-char job description with an error naming both bounds", () => {
    const error = errorOf(routeMessage(msg([{ data: { jobDescription: jd(50) } }])));
    expect(error).toMatch(/80/);
    expect(error).toMatch(/8,?000/);
  });

  it("accepts a job description of exactly 80 characters", () => {
    const text = jd(80);
    expect(routeMessage(msg([{ data: { jobDescription: text } }]))).toEqual({
      skill: "fit_brief",
      jd: text,
    });
  });

  it("accepts a job description of exactly 8,000 characters", () => {
    const text = jd(8000);
    expect(routeMessage(msg([{ data: { jobDescription: text } }]))).toEqual({
      skill: "fit_brief",
      jd: text,
    });
  });

  it("rejects a job description of 8,001 characters", () => {
    const error = errorOf(routeMessage(msg([{ data: { jobDescription: jd(8001) } }])));
    expect(error).toMatch(/80/);
    expect(error).toMatch(/8,?000/);
  });

  it("trims surrounding whitespace before checking length and returning jd", () => {
    const text = jd(80);
    expect(routeMessage(msg([{ data: { jobDescription: `   ${text}\n\n  ` } }]))).toEqual({
      skill: "fit_brief",
      jd: text,
    });
  });

  it("counts length after trimming, so padding does not push a short JD over the minimum", () => {
    const error = errorOf(routeMessage(msg([{ data: { jobDescription: `${" ".repeat(40)}${jd(50)}${" ".repeat(40)}` } }])));
    expect(error).toMatch(/80/);
  });

  it("lets the data part win when a message has both a jobDescription and text", () => {
    const text = jd(120);
    expect(
      routeMessage(msg([{ text: "what do you think of this role?" }, { data: { jobDescription: text } }])),
    ).toEqual({ skill: "fit_brief", jd: text });
  });
});

describe("routeMessage: questions (ask)", () => {
  it("routes plain text to ask", () => {
    expect(routeMessage(msg([{ text: "What did you build at UOB?" }]))).toEqual({
      skill: "ask",
      question: "What did you build at UOB?",
    });
  });

  it("trims a single text part", () => {
    expect(routeMessage(msg([{ text: "  hello there  " }]))).toEqual({ skill: "ask", question: "hello there" });
  });

  it("joins two text parts with a newline, trimming each", () => {
    expect(routeMessage(msg([{ text: "  first question  " }, { text: "second" }]))).toEqual({
      skill: "ask",
      question: "first question\nsecond",
    });
  });

  it("skips text parts that are empty after trimming", () => {
    expect(routeMessage(msg([{ text: "   " }, { text: "real" }, { text: "" }]))).toEqual({
      skill: "ask",
      question: "real",
    });
  });

  it("rejects a 4,001-character question", () => {
    expect(errorOf(routeMessage(msg([{ text: jd(4001) }])))).toMatch(/4,?000/);
  });

  it("accepts a 4,000-character question", () => {
    const text = jd(4000);
    expect(routeMessage(msg([{ text }]))).toEqual({ skill: "ask", question: text });
  });

  it("routes text alongside a data part without a string jobDescription to ask", () => {
    expect(routeMessage(msg([{ data: { foo: 1 } }, { text: "hello" }]))).toEqual({
      skill: "ask",
      question: "hello",
    });
  });

  it("routes text alongside a data part whose jobDescription is not a string to ask", () => {
    expect(routeMessage(msg([{ data: { jobDescription: 42 } }, { text: "hello" }]))).toEqual({
      skill: "ask",
      question: "hello",
    });
  });
});

describe("routeMessage: unusable messages", () => {
  const USABLE_ERROR = "Send a question as text, or a job description as { jobDescription } data.";

  it("returns the exact usable-input error for a message with no parts", () => {
    expect(routeMessage(msg([]))).toEqual({ error: USABLE_ERROR });
  });

  it("returns the exact usable-input error when every text part is empty", () => {
    expect(routeMessage(msg([{ text: "" }, { text: "   " }]))).toEqual({ error: USABLE_ERROR });
  });

  it("returns the exact usable-input error for a url file part only", () => {
    expect(
      routeMessage(msg([{ url: "https://example.com/cv.pdf", mediaType: "application/pdf", filename: "cv.pdf" }])),
    ).toEqual({ error: USABLE_ERROR });
  });

  it("returns the exact usable-input error for a raw file part only", () => {
    expect(routeMessage(msg([{ raw: "aGVsbG8=", mediaType: "text/plain", filename: "a.txt" }]))).toEqual({
      error: USABLE_ERROR,
    });
  });

  it("returns the exact usable-input error for a data part without jobDescription and no text", () => {
    expect(routeMessage(msg([{ data: { foo: 1 } }]))).toEqual({ error: USABLE_ERROR });
  });

  it("returns the exact usable-input error for a data part whose jobDescription is not a string", () => {
    expect(routeMessage(msg([{ data: { jobDescription: 42 } }]))).toEqual({ error: USABLE_ERROR });
  });
});

describe("peekSkill", () => {
  const sendText = (method: string) => ({
    jsonrpc: "2.0",
    id: 1,
    method,
    params: {
      message: { messageId: "m1", role: "ROLE_USER", parts: [{ text: "hi" }] },
    },
  });

  const sendJd = (method: string) => ({
    jsonrpc: "2.0",
    id: 2,
    method,
    params: {
      message: {
        messageId: "m2",
        role: "ROLE_USER",
        parts: [{ text: "see attached" }, { data: { jobDescription: jd(120) } }],
      },
    },
  });

  it("returns ask for SendMessage with text", () => {
    expect(peekSkill(sendText("SendMessage"))).toBe("ask");
  });

  it("returns ask for SendStreamingMessage with text", () => {
    expect(peekSkill(sendText("SendStreamingMessage"))).toBe("ask");
  });

  it("returns fit_brief for SendMessage with a jobDescription data part", () => {
    expect(peekSkill(sendJd("SendMessage"))).toBe("fit_brief");
  });

  it("returns fit_brief for SendStreamingMessage with a jobDescription data part", () => {
    expect(peekSkill(sendJd("SendStreamingMessage"))).toBe("fit_brief");
  });

  it("returns ask when a data part has no string jobDescription", () => {
    const body = {
      jsonrpc: "2.0",
      id: 3,
      method: "SendMessage",
      params: { message: { messageId: "m3", role: "ROLE_USER", parts: [{ data: { jobDescription: 7 } }, { text: "hi" }] } },
    };
    expect(peekSkill(body)).toBe("ask");
  });

  it("returns null for GetTask", () => {
    expect(peekSkill({ jsonrpc: "2.0", id: 4, method: "GetTask", params: { id: "t1" } })).toBeNull();
  });

  it("returns null for CancelTask", () => {
    expect(peekSkill({ jsonrpc: "2.0", id: 5, method: "CancelTask", params: { id: "t1" } })).toBeNull();
  });

  it("returns null when SendMessage has no params.message", () => {
    expect(peekSkill({ jsonrpc: "2.0", id: 6, method: "SendMessage", params: {} })).toBeNull();
  });

  it("returns null when params.message is not an object", () => {
    expect(peekSkill({ jsonrpc: "2.0", id: 7, method: "SendMessage", params: { message: "hi" } })).toBeNull();
  });

  it("returns null for an empty object body", () => {
    expect(peekSkill({})).toBeNull();
  });

  it("returns null for an array body", () => {
    expect(peekSkill([])).toBeNull();
  });

  it("returns null for a string body", () => {
    expect(peekSkill("SendMessage")).toBeNull();
  });

  it("returns null for null and undefined without throwing", () => {
    expect(() => peekSkill(null)).not.toThrow();
    expect(peekSkill(null)).toBeNull();
    expect(() => peekSkill(undefined)).not.toThrow();
    expect(peekSkill(undefined)).toBeNull();
  });

  describe("codec-consistent edge cases", () => {
    const sendParts = (parts: unknown) => ({
      jsonrpc: "2.0",
      id: 20,
      method: "SendMessage",
      params: { message: { messageId: "m20", role: "ROLE_USER", parts } },
    });

    it("returns ask for a part with both text and a 300-char jobDescription (the SDK treats it as text)", () => {
      expect(peekSkill(sendParts([{ text: "hi", data: { jobDescription: jd(300) } }]))).toBe("ask");
    });

    it("returns null without throwing when a part is null (the codec throws)", () => {
      expect(() => peekSkill(sendParts([null]))).not.toThrow();
      expect(peekSkill(sendParts([null]))).toBeNull();
    });

    it("returns ask when parts is a string", () => {
      expect(peekSkill(sendParts("nope"))).toBe("ask");
    });

    it("returns ask when parts is missing", () => {
      expect(
        peekSkill({
          jsonrpc: "2.0",
          id: 21,
          method: "SendMessage",
          params: { message: { messageId: "m21", role: "ROLE_USER" } },
        }),
      ).toBe("ask");
    });

    it("returns fit_brief when the first data part has no jobDescription and the second does", () => {
      expect(peekSkill(sendParts([{ data: { foo: 1 } }, { data: { jobDescription: jd(120) } }]))).toBe("fit_brief");
    });

    it("returns fit_brief for a 10-char jobDescription (routeMessage picks the skill; the length error comes later)", () => {
      expect(peekSkill(sendParts([{ data: { jobDescription: jd(10) } }]))).toBe("fit_brief");
    });
  });

  describe("agreement with routeMessage", () => {
    const wireMessages: { label: string; parts: unknown[] }[] = [
      { label: "plain text", parts: [{ text: "What did you build at UOB?" }] },
      { label: "job description data", parts: [{ data: { jobDescription: jd(120) } }] },
      { label: "text plus job description data", parts: [{ text: "see attached" }, { data: { jobDescription: jd(120) } }] },
      { label: "two text parts", parts: [{ text: "first" }, { text: "second" }] },
      { label: "empty text only", parts: [{ text: "" }, { text: "   " }] },
      { label: "no parts", parts: [] },
      { label: "url file part only", parts: [{ url: "https://example.com/cv.pdf", mediaType: "application/pdf", filename: "cv.pdf" }] },
      { label: "data without jobDescription", parts: [{ data: { foo: 1 } }] },
      { label: "data without jobDescription plus text", parts: [{ data: { foo: 1 } }, { text: "hello" }] },
      { label: "two data parts, second has jobDescription", parts: [{ data: { foo: 1 } }, { data: { jobDescription: jd(120) } }] },
    ];

    it.each(wireMessages)("agrees with routeMessage for $label", ({ parts }) => {
      const wire = { messageId: "agree", role: "ROLE_USER", parts };
      const routed = routeMessage(Message.fromJSON(wire));
      const expected = "skill" in routed ? routed.skill : "ask";
      expect(peekSkill({ jsonrpc: "2.0", id: 30, method: "SendMessage", params: { message: wire } })).toBe(expected);
    });
  });
});

describe("createTextBatcher", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("flushes immediately once a single push reaches 200 characters", () => {
    const flush = jest.fn();
    const batcher = createTextBatcher(flush);
    batcher.push("a".repeat(200));
    expect(flush).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenCalledWith("a".repeat(200));
    jest.advanceTimersByTime(1000);
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("does not flush a short push before 250 ms", () => {
    const flush = jest.fn();
    const batcher = createTextBatcher(flush);
    batcher.push("hi");
    jest.advanceTimersByTime(249);
    expect(flush).not.toHaveBeenCalled();
  });

  it("flushes a short push after 250 ms", () => {
    const flush = jest.fn();
    const batcher = createTextBatcher(flush);
    batcher.push("hi");
    jest.advanceTimersByTime(250);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenCalledWith("hi");
  });

  it("flushes two pushes inside the window once, joined", () => {
    const flush = jest.fn();
    const batcher = createTextBatcher(flush);
    batcher.push("ab");
    jest.advanceTimersByTime(100);
    batcher.push("cd");
    jest.advanceTimersByTime(149);
    expect(flush).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenCalledWith("abcd");
  });

  it("cancels the pending timer when the size threshold flushes early", () => {
    const flush = jest.fn();
    const batcher = createTextBatcher(flush);
    batcher.push("ab");
    batcher.push("c".repeat(198));
    expect(flush).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1000);
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("end() returns the buffered tail without flushing it, and a later timer advance flushes nothing", () => {
    const flush = jest.fn();
    const batcher = createTextBatcher(flush);
    batcher.push("tail");
    expect(batcher.end()).toBe("tail");
    expect(flush).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1000);
    expect(flush).not.toHaveBeenCalled();
  });

  it("end() clears the pending 250 ms timer, so the held-back text is never flushed by it", () => {
    const flush = jest.fn();
    const batcher = createTextBatcher(flush);
    batcher.push("hi");
    expect(batcher.end()).toBe("hi");
    jest.advanceTimersByTime(250);
    expect(flush).not.toHaveBeenCalled();
  });

  it("end() returns only what is still buffered after earlier size flushes", () => {
    const flush = jest.fn();
    const batcher = createTextBatcher(flush);
    batcher.push("a".repeat(200));
    batcher.push("bc");
    expect(flush.mock.calls).toEqual([["a".repeat(200)]]);
    expect(batcher.end()).toBe("bc");
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("end() on an empty buffer returns an empty string and flushes nothing", () => {
    const flush = jest.fn();
    const batcher = createTextBatcher(flush);
    expect(batcher.end()).toBe("");
    jest.advanceTimersByTime(1000);
    expect(flush).not.toHaveBeenCalled();
  });

  it("never calls flush with an empty string", () => {
    const flush = jest.fn();
    const batcher = createTextBatcher(flush);
    batcher.push("");
    jest.advanceTimersByTime(1000);
    batcher.end();
    expect(flush).not.toHaveBeenCalled();
  });

  it("ignores pushes after end(), and a second end() returns an empty string", () => {
    const flush = jest.fn();
    const batcher = createTextBatcher(flush);
    batcher.push("x");
    expect(batcher.end()).toBe("x");
    batcher.push("y");
    batcher.push("z".repeat(300));
    expect(batcher.end()).toBe("");
    jest.advanceTimersByTime(1000);
    expect(flush).not.toHaveBeenCalled();
  });

  it("honours custom chars and ms options", () => {
    const flush = jest.fn();
    const batcher = createTextBatcher(flush, { chars: 5, ms: 10 });
    batcher.push("abcde");
    expect(flush).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenLastCalledWith("abcde");

    batcher.push("ab");
    jest.advanceTimersByTime(9);
    expect(flush).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1);
    expect(flush).toHaveBeenCalledTimes(2);
    expect(flush).toHaveBeenLastCalledWith("ab");
  });
});

describe("sourcesBlock", () => {
  it("returns an empty string for no sources", () => {
    expect(sourcesBlock([])).toBe("");
  });

  it("renders one source with a numbered line and an em dash", () => {
    expect(sourcesBlock([{ n: 1, title: "Graph RAG notes", url: "https://medium.com/@tituslhy/a" }])).toBe(
      "\n\nSources\n[1] Graph RAG notes — https://medium.com/@tituslhy/a",
    );
  });

  it("renders two sources one per line, in the order given", () => {
    expect(
      sourcesBlock([
        { n: 1, title: "First", url: "https://x.test/1" },
        { n: 2, title: "Second", url: "https://x.test/2" },
      ]),
    ).toBe("\n\nSources\n[1] First — https://x.test/1\n[2] Second — https://x.test/2");
  });
});
