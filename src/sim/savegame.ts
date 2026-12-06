import type { MapKind } from "./maps";
import type { SimParams } from "./params";

/**
 * Save files: the whole state of a game, to send for debugging or pick up later.
 *
 * Rather than list every field, the saver walks the live objects (world, simulation, weather,
 * timeline, the goals' measures) and writes whatever it finds: numbers, strings, typed arrays,
 * arrays, plain objects, Maps and Sets, and the position of each seeded random stream. Loading
 * rebuilds the same map from its kind and seed, then pours the saved values back into the same
 * places. So the terrain, water and plants come from the file, not from today's map generator,
 * while settings the code owns (KEEP_FROM_CODE: the parameters, where beavers may live) come from
 * today's code, so a fix can be tried on an old save. Fields added since the save keep their
 * fresh values; fields since removed are ignored.
 *
 * Format: gzip of MAGIC, a 4-byte header length, the header and value tree as JSON, then the
 * typed arrays' bytes, each 8-byte aligned at the offset the tree gives.
 */

const MAGIC = "EARTHWORKS-SAVE\n";
export const SAVE_VERSION = 1;
export const SAVE_EXTENSION = ".earthworks";

export interface SaveHeader {
  version: number;
  kind: MapKind;
  seed: number;
  /** Calendar day of the game when saved. */
  day: number;
  savedAt: string;
  /** Which solver ran the wet clock ("GPU" or "CPU"). */
  solver: string;
  /** The parameters in force when saved (loading uses the code's own; see paramChanges). */
  params: SimParams;
}

/** Paths (from the root's keys) whose values come from the code, not the file. */
export const KEEP_FROM_CODE = ["world.params", "world.edgeWear", "sim.beavers.range", "sim.beavers.maxColonies", "sim.vegetation.flora", "sim.gpu"];

type Node = unknown;
type TypedArray = Float32Array | Float64Array | Int8Array | Int16Array | Int32Array | Uint8Array | Uint16Array | Uint32Array | Uint8ClampedArray;
const TYPED: Record<string, new (n: number) => TypedArray> = {
  Float32Array,
  Float64Array,
  Int8Array,
  Int16Array,
  Int32Array,
  Uint8Array,
  Uint16Array,
  Uint32Array,
  Uint8ClampedArray,
};

const isTyped = (v: unknown): v is TypedArray => ArrayBuffer.isView(v) && !(v instanceof DataView);
/** A seeded random stream from makeRng, whose position can be read and set. */
const isRng = (v: unknown): v is { state: number } => typeof v === "function" && typeof (v as { state?: unknown }).state === "number";

/** Write `root`'s state (the roots in a fixed order: shared objects are written once, under the first). */
export async function saveGame(header: SaveHeader, root: Record<string, object>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  const seen = new Set<object>();
  const encode = (v: unknown, path: string): Node => {
    if (KEEP_FROM_CODE.includes(path)) return undefined;
    if (v === null || typeof v === "string" || typeof v === "boolean") return v;
    if (typeof v === "number") return Number.isFinite(v) ? v : { $n: String(v) };
    if (isRng(v)) return { $rng: v.state };
    if (typeof v !== "object") return undefined;
    if (seen.has(v)) return { $ref: 1 };
    seen.add(v);
    if (isTyped(v)) {
      const bytes = new Uint8Array(v.buffer, v.byteOffset, v.byteLength).slice();
      const pad = (8 - (offset % 8)) % 8;
      if (pad) chunks.push(new Uint8Array(pad));
      offset += pad;
      const node = { $ta: v.constructor.name, at: offset, n: v.length };
      chunks.push(bytes);
      offset += bytes.byteLength;
      return node;
    }
    if (Array.isArray(v)) return v.map((x, k) => encode(x, `${path}.${k}`) ?? null);
    if (v instanceof Map) return { $map: [...v].map(([k, x], j) => [encode(k, `${path}.$k${j}`), encode(x, `${path}.$v${j}`)]) };
    if (v instanceof Set) return { $set: [...v].map((x, j) => encode(x, `${path}.${j}`)) };
    const out: Record<string, Node> = {};
    for (const [k, x] of Object.entries(v)) {
      const e = encode(x, path ? `${path}.${k}` : k);
      if (e !== undefined) out[k] = e;
    }
    return out;
  };
  const tree: Record<string, Node> = {};
  for (const [k, v] of Object.entries(root)) tree[k] = encode(v, k);
  const json = new TextEncoder().encode(JSON.stringify({ header, tree }));
  const magic = new TextEncoder().encode(MAGIC);
  const head = new Uint8Array(magic.length + 4 + json.length);
  head.set(magic);
  new DataView(head.buffer).setUint32(magic.length, json.length, true);
  head.set(json, magic.length + 4);
  // The array section starts 8-byte aligned too.
  const lead = (8 - (head.length % 8)) % 8;
  return gzip([head, new Uint8Array(lead), ...chunks]);
}

/** A save file read back: its header, and a function to pour its state into a freshly built game. */
export interface LoadedSave {
  header: SaveHeader;
  /** Pour the saved state into `root` (built fresh from the header's kind and seed). Returns paths that didn't fit. */
  apply(root: Record<string, object>): string[];
}

export async function readSave(file: Uint8Array): Promise<LoadedSave> {
  const raw = await gunzip(file);
  const magic = new TextEncoder().encode(MAGIC);
  if (new TextDecoder().decode(raw.subarray(0, magic.length)) !== MAGIC) throw new Error("Not an Earthworks save file");
  const len = new DataView(raw.buffer, raw.byteOffset).getUint32(magic.length, true);
  const start = magic.length + 4;
  const { header, tree } = JSON.parse(new TextDecoder().decode(raw.subarray(start, start + len))) as { header: SaveHeader; tree: Record<string, Node> };
  if (header.version > SAVE_VERSION) throw new Error(`Save file version ${header.version} is newer than this game (${SAVE_VERSION})`);
  const head = start + len;
  const blobs = raw.subarray(head + ((8 - (head % 8)) % 8));
  const misfits: string[] = [];

  const typed = (n: { $ta: string; at: number; n: number }): TypedArray => {
    const Ctor = TYPED[n.$ta];
    const a = new Ctor(n.n);
    new Uint8Array(a.buffer).set(blobs.subarray(n.at, n.at + a.byteLength));
    return a;
  };
  /** A saved value as a fresh object (where the fresh game has nothing to pour it into). */
  const decode = (n: Node): unknown => {
    if (n === null || typeof n !== "object") return n;
    if (Array.isArray(n)) return n.map(decode);
    const o = n as Record<string, Node>;
    if ("$n" in o) return Number(o.$n);
    if ("$ta" in o) return typed(o as { $ta: string; at: number; n: number });
    if ("$map" in o) return new Map((o.$map as Array<[Node, Node]>).map(([k, v]) => [decode(k), decode(v)]));
    if ("$set" in o) return new Set((o.$set as Node[]).map(decode));
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) out[k] = decode(v);
    return out;
  };
  /** Pour saved node `n` into `holder[key]`, keeping the live object (and anything sharing it) where it can. */
  const into = (holder: Record<string | number, unknown>, key: string | number, n: Node, path: string): void => {
    if (KEEP_FROM_CODE.includes(path)) return;
    const cur = holder[key];
    if (n !== null && typeof n === "object" && !Array.isArray(n)) {
      const o = n as Record<string, Node>;
      if ("$ref" in o) return;
      if ("$rng" in o) {
        if (isRng(cur)) cur.state = (o.$rng as number);
        else misfits.push(path);
        return;
      }
      if ("$ta" in o) {
        const saved = typed(o as { $ta: string; at: number; n: number });
        // Same type and size: copy in place, so views sharing its buffer see it too.
        if (isTyped(cur) && cur.constructor === saved.constructor && cur.length === saved.length) cur.set(saved as never);
        else holder[key] = saved;
        return;
      }
      if ("$map" in o && cur instanceof Map) {
        cur.clear();
        for (const [k, v] of decode(n) as Map<unknown, unknown>) cur.set(k, v);
        return;
      }
      if ("$set" in o && cur instanceof Set) {
        cur.clear();
        for (const v of decode(n) as Set<unknown>) cur.add(v);
        return;
      }
      if (!("$n" in o) && !("$map" in o) && !("$set" in o) && cur !== null && typeof cur === "object" && !Array.isArray(cur) && !isTyped(cur)) {
        for (const [k, v] of Object.entries(o)) into(cur as Record<string, unknown>, k, v, `${path}.${k}`);
        return;
      }
    }
    if (Array.isArray(n) && Array.isArray(cur)) {
      // Arrays of live objects (one typed array per plant type, say) are poured into element by element.
      const live = cur.length === n.length && cur.every((x) => x !== null && typeof x === "object");
      if (live) n.forEach((x, k) => into(cur as unknown as Record<number, unknown>, k, x, `${path}.${k}`));
      else {
        cur.length = 0;
        for (const x of n) cur.push(decode(x));
      }
      return;
    }
    if (typeof cur === "function") {
      misfits.push(path);
      return;
    }
    holder[key] = decode(n);
  };

  return {
    header,
    apply(root) {
      for (const [k, v] of Object.entries(tree)) {
        if (k in root) into(root as Record<string, unknown>, k, v, k);
        else misfits.push(k);
      }
      return misfits;
    },
  };
}

/** Parameters whose saved values differ from the code's (which the loaded game uses). */
export function paramChanges(saved: SimParams, now: SimParams): string[] {
  const out: string[] = [];
  for (const k of Object.keys(now) as Array<keyof SimParams>) {
    const a = JSON.stringify(saved[k] ?? null);
    const b = JSON.stringify(now[k]);
    if (a !== b) out.push(`${k}: ${a} saved, ${b} now`);
  }
  return out;
}

async function gzip(parts: Uint8Array[]): Promise<Uint8Array> {
  const stream = new Blob(parts as BlobPart[]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gunzip(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
