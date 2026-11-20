import { describe, expect, it } from "vitest";
import { dig, forEachInBrush, placeRock } from "../src/sim/edits";
import { Groundwater } from "../src/sim/groundwater";
import { EditHistory } from "../src/sim/history";
import { Vegetation } from "../src/sim/vegetation";
import { makeWorld } from "./helpers";

describe("EditHistory", () => {
  it("undoes a stroke exactly, including layers, rock and sources", () => {
    const w = makeWorld(20, 20, () => 0);
    const h = new EditHistory(w, new Vegetation(w, new Groundwater(w)));
    const soilBefore = Float32Array.from(w.soil.total);
    h.begin();
    for (let k = 0; k < 5; k++) {
      forEachInBrush(w, 10, 10, 4, (i) => h.touch(i));
      dig(w, 10, 10, 4, 0.3);
      forEachInBrush(w, 10, 10, 2, (i) => h.touch(i));
      placeRock(w, 10, 10, 2, 0.2);
    }
    w.sources.push({ x: 1, y: 1, rate: 1 });
    h.end();
    expect(w.soil.total[w.index(10, 10)]).toBeLessThan(soilBefore[w.index(10, 10)]);
    expect(h.undo()).toBe(true);
    expect(Array.from(w.soil.total)).toEqual(Array.from(soilBefore));
    expect(w.rock.every((r) => r === 0)).toBe(true);
    expect(w.sources).toHaveLength(0);
    expect(h.undo()).toBe(false);
  });

  it("ignores strokes that changed nothing", () => {
    const w = makeWorld(5, 5, () => 0);
    const h = new EditHistory(w, new Vegetation(w, new Groundwater(w)));
    h.begin();
    h.end();
    expect(h.canUndo).toBe(false);
  });
});
