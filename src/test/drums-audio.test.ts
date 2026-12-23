import { beforeAll, describe, expect, it, vi } from "vitest";
import { loadSamples, playCountIn, playNote, preloadSamples, stopAllSounds } from "@/lib/drums";

function audioContext() {
  const sources: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; end: () => void }[] = [];
  const gains: { gain: { setValueAtTime: ReturnType<typeof vi.fn> }; disconnect: ReturnType<typeof vi.fn> }[] = [];
  const param = () => ({ value: 1, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(), cancelScheduledValues: vi.fn() });
  const node = () => ({ connect: vi.fn(), disconnect: vi.fn() });
  const ctx = {
    currentTime: 1, sampleRate: 48000,
    createGain: () => { const g = { ...node(), gain: param() }; gains.push(g); return g; },
    createBiquadFilter: () => ({ ...node(), frequency: param(), Q: param() }),
    createBufferSource: () => {
      const source = { ...node(), start: vi.fn(), stop: vi.fn(), end: () => {}, addEventListener: (_: string, cb: () => void) => { source.end = cb; } };
      sources.push(source); return source;
    },
    createOscillator: () => {
      const source = { ...node(), frequency: param(), start: vi.fn(), stop: vi.fn(), end: () => {}, addEventListener: (_: string, cb: () => void) => { source.end = cb; } };
      sources.push(source); return source;
    },
    decodeAudioData: async () => ({} as AudioBuffer),
  };
  return { ctx: ctx as unknown as AudioContext, sources, gains, out: node() as unknown as AudioNode };
}

describe("Drum audio cutoffs", () => {
  beforeAll(async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) })));
    try { await preloadSamples(() => {}); await loadSamples(audioContext().ctx); } finally { vi.unstubAllGlobals(); }
  });

  it("STOP cuts current tails and cancels future scheduled samples", () => {
    const a = audioContext();
    playNote(a.ctx, a.out, 49, 0.5, 127);
    playNote(a.ctx, a.out, 38, 1.1, 90);
    stopAllSounds(a.ctx);
    expect(a.sources).toHaveLength(2);
    for (const source of a.sources) expect(source.stop).toHaveBeenLastCalledWith(1);
    expect(a.gains[0]!.gain.setValueAtTime).toHaveBeenCalledWith(0, 1);
    expect(a.gains[2]!.gain.setValueAtTime).toHaveBeenCalledWith(0, 1);
    for (const source of a.sources) source.end();
    expect(a.gains[0]!.disconnect).toHaveBeenCalled();
  });

  it("pedal 44 cuts only earlier 42/46 at its exact audio time, leaving other drums and later hats intact", () => {
    const a = audioContext();
    for (const [note, t] of [[46, 1], [42, 1], [49, 1], [46, 3], [44, 2]] as const) playNote(a.ctx, a.out, note, t, 90);
    expect(a.sources[0]!.stop).toHaveBeenCalledWith(2);
    expect(a.sources[1]!.stop).toHaveBeenCalledWith(2);
    expect(a.sources[2]!.stop).not.toHaveBeenCalled();
    expect(a.sources[3]!.stop).not.toHaveBeenCalled();
    expect(a.sources[4]!.start).toHaveBeenCalledWith(2);
    expect(a.sources[4]!.stop).not.toHaveBeenCalled();
    for (const source of a.sources) source.end();
  });

  it("STOP also cancels synthesized count-in beeps", () => {
    const a = audioContext();
    playCountIn(a.ctx, a.out, "beep", 1.1, true);
    stopAllSounds(a.ctx);
    expect(a.sources).toHaveLength(1);
    expect(a.sources[0]!.stop).toHaveBeenLastCalledWith(1);
    expect(a.gains[0]!.gain.setValueAtTime).toHaveBeenCalledWith(0, 1);
    a.sources[0]!.end();
  });
});