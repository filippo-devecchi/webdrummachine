// General MIDI percussion (channel 10) – note numbers per GM Level 1 standard
export type Instrument = { note: number; name: string; short: string };

export const INSTRUMENTS: Instrument[] = [
  { note: 49, name: "Crash Cymbal 1", short: "CRASH" },
  { note: 51, name: "Ride Cymbal 1", short: "RIDE" },
  { note: 46, name: "Open Hi-Hat", short: "OH" },
  { note: 42, name: "Closed Hi-Hat", short: "CH" },
  { note: 44, name: "Pedal Hi-Hat", short: "PH" },
  { note: 50, name: "High Tom", short: "TOM H" },
  { note: 47, name: "Low-Mid Tom", short: "TOM M" },
  { note: 43, name: "High Floor Tom", short: "TOM L" },
  { note: 39, name: "Hand Clap", short: "CLAP" },
  { note: 37, name: "Side Stick", short: "STICK" },
  { note: 38, name: "Acoustic Snare", short: "SNARE" },
  { note: 36, name: "Bass Drum 1", short: "KICK" },
  { note: 56, name: "Cowbell", short: "BELL" },
  { note: 54, name: "Tambourine", short: "TAMB" },
];

// alias GM notes on import onto available rows
export const NOTE_ALIASES: Record<number, number> = {
  35: 36, 40: 38, 41: 43, 45: 47, 48: 50, 57: 49, 52: 49, 55: 49, 59: 51, 53: 51, 31: 37,
};

export type CountInSound = "beep" | "cowbell" | "stick" | "hihat" | "tambourine";

type Voice = { ctx: AudioContext; note: number; start: number; gate: GainNode; sources: Set<AudioScheduledSourceNode> };
const voices = new Set<Voice>();
const voiceOutputs = new WeakMap<AudioNode, Voice>();

function trackSource(source: AudioScheduledSourceNode, out: AudioNode) {
  const voice = voiceOutputs.get(out);
  if (!voice) return;
  voice.sources.add(source);
  source.addEventListener("ended", () => {
    source.disconnect();
    voice.sources.delete(source);
    if (!voice.sources.size) { voice.gate.disconnect(); voices.delete(voice); }
  }, { once: true });
}

function cutVoice(voice: Voice, at: number) {
  voice.gate.gain.cancelScheduledValues(at);
  voice.gate.gain.setValueAtTime(0, at);
  for (const source of voice.sources) source.stop(at);
}

export function stopAllSounds(ctx: AudioContext) {
  for (const voice of voices) {
    if (voice.ctx === ctx) cutVoice(voice, ctx.currentTime);
  }
}

let noiseBuf: AudioBuffer | null = null;
function noise(ctx: AudioContext) {
  if (!noiseBuf) {
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const s = ctx.createBufferSource();
  s.buffer = noiseBuf;
  return s;
}

function env(ctx: AudioContext, t: number, peak: number, decay: number, out: AudioNode) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(peak, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  g.connect(out);
  return g;
}

function noiseHit(ctx: AudioContext, t: number, v: number, out: AudioNode, type: BiquadFilterType, freq: number, decay: number, q = 1) {
  const n = noise(ctx);
  const f = ctx.createBiquadFilter();
  f.type = type; f.frequency.value = freq; f.Q.value = q;
  n.connect(f); f.connect(env(ctx, t, v, decay, out));
  trackSource(n, out);
  n.start(t); n.stop(t + decay + 0.05);
}

function tone(ctx: AudioContext, t: number, v: number, out: AudioNode, type: OscillatorType, f0: number, f1: number, decay: number) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(f1, t + decay);
  o.connect(env(ctx, t, v, decay, out));
  trackSource(o, out);
  o.start(t); o.stop(t + decay + 0.05);
}

// 3 dynamic levels
export const DYNAMICS = [
  { name: "p", vel: 50 },
  { name: "mf", vel: 90 },
  { name: "f", vel: 127 },
] as const;
export function nextDynamic(v: number): number {
  if (!v) return DYNAMICS[1].vel;
  if (v <= 70) return 0;
  if (v <= 108) return DYNAMICS[2].vel;
  return DYNAMICS[0].vel;
}
export function quantizeVel(v: number): number {
  if (!v) return 0;
  return v <= 70 ? 50 : v <= 108 ? 90 : 127;
}

// Recorded samples (fallback to synthesis for rows without a sample)
const sampleFiles = import.meta.glob<{ url: string }>("../assets/drums/*.asset.json", { eager: true, import: "default" });
const SAMPLE_URLS: Record<number, string> = {};
for (const [p, a] of Object.entries(sampleFiles)) {
  const n = Number(p.split("/").pop()!.split(".")[0]);
  SAMPLE_URLS[n] = a.url;
}
const buffers = new Map<number, AudioBuffer>();
const raw = new Map<number, ArrayBuffer>();
export const SAMPLE_COUNT = Object.keys(SAMPLE_URLS).length;
let fetching: Promise<void> | null = null;
export function preloadSamples(onProgress: (done: number, total: number) => void) {
  if (!fetching) {
    let done = 0;
    fetching = Promise.all(Object.entries(SAMPLE_URLS).map(async ([n, url]) => {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`Campione ${n} non trovato`);
      raw.set(Number(n), await r.arrayBuffer());
      onProgress(++done, SAMPLE_COUNT);
    })).then(() => undefined);
  }
  return fetching;
}
let loading: Promise<void> | null = null;
export function loadSamples(ctx: AudioContext) {
  if (!loading) {
    loading = Promise.all([...raw.entries()].map(async ([n, data]) => {
      buffers.set(n, await ctx.decodeAudioData(data.slice(0)));
    })).then(() => undefined);
  }
  return loading;
}

function playSample(ctx: AudioContext, out: AudioNode, buf: AudioBuffer, t: number, vel: number) {
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const g = ctx.createGain();
  g.gain.value = Math.pow(vel / 127, 1.6);
  const f = ctx.createBiquadFilter();
  f.type = "lowpass";
  f.frequency.value = 3000 + (vel / 127) * 17000; // softer hits are darker
  src.connect(f); f.connect(g); g.connect(out);
  trackSource(src, out);
  src.start(t);
}

export function playNote(ctx: AudioContext, out: AudioNode, note: number, t: number, vel: number) {
  if (note === 44) {
    for (const voice of voices) {
      if (voice.ctx === ctx && voice.start <= t && (voice.note === 42 || voice.note === 46)) cutVoice(voice, t);
    }
  }
  const gate = ctx.createGain();
  gate.connect(out);
  const voice: Voice = { ctx, note, start: t, gate, sources: new Set() };
  voices.add(voice);
  voiceOutputs.set(gate, voice);
  out = gate;
  const buf = buffers.get(note);
  if (buf) { playSample(ctx, out, buf, t, vel); return; }
  const v = Math.max(0.05, vel / 127);
  switch (note) {
    case 36: tone(ctx, t, v * 1.2, out, "sine", 150, 40, 0.45); break;
    case 38: tone(ctx, t, v * 0.5, out, "triangle", 220, 120, 0.12); noiseHit(ctx, t, v * 0.7, out, "highpass", 1200, 0.2); break;
    case 37: tone(ctx, t, v * 0.6, out, "triangle", 900, 500, 0.04); noiseHit(ctx, t, v * 0.3, out, "bandpass", 3000, 0.03, 2); break;
    case 39: [0, 0.01, 0.02].forEach((d) => noiseHit(ctx, t + d, v * 0.5, out, "bandpass", 1500, 0.02, 1.5)); noiseHit(ctx, t + 0.03, v * 0.6, out, "bandpass", 1500, 0.18, 1.5); break;
    case 42: noiseHit(ctx, t, v * 0.4, out, "highpass", 7000, 0.05); break;
    case 44: noiseHit(ctx, t, v * 0.3, out, "highpass", 6000, 0.08); break;
    case 46: noiseHit(ctx, t, v * 0.4, out, "highpass", 7000, 0.35); break;
    case 49: noiseHit(ctx, t, v * 0.5, out, "highpass", 4000, 1.4); break;
    case 51: noiseHit(ctx, t, v * 0.25, out, "bandpass", 6000, 0.8, 0.8); tone(ctx, t, v * 0.08, out, "square", 2400, 2300, 0.6); break;
    case 50: tone(ctx, t, v, out, "sine", 260, 150, 0.3); break;
    case 47: tone(ctx, t, v, out, "sine", 190, 110, 0.35); break;
    case 43: tone(ctx, t, v, out, "sine", 130, 75, 0.45); break;
    case 56: {
      const f = ctx.createBiquadFilter(); f.type = "bandpass"; f.frequency.value = 800; f.Q.value = 2;
      const g = env(ctx, t, v * 0.5, 0.3, out); f.connect(g);
      [540, 800].forEach((fr) => { const o = ctx.createOscillator(); o.type = "square"; o.frequency.value = fr; o.connect(f); trackSource(o, out); o.start(t); o.stop(t + 0.35); });
      break;
    }
    case 54: [0, 0.015, 0.03].forEach((d, i) => noiseHit(ctx, t + d, v * (0.45 - i * 0.1), out, "highpass", 8000, 0.12)); break;
    case 1000: tone(ctx, t, v * 0.5, out, "sine", 1000, 1000, 0.08); break;
    case 1001: tone(ctx, t, v * 0.5, out, "sine", 1500, 1500, 0.08); break;
  }
  if (!voice.sources.size) { gate.disconnect(); voices.delete(voice); }
}

export function playCountIn(ctx: AudioContext, out: AudioNode, sound: CountInSound, t: number, accent: boolean) {
  const vel = accent ? 127 : 90;
  const map: Record<CountInSound, number> = { beep: accent ? 1001 : 1000, cowbell: 56, stick: 37, hihat: 42, tambourine: 54 };
  playNote(ctx, out, map[sound], t, vel);
}
