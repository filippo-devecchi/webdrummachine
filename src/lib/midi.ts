import { INSTRUMENTS, NOTE_ALIASES } from "./drums";

export type Song = {
  bpm: number;
  num: number; // time signature numerator
  den: number; // denominator (4 or 8 ...)
  bars: number;
  res?: number; // grid resolution: steps per whole note (16 = 1/16, 12 = 1/8T ...)
  grid: Record<number, number[]>; // note -> velocity per 16th step
};

export const PPQ = 480;
export const STEP_TICKS = PPQ / 4; // 16th note
export const stepTicks = (res = 16) => (PPQ * 4) / res;
export const stepsPerBar = (num: number, den: number, res = 16) => Math.max(1, Math.round((num * res) / den));
export const stepsPerBeat = (den: number, res = 16) => Math.max(1, Math.round(res / den));
export const RESOLUTIONS = [
  { res: 4, label: "1/4" }, { res: 8, label: "1/8" }, { res: 12, label: "1/8 terzina" },
  { res: 16, label: "1/16" }, { res: 24, label: "1/16 terzina" }, { res: 32, label: "1/32" },
];

export function emptyGrid(total: number) {
  const g: Record<number, number[]> = {};
  INSTRUMENTS.forEach((i) => (g[i.note] = new Array(total).fill(0)));
  return g;
}

function vlq(n: number) {
  const bytes = [n & 0x7f];
  while ((n >>= 7)) bytes.unshift((n & 0x7f) | 0x80);
  return bytes;
}

export function exportMidi(s: Song): Uint8Array {
  const total = s.bars * stepsPerBar(s.num, s.den, s.res);
  const ST = stepTicks(s.res);
  const events: { tick: number; data: number[] }[] = [];
  const mpq = Math.round(60000000 / s.bpm);
  events.push({ tick: 0, data: [0xff, 0x51, 3, (mpq >> 16) & 255, (mpq >> 8) & 255, mpq & 255] });
  events.push({ tick: 0, data: [0xff, 0x58, 4, s.num, Math.log2(s.den), 24, 8] });
  for (const [noteStr, row] of Object.entries(s.grid)) {
    const note = Number(noteStr);
    for (let i = 0; i < total; i++) {
      const v = row[i] ?? 0;
      if (!v) continue;
      events.push({ tick: i * ST, data: [0x99, note, v] });
      events.push({ tick: i * ST + ST / 2, data: [0x89, note, 0] });
    }
  }
  events.push({ tick: total * ST, data: [0xff, 0x2f, 0] });
  events.sort((a, b) => a.tick - b.tick || (a.data[0] === 0x89 ? -1 : 0));
  const trk: number[] = [];
  let last = 0;
  for (const e of events) { trk.push(...vlq(e.tick - last), ...e.data); last = e.tick; }
  const len = trk.length;
  return new Uint8Array([
    0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, (PPQ >> 8) & 255, PPQ & 255,
    0x4d, 0x54, 0x72, 0x6b, (len >>> 24) & 255, (len >> 16) & 255, (len >> 8) & 255, len & 255,
    ...trk,
  ]);
}

export function importMidi(buf: ArrayBuffer): Song {
  const d = new DataView(buf);
  let p = 0;
  const str = (n: number) => { let s = ""; for (let i = 0; i < n; i++) s += String.fromCharCode(d.getUint8(p + i)); p += n; return s; };
  if (str(4) !== "MThd") throw new Error("File MIDI non valido");
  const hlen = d.getUint32(p); p += 4;
  const ntracks = d.getUint16(p + 2);
  const div = d.getUint16(p + 4);
  if (div & 0x8000) throw new Error("Timing SMPTE non supportato");
  p += hlen;
  let bpm = 120, num = 4, den = 4;
  const hits: { tick: number; note: number; vel: number }[] = [];
  const percHits: typeof hits = [];
  for (let t = 0; t < ntracks && p < d.byteLength; t++) {
    const id = str(4); const len = d.getUint32(p); p += 4;
    const end = p + len;
    if (id !== "MTrk") { p = end; continue; }
    let tick = 0, status = 0;
    const rv = () => { let v = 0, b; do { b = d.getUint8(p++); v = (v << 7) | (b & 0x7f); } while (b & 0x80); return v; };
    while (p < end) {
      tick += rv();
      let b = d.getUint8(p);
      if (b & 0x80) { status = b; p++; } else b = status;
      if (status === 0xff) {
        const type = d.getUint8(p++); const l = rv();
        if (type === 0x51) bpm = Math.round(60000000 / ((d.getUint8(p) << 16) | (d.getUint8(p + 1) << 8) | d.getUint8(p + 2)));
        if (type === 0x58 && tick === 0) { num = d.getUint8(p); den = 2 ** d.getUint8(p + 1); }
        p += l;
      } else if (status === 0xf0 || status === 0xf7) { p += rv(); }
      else {
        const hi = status & 0xf0, ch = status & 0x0f;
        const a = d.getUint8(p++);
        const two = hi !== 0xc0 && hi !== 0xd0;
        const c = two ? d.getUint8(p++) : 0;
        if (hi === 0x90 && c > 0) (ch === 9 ? percHits : hits).push({ tick, note: a, vel: c });
      }
    }
    p = end;
  }
  const use = percHits.length ? percHits : hits;
  const step = div / 4;
  const spb = stepsPerBar(num, den);
  const maxStep = use.reduce((m, h) => Math.max(m, Math.round(h.tick / step)), 0);
  const bars = Math.min(64, Math.max(1, Math.ceil((maxStep + 1) / spb)));
  const grid = emptyGrid(bars * spb);
  for (const h of use) {
    const n = grid[h.note] ? h.note : (NOTE_ALIASES[h.note] ?? 0);
    const i = Math.round(h.tick / step);
    const row = grid[n]; if (row && i < bars * spb) row[i] = Math.max(row[i] ?? 0, h.vel);
  }
  return { bpm, num, den, bars, grid };
}
