import { useCallback, useEffect, useRef, useState } from "react";
import { INSTRUMENTS, playNote, playCountIn, stopAllSounds, loadSamples, preloadSamples, SAMPLE_COUNT, nextDynamic, quantizeVel, type CountInSound } from "@/lib/drums";
import { RESOLUTIONS, emptyGrid, exportMidi, importMidi, stepsPerBar, stepsPerBeat, type Song } from "@/lib/midi";

const DEFAULT: Song = (() => {
  const spb = 16;
  const grid = emptyGrid(spb) as Record<number, number[]> & { [k: number]: number[] };
  const set = (n: number, i: number, v: number) => { grid[n]![i] = v; };
  for (let i = 0; i < spb; i += 2) set(42, i, i % 4 === 0 ? 90 : 50);
  set(36, 0, 127); set(36, 8, 90); set(38, 4, 127); set(38, 12, 127);
  return { bpm: 120, num: 4, den: 4, bars: 1, grid };
})();

function resize(song: Song, num: number, den: number, bars: number): Song {
  const oldSpb = stepsPerBar(song.num, song.den, song.res);
  const spb = stepsPerBar(num, den, song.res);
  const grid = emptyGrid(bars * spb);
  for (const k of Object.keys(grid)) {
    const n = Number(k);
    const src = song.grid[n] ?? [];
    for (let b = 0; b < bars; b++) {
      const sb = b < song.bars ? b : -1;
      if (sb < 0) continue;
      for (let s = 0; s < Math.min(spb, oldSpb); s++) grid[n]![b * spb + s] = src[sb * oldSpb + s] ?? 0;
    }
  }
  return { ...song, num, den, bars, grid };
}

function changeRes(song: Song, res: number): Song {
  const old = song.res ?? 16;
  const total = stepsPerBar(song.num, song.den, res) * song.bars;
  const grid = emptyGrid(total);
  for (const k of Object.keys(grid)) {
    const n = Number(k);
    (song.grid[n] ?? []).forEach((v, i) => {
      if (!v) return;
      const j = Math.round((i * res) / old);
      if (j < total) grid[n]![j] = Math.max(grid[n]![j] ?? 0, v);
    });
  }
  return { ...song, res, grid };
}

function download(data: BlobPart, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function DrumMachine() {
  const [song, setSong] = useState<Song>(DEFAULT);
  const [playing, setPlaying] = useState(false);
  const [step, setStep] = useState(-1);
  const [countBeat, setCountBeat] = useState(0);
  const [loop, setLoop] = useState(true);
  const [countIn, setCountIn] = useState(false);
  const [countSound, setCountSound] = useState<CountInSound>("beep");
  const [msg, setMsg] = useState("");
  const [loaded, setLoaded] = useState(0);
  const [loadErr, setLoadErr] = useState("");
  const [ready, setReady] = useState(false);
  const [decoding, setDecoding] = useState(false);
  const [everPlayed, setEverPlayed] = useState(false);
  useEffect(() => {
    preloadSamples((d) => setLoaded(d)).catch((e: Error) => setLoadErr(e.message));
  }, []);

  const songRef = useRef(song); songRef.current = song;
  const loopRef = useRef(loop); loopRef.current = loop;
  const ctxRef = useRef<AudioContext | null>(null);
  const outRef = useRef<GainNode | null>(null);
  const timerRef = useRef<number | null>(null);
  const uiTimeouts = useRef<number[]>([]);
  const startedRef = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const spb = stepsPerBar(song.num, song.den, song.res);
  const sBeat = stepsPerBeat(song.den, song.res);
  const total = spb * song.bars;

  const audio = (resume = true) => {
    if (!ctxRef.current) {
      const ctx = new AudioContext();
      const comp = ctx.createDynamicsCompressor();
      const g = ctx.createGain(); g.gain.value = 0.8;
      g.connect(comp); comp.connect(ctx.destination);
      ctxRef.current = ctx; outRef.current = g;
      void loadSamples(ctx);
    }
    if (resume) void ctxRef.current.resume();
    return { ctx: ctxRef.current, out: outRef.current! };
  };

  const ui = (fn: () => void, at: number) => {
    const ctx = ctxRef.current!;
    uiTimeouts.current.push(window.setTimeout(fn, Math.max(0, (at - ctx.currentTime) * 1000)));
  };

  const stop = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    uiTimeouts.current.forEach(clearTimeout); uiTimeouts.current = [];
    if (ctxRef.current) stopAllSounds(ctxRef.current);
    setPlaying(false); setStep(-1); setCountBeat(0);
  }, []);

  const start = useCallback(() => {
    const { ctx, out } = audio();
    const s = songRef.current;
    const stepDur = () => (60 / songRef.current.bpm) * (4 / (songRef.current.res ?? 16));
    let t = ctx.currentTime + 0.08;
    if (countIn) {
      const beatDur = (60 / s.bpm) * (4 / s.den);
      for (let b = 0; b < s.num; b++) {
        const bt = t + b * beatDur;
        playCountIn(ctx, out, countSound, bt, b === 0);
        ui(() => setCountBeat(b + 1), bt);
      }
      t += s.num * beatDur;
      ui(() => setCountBeat(0), t);
    }
    let next = t, idx = 0;
    setPlaying(true); setEverPlayed(true);
    const tick = () => {
      while (next < ctx.currentTime + 0.12) {
        const cur = songRef.current;
        const tot = stepsPerBar(cur.num, cur.den, cur.res) * cur.bars;
        if (idx >= tot) {
          if (!loopRef.current) { ui(stop, next); if (timerRef.current) clearInterval(timerRef.current); timerRef.current = null; return; }
          idx = 0;
        }
        for (const ins of INSTRUMENTS) {
          const v = cur.grid[ins.note]?.[idx];
          if (v) playNote(ctx, out, ins.note, next, v);
        }
        const i = idx; ui(() => setStep(i), next);
        next += stepDur(); idx++;
      }
    };
    tick();
    timerRef.current = window.setInterval(tick, 25);
  }, [countIn, countSound, stop]);

  const toggle = useCallback(() => (timerRef.current || playing ? stop() : start()), [playing, start, stop]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Space") return;
      const tag = (e.target as HTMLElement).tagName;
      if (tag === "INPUT" && (e.target as HTMLInputElement).type !== "checkbox") return;
      e.preventDefault(); toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);

  useEffect(() => stop, [stop]);

  // Every sample fetched: decode them so the first hit is instant, then hide the loader.
  // Audio never starts on its own — the user starts it with space (or PLAY).
  useEffect(() => {
    if (startedRef.current || loadErr || loaded < SAMPLE_COUNT) return;
    startedRef.current = true;
    setDecoding(true);
    const { ctx } = audio(false);
    loadSamples(ctx)
      .then(() => { setDecoding(false); setReady(true); })
      .catch((e: Error) => { setDecoding(false); setLoadErr(e.message); });
  }, [loaded, loadErr]);

  const toggleCell = (note: number, i: number, remove: boolean) => {
    setSong((s) => {
      const row = [...(s.grid[note] ?? [])];
      row[i] = remove ? 0 : nextDynamic(row[i] ?? 0);
      const nv = row[i] ?? 0; if (nv) { const { ctx, out } = audio(); playNote(ctx, out, note, ctx.currentTime, nv); }
      return { ...s, grid: { ...s.grid, [note]: row } };
    });
  };

  const onImport = async (f: File) => {
    try {
      const buf = await f.arrayBuffer();
      let s: Song;
      if (f.name.toLowerCase().endsWith(".json") || f.name.toLowerCase().endsWith(".gmdrum")) {
        const j = JSON.parse(new TextDecoder().decode(buf)) as Song;
        s = resize({ ...j, grid: { ...emptyGrid(stepsPerBar(j.num, j.den, j.res) * j.bars), ...j.grid } }, j.num, j.den, j.bars);
      } else s = importMidi(buf);
      for (const k in s.grid) s.grid[k] = s.grid[k]!.map(quantizeVel);
      stop(); setSong(s); setMsg(`Importato: ${f.name}`);
    } catch (e) { setMsg(`Errore: ${(e as Error).message}`); }
  };

  if (!ready) {
    const pct = Math.round((loaded / SAMPLE_COUNT) * 100);
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-5 px-4">
        <h1 className="text-3xl font-bold tracking-tight">GM<span className="text-primary">·</span>DRUM</h1>
        <p className="label">{loadErr ? `Errore: ${loadErr}` : decoding ? "Preparazione dei suoni…" : `Caricamento campioni ${loaded}/${SAMPLE_COUNT}`}</p>
        <div className="h-2 w-72 overflow-hidden rounded bg-pad">
          <div className="h-full bg-primary transition-all" style={{ width: `${pct}%` }} />
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto min-h-screen max-w-[1400px] px-4 py-6">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">GM<span className="text-primary">·</span>DRUM</h1>
          <p className="label mt-1">General MIDI · canale 10 · spazio = start/stop · click: mf → f → p → vuoto · tasto destro = cancella</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className="btn" onClick={() => fileRef.current?.click()}>Importa .mid / .gmdrum</button>
          <button className="btn" onClick={() => download(exportMidi(song) as BlobPart, "pattern.mid", "audio/midi")}>Esporta .mid</button>
          <button className="btn" onClick={() => download(JSON.stringify(song), "pattern.gmdrum", "application/json")}>Esporta .gmdrum</button>
          <input ref={fileRef} type="file" accept=".mid,.midi,.gmdrum,.json" className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) void onImport(f); e.target.value = ""; }} />
        </div>
      </header>

      <section className="mb-4 flex flex-wrap items-end gap-5 rounded-lg border border-border bg-card p-4">
        <button className={playing ? "btn-primary bg-accent text-accent-foreground" : "btn-primary"} onClick={toggle}>
          {playing ? "■ STOP" : "▶ PLAY"}
        </button>
        {!playing && (
          <span className={`self-center rounded-full border border-primary px-3 py-1 text-xs font-semibold text-primary${everPlayed ? "" : " animate-pulse"}`}>
            {everPlayed ? "Premi SPAZIO o PLAY per ripartire" : "Premi SPAZIO per iniziare"}
          </span>
        )}
        <label className="flex flex-col gap-1"><span className="label">BPM</span>
          <input type="number" min={30} max={300} className="ctl w-20" value={song.bpm}
            onChange={(e) => setSong({ ...song, bpm: Math.min(300, Math.max(30, Number(e.target.value) || 120)) })} />
        </label>
        <input type="range" min={30} max={300} value={song.bpm} className="w-32 accent-primary"
          onChange={(e) => setSong({ ...song, bpm: Number(e.target.value) })} />
        <label className="flex flex-col gap-1"><span className="label">Tempo</span>
          <div className="flex items-center gap-1">
            <select className="ctl" value={song.num} onChange={(e) => setSong(resize(song, Number(e.target.value), song.den, song.bars))}>
              {Array.from({ length: 15 }, (_, i) => i + 1).map((n) => <option key={n}>{n}</option>)}
            </select>
            <span>/</span>
            <select className="ctl" value={song.den} onChange={(e) => setSong(resize(song, song.num, Number(e.target.value), song.bars))}>
              {[2, 4, 8, 16].map((n) => <option key={n}>{n}</option>)}
            </select>
          </div>
        </label>
        <label className="flex flex-col gap-1"><span className="label">Griglia</span>
          <select className="ctl" value={song.res ?? 16} onChange={(e) => setSong(changeRes(song, Number(e.target.value)))}>
            {RESOLUTIONS.map((r) => <option key={r.res} value={r.res}>{r.label}</option>)}
          </select>
        </label>
        <div className="flex flex-col gap-1"><span className="label">Battute: {song.bars}</span>
          <div className="flex gap-1">
            <button className="btn" onClick={() => song.bars > 1 && setSong(resize(song, song.num, song.den, song.bars - 1))}>−</button>
            <button className="btn" onClick={() => setSong(resize(song, song.num, song.den, song.bars + 1))}>+</button>
            <button className="btn" title="Duplica l'ultima battuta" onClick={() => {
              const s = resize(song, song.num, song.den, song.bars + 1);
              for (const k in s.grid) for (let i = 0; i < spb; i++) s.grid[k]![song.bars * spb + i] = song.grid[k]?.[(song.bars - 1) * spb + i] ?? 0;
              setSong(s);
            }}>Duplica</button>
          </div>
        </div>
        <div className="flex flex-col gap-1"><span className="label">Modo</span>
          <div className="flex gap-1">
            <button className={loop ? "btn border-primary text-primary" : "btn"} onClick={() => setLoop(true)}>Loop</button>
            <button className={!loop ? "btn border-primary text-primary" : "btn"} onClick={() => setLoop(false)}>One-shot</button>
          </div>
        </div>
        <div className="flex flex-col gap-1"><span className="label">Count-in</span>
          <div className="flex items-center gap-2">
            <input type="checkbox" className="h-4 w-4 accent-primary" checked={countIn} onChange={(e) => setCountIn(e.target.checked)} />
            <select className="ctl" disabled={!countIn} value={countSound} onChange={(e) => setCountSound(e.target.value as CountInSound)}>
              <option value="beep">Beep</option><option value="cowbell">Cowbell</option><option value="stick">Stick</option>
              <option value="hihat">Hi-hat</option><option value="tambourine">Tamburello</option>
            </select>
            {countBeat > 0 && <span className="font-mono text-2xl font-bold text-primary">{countBeat}</span>}
          </div>
        </div>
        <button className="btn ml-auto" onClick={() => { stop(); setSong({ ...song, grid: emptyGrid(total) }); }}>Svuota</button>
      </section>
      {msg && <p className="label mb-3 text-primary">{msg}</p>}

      <section className="overflow-x-auto rounded-lg border border-border bg-card p-3">
        <div className="min-w-max">
          <div className="mb-1 flex">
            <div className="w-36 shrink-0" />
            {Array.from({ length: song.bars }, (_, b) => (
              <div key={b} className="label mr-3 text-left" style={{ width: spb * 30 - 2 }}>Battuta {b + 1}</div>
            ))}
          </div>
          {INSTRUMENTS.map((ins) => (
            <div key={ins.note} className="flex items-center py-[2px]">
              <button className="flex w-36 shrink-0 items-baseline gap-2 pr-2 text-left hover:text-primary"
                onClick={() => { const { ctx, out } = audio(); playNote(ctx, out, ins.note, ctx.currentTime, 110); }} title={ins.name}>
                <span className="font-mono text-[10px] text-muted-foreground">{ins.note}</span>
                <span className="text-xs font-semibold">{ins.name}</span>
              </button>
              {(song.grid[ins.note] ?? []).map((v, i) => {
                const beatStart = i % sBeat === 0;
                const barEnd = (i + 1) % spb === 0;
                const alt = Math.floor((i % spb) / sBeat) % 2 === 1;
                return (
                  <button key={i} onClick={() => toggleCell(ins.note, i, false)}
                    onContextMenu={(e) => { e.preventDefault(); toggleCell(ins.note, i, true); }}
                    className={[
                      "h-7 w-[26px] rounded-sm transition-colors",
                      barEnd ? "mr-3" : "mr-1",
                      v ? (v > 108 ? "bg-pad-accent" : "bg-pad-on") : alt ? "bg-pad-alt" : "bg-pad",
                      step === i ? "ring-2 ring-playhead" : "",
                      beatStart && !v ? "opacity-100" : "",
                    ].join(" ")}
                    style={v ? { opacity: v <= 70 ? 0.4 : v <= 108 ? 0.75 : 1 } : undefined}
                    aria-label={`${ins.name} step ${i + 1}`}
                  >{v ? <span className="text-[9px] font-bold text-background">{v <= 70 ? "p" : v <= 108 ? "mf" : "f"}</span> : null}</button>
                );
              })}
            </div>
          ))}
        </div>
      </section>
    </main>
  );
}
