import { describe, expect, it } from "vitest";
import { formatTime } from "../src/ui/clock";

describe("formatTime", () => {
  it("shows the hour and minute of a fractional day, sun by day and moon by night", () => {
    expect(formatTime(12)).toBe("☾ 00:00");
    expect(formatTime(3.5)).toBe("☀ 12:00");
    expect(formatTime(100 + 14 / 24 + 20 / 1440)).toBe("☀ 14:20");
    expect(formatTime(0.9)).toBe("☾ 21:36");
  });
});
