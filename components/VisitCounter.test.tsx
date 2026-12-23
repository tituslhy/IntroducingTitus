import { render } from "@testing-library/react";
import { Analytics, type BeforeSendEvent } from "@vercel/analytics/next";
import VisitCounter, { countVisit } from "./VisitCounter";

// The real Analytics script would touch the network and the DOM; capture the props instead.
jest.mock("@vercel/analytics/next", () => ({
  Analytics: jest.fn(() => null),
}));

const OFF_KEY = "visit-count-off";
const HOST = window.location.hostname; // jsdom: "localhost"
const WRONG_HOST = "example.invalid";

function setUrl(path: string) {
  window.history.replaceState({}, "", path);
}

function pageview(url: string): BeforeSendEvent {
  return { type: "pageview", url };
}

beforeEach(() => {
  window.localStorage.clear();
  setUrl("/");
});

afterEach(() => {
  jest.restoreAllMocks();
  window.localStorage.clear();
  setUrl("/");
});

describe("countVisit: host", () => {
  it("returns null on a host other than the one passed in", () => {
    setUrl("/colophon");
    expect(countVisit(pageview("http://localhost/colophon"), WRONG_HOST)).toBeNull();
  });

  it("writes nothing on a wrong host, even with ?count=off", () => {
    setUrl("/?count=off");
    const setItem = jest.spyOn(Storage.prototype, "setItem");

    expect(countVisit(pageview("http://localhost/"), WRONG_HOST)).toBeNull();
    expect(setItem).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(OFF_KEY)).toBeNull();
  });

  it("counts a visit on the matching host", () => {
    setUrl("/colophon");
    expect(countVisit(pageview("http://localhost/colophon"), HOST)).not.toBeNull();
  });
});

describe("countVisit: ?count=off and ?count=on", () => {
  it("?count=off drops the visit and remembers it, so a later ordinary load is still dropped", () => {
    setUrl("/?count=off");
    expect(countVisit(pageview("http://localhost/"), HOST)).toBeNull();
    expect(window.localStorage.getItem(OFF_KEY)).toBe("1");

    setUrl("/experience");
    expect(countVisit(pageview("http://localhost/experience"), HOST)).toBeNull();
  });

  it("?count=on resumes counting after an off switch", () => {
    setUrl("/?count=off");
    countVisit(pageview("http://localhost/"), HOST);

    setUrl("/?count=on");
    expect(countVisit(pageview("http://localhost/"), HOST)).not.toBeNull();
    expect(window.localStorage.getItem(OFF_KEY)).toBeNull();

    setUrl("/projects");
    expect(countVisit(pageview("http://localhost/projects"), HOST)).not.toBeNull();
  });

  it("?count=off with setItem throwing still returns null for this load", () => {
    jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    setUrl("/?count=off");

    expect(() => countVisit(pageview("http://localhost/"), HOST)).not.toThrow();
    expect(countVisit(pageview("http://localhost/"), HOST)).toBeNull();
  });

  it("?count=on with removeItem throwing does not throw and still counts when no switch is remembered", () => {
    jest.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    setUrl("/?count=on");

    expect(() => countVisit(pageview("http://localhost/"), HOST)).not.toThrow();
    expect(countVisit(pageview("http://localhost/"), HOST)).not.toBeNull();
  });

  it("?count=on with removeItem throwing keeps a remembered switch-off, so the visit stays dropped", () => {
    // The switch can't be cleared from storage, so the stored flag still wins. The code's comment says
    // If the switch can't be cleared, the stored switch-off still applies to this load.
    setUrl("/?count=off");
    countVisit(pageview("http://localhost/"), HOST);

    jest.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    setUrl("/?count=on");

    expect(() => countVisit(pageview("http://localhost/"), HOST)).not.toThrow();
    expect(countVisit(pageview("http://localhost/"), HOST)).toBeNull();
  });
});

describe("countVisit: storage failures", () => {
  it("counts an ordinary visit when getItem throws", () => {
    jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    setUrl("/experience");

    expect(() => countVisit(pageview("http://localhost/experience"), HOST)).not.toThrow();
    expect(countVisit(pageview("http://localhost/experience"), HOST)).not.toBeNull();
  });

  it("counts an ordinary visit when setItem throws (no switch involved)", () => {
    jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    setUrl("/experience");

    expect(countVisit(pageview("http://localhost/experience"), HOST)).not.toBeNull();
  });

  it("counts an ordinary visit when the window.localStorage getter itself throws", () => {
    jest.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new Error("SecurityError: storage blocked");
    });
    setUrl("/writing");

    expect(() => countVisit(pageview("http://localhost/writing"), HOST)).not.toThrow();
    expect(countVisit(pageview("http://localhost/writing"), HOST)).not.toBeNull();
  });

  it("?count=off still returns null when the window.localStorage getter throws", () => {
    jest.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new Error("SecurityError: storage blocked");
    });
    setUrl("/?count=off");

    expect(() => countVisit(pageview("http://localhost/"), HOST)).not.toThrow();
    expect(countVisit(pageview("http://localhost/"), HOST)).toBeNull();
  });
});

describe("countVisit: switch values", () => {
  it.each(["offf", "OFF", "Off", "on-ish", ""])("?count=%s is ignored, so the visit is counted and nothing is stored", (value) => {
    const setItem = jest.spyOn(Storage.prototype, "setItem");
    setUrl(`/?count=${value}`);

    expect(countVisit(pageview("http://localhost/"), HOST)).not.toBeNull();
    expect(setItem).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(OFF_KEY)).toBeNull();
  });
});

describe("countVisit: the URL sent", () => {
  it("strips the query string and hash, keeping origin and path", () => {
    setUrl("/colophon?utm_source=x&count=on");
    const result = countVisit(pageview("http://localhost/colophon?utm_source=x&count=on#mcp"), HOST);

    expect(result?.url).toBe("http://localhost/colophon");
  });

  it("resolves a relative event url against the page origin", () => {
    setUrl("/experience");
    const result = countVisit(pageview("/experience?ref=newsletter#role-2"), HOST);

    expect(result?.url).toBe("http://localhost/experience");
  });

  it("keeps the event type", () => {
    setUrl("/");
    expect(countVisit({ type: "pageview", url: "http://localhost/" }, HOST)?.type).toBe("pageview");
    expect(countVisit({ type: "event", url: "http://localhost/" }, HOST)?.type).toBe("event");
  });

  it("does not mutate the event object it was given", () => {
    setUrl("/");
    const event = pageview("http://localhost/colophon?x=1#mcp");
    const before = { ...event };

    const result = countVisit(event, HOST);

    expect(result).not.toBe(event);
    expect(event).toEqual(before);
    expect(event.url).toBe("http://localhost/colophon?x=1#mcp");
  });
});

describe("countVisit: ordinary visits write nothing", () => {
  it("never calls Storage setItem for an ordinary visit", () => {
    const setItem = jest.spyOn(Storage.prototype, "setItem");
    setUrl("/projects");

    countVisit(pageview("http://localhost/projects"), HOST);
    countVisit(pageview("http://localhost/projects"), HOST);

    expect(setItem).not.toHaveBeenCalled();
  });
});

describe("VisitCounter component", () => {
  const analyticsProps = () => jest.mocked(Analytics).mock.calls[jest.mocked(Analytics).mock.calls.length - 1][0];

  beforeEach(() => {
    jest.mocked(Analytics).mockClear();
  });

  it("passes a beforeSend to Analytics", () => {
    render(<VisitCounter host={HOST} />);

    expect(typeof analyticsProps().beforeSend).toBe("function");
  });

  it("applies the host it was given: a matching host keeps the visit, another drops it", () => {
    setUrl("/colophon?count=on#mcp");
    const { unmount } = render(<VisitCounter host={HOST} />);
    expect(analyticsProps().beforeSend!(pageview("http://localhost/colophon?count=on#mcp"))?.url).toBe(
      "http://localhost/colophon",
    );
    unmount();

    render(<VisitCounter host={WRONG_HOST} />);
    expect(analyticsProps().beforeSend!(pageview("http://localhost/colophon"))).toBeNull();
  });

  it("keeps the same beforeSend identity across a rerender with the same host", () => {
    const { rerender } = render(<VisitCounter host={HOST} />);
    const first = analyticsProps().beforeSend;

    rerender(<VisitCounter host={HOST} />);
    expect(analyticsProps().beforeSend).toBe(first);
  });

  it("gives a new beforeSend when the host changes", () => {
    const { rerender } = render(<VisitCounter host={HOST} />);
    const first = analyticsProps().beforeSend;

    rerender(<VisitCounter host={WRONG_HOST} />);
    expect(analyticsProps().beforeSend).not.toBe(first);
  });
});
