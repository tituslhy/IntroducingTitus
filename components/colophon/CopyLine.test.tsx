import { act, fireEvent, render, screen } from "@testing-library/react";
import CopyLine from "./CopyLine";

const TEXT = "https://introducing-titus.vercel.app/api/mcp";

let writeText: jest.Mock<Promise<void>, [string]>;

beforeEach(() => {
  jest.useFakeTimers();
  writeText = jest.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});

afterEach(() => {
  jest.useRealTimers();
  delete (navigator as { clipboard?: unknown }).clipboard;
});

/** Let the clipboard promise settle, so the component's .then has run. */
async function flushClipboard() {
  await act(async () => {});
}

describe("CopyLine", () => {
  it("shows the text in a code element that wraps anywhere, with no sideways scroll", () => {
    const { container } = render(<CopyLine text={TEXT} label="the server URL" />);

    const code = screen.getByText(TEXT, { selector: "code" });
    expect(code).toHaveClass("[overflow-wrap:anywhere]");
    expect(container.innerHTML).not.toMatch(/overflow-x|whitespace-nowrap/);
    expect(container.querySelector("pre")).toBeNull();
  });

  it("labels the button “Copy” with its label, and writes the text to the clipboard when pressed", async () => {
    render(<CopyLine text={TEXT} label="the server URL" />);

    fireEvent.click(screen.getByRole("button", { name: "Copy the server URL" }));

    expect(writeText).toHaveBeenCalledWith(TEXT);
    await flushClipboard();
  });

  it("shows Copied, labelled as copied, once the clipboard has the text", async () => {
    render(<CopyLine text={TEXT} label="the server URL" />);

    fireEvent.click(screen.getByRole("button", { name: "Copy the server URL" }));
    await flushClipboard();

    const button = screen.getByRole("button", { name: "the server URL: copied" });
    expect(button.textContent).toBe("Copied");
  });

  it("reverts to Copy two seconds after copying", async () => {
    render(<CopyLine text={TEXT} label="the server URL" />);

    fireEvent.click(screen.getByRole("button", { name: "Copy the server URL" }));
    await flushClipboard();

    act(() => {
      jest.advanceTimersByTime(1999);
    });
    expect(screen.getByRole("button", { name: "the server URL: copied" })).toBeInTheDocument();

    act(() => {
      jest.advanceTimersByTime(1);
    });
    const button = screen.getByRole("button", { name: "Copy the server URL" });
    expect(button.textContent).toBe("Copy");
  });

  it("starts the two seconds again when pressed a second time", async () => {
    render(<CopyLine text={TEXT} label="the server URL" />);

    fireEvent.click(screen.getByRole("button", { name: "Copy the server URL" }));
    await flushClipboard();
    act(() => {
      jest.advanceTimersByTime(1500);
    });
    fireEvent.click(screen.getByRole("button", { name: "the server URL: copied" }));
    await flushClipboard();
    act(() => {
      jest.advanceTimersByTime(1999);
    });
    expect(screen.getByRole("button", { name: "the server URL: copied" })).toBeInTheDocument();

    act(() => {
      jest.advanceTimersByTime(1);
    });
    expect(screen.getByRole("button", { name: "Copy the server URL" }).textContent).toBe("Copy");
  });

  it("stays on Copy, and throws nothing, when the clipboard refuses", async () => {
    writeText.mockRejectedValueOnce(new Error("Permission denied"));
    render(<CopyLine text={TEXT} label="the server URL" />);

    expect(() => fireEvent.click(screen.getByRole("button", { name: "Copy the server URL" }))).not.toThrow();
    await flushClipboard();

    act(() => {
      jest.advanceTimersByTime(2000);
    });
    const button = screen.getByRole("button", { name: "Copy the server URL" });
    expect(button.textContent).toBe("Copy");
  });

  it("clears its revert timer on unmount", async () => {
    const { unmount } = render(<CopyLine text={TEXT} label="the server URL" />);

    fireEvent.click(screen.getByRole("button", { name: "Copy the server URL" }));
    await flushClipboard();
    const pendingBefore = jest.getTimerCount();

    unmount();

    expect(jest.getTimerCount()).toBe(pendingBefore - 1);
  });

  it("does not start a revert timer if it unmounts before the clipboard answers", async () => {
    let answer: () => void = () => {};
    writeText.mockReturnValueOnce(new Promise<void>((resolve) => (answer = resolve)));
    const { unmount } = render(<CopyLine text={TEXT} label="the server URL" />);

    fireEvent.click(screen.getByRole("button", { name: "Copy the server URL" }));
    unmount();
    const timeoutSpy = jest.spyOn(globalThis, "setTimeout");

    await act(async () => {
      answer();
    });

    expect(timeoutSpy).not.toHaveBeenCalledWith(expect.any(Function), 2000);
    timeoutSpy.mockRestore();
  });
});

describe("CopyLine failure feedback", () => {
  const FAILURE = "Couldn’t copy. Select the text above and copy it by hand.";

  it("shows a status message when the clipboard refuses, and keeps the button on Copy", async () => {
    writeText.mockRejectedValueOnce(new Error("Permission denied"));
    render(<CopyLine text={TEXT} label="the server URL" />);

    fireEvent.click(screen.getByRole("button", { name: "Copy the server URL" }));
    await flushClipboard();

    expect(screen.getByRole("status")).toHaveTextContent(FAILURE);
    const button = screen.getByRole("button", { name: "Copy the server URL" });
    expect(button.textContent).toBe("Copy");
  });

  it("removes the message after four seconds", async () => {
    writeText.mockRejectedValueOnce(new Error("Permission denied"));
    render(<CopyLine text={TEXT} label="the server URL" />);

    fireEvent.click(screen.getByRole("button", { name: "Copy the server URL" }));
    await flushClipboard();

    act(() => {
      jest.advanceTimersByTime(3999);
    });
    expect(screen.getByRole("status")).toHaveTextContent(FAILURE);

    act(() => {
      jest.advanceTimersByTime(1);
    });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows the same message, and throws nothing, when there is no clipboard at all", async () => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    render(<CopyLine text={TEXT} label="the server URL" />);

    expect(() => fireEvent.click(screen.getByRole("button", { name: "Copy the server URL" }))).not.toThrow();
    await flushClipboard();

    expect(screen.getByRole("status")).toHaveTextContent(FAILURE);
    expect(screen.getByRole("button", { name: "Copy the server URL" }).textContent).toBe("Copy");
  });

  it("clears the message and shows Copied after a later successful copy", async () => {
    writeText.mockRejectedValueOnce(new Error("Permission denied"));
    render(<CopyLine text={TEXT} label="the server URL" />);

    fireEvent.click(screen.getByRole("button", { name: "Copy the server URL" }));
    await flushClipboard();
    expect(screen.getByRole("status")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Copy the server URL" }));
    await flushClipboard();

    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("button", { name: "the server URL: copied" }).textContent).toBe("Copied");
  });

  it("sets no state and starts no timer when it unmounts before the rejection arrives", async () => {
    let refuse: (reason: Error) => void = () => {};
    writeText.mockReturnValueOnce(new Promise<void>((_, reject) => (refuse = reject)));
    const { unmount } = render(<CopyLine text={TEXT} label="the server URL" />);

    fireEvent.click(screen.getByRole("button", { name: "Copy the server URL" }));
    unmount();
    const timeoutSpy = jest.spyOn(globalThis, "setTimeout");

    await act(async () => {
      refuse(new Error("Permission denied"));
    });

    expect(timeoutSpy).not.toHaveBeenCalledWith(expect.any(Function), 4000);
    timeoutSpy.mockRestore();
  });
});
