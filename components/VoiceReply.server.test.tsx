/**
 * @jest-environment node
 */
import { renderToString } from "react-dom/server";
import { isHandheld, useHandheld } from "./VoiceReply";

// No window here (the server render): the handheld check must answer false, never throw.
function HandheldProbe() {
  return <span>{String(useHandheld())}</span>;
}

describe("isHandheld on the server", () => {
  it("is false when there is no window", () => {
    expect(typeof window).toBe("undefined");
    expect(isHandheld()).toBe(false);
  });

  it("useHandheld renders false on the server (its server snapshot)", () => {
    expect(renderToString(<HandheldProbe />)).toBe("<span>false</span>");
  });
});
