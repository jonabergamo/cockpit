import { useSyncExternalStore } from "react";
import { api } from "./api";
import { listen } from "./live";

// Talking to the pilot with one microphone. While it's on, the microphone stays open: each thing you say is cut at
// the pause after it, sent to the hub's Whisper and typed into the pilot. What the pilot says back shows here and,
// with its voice on, is read out loud (the hub's local Piper voice, or the browser's own); the microphone stops
// listening while it talks, so it doesn't hear itself.
export type PilotLine = { at: number; who: "you" | "pilot" | "cockpit"; text: string };
export type PilotState = {
  mic: "off" | "starting" | "listening" | "hearing" | "sending" | "error";
  thinking: boolean;
  speaking: boolean;
  voice: boolean;
  level: number;
  error?: string;
  // what the last thing said came to, when it came to nothing
  missed?: string;
  // the microphone in use, by its name
  device?: string;
  lines: PilotLine[];
  running: boolean;
};

let now: PilotState = { mic: "off", thinking: false, speaking: false, voice: localStorage.getItem("pilot.voice") === "1", level: 0, lines: [], running: false };
const subs = new Set<() => void>();
const set = (p: Partial<PilotState>) => {
  now = { ...now, ...p };
  subs.forEach((s) => s());
};
export const usePilot = () =>
  useSyncExternalStore(
    (l) => (subs.add(l), () => void subs.delete(l)),
    () => now,
  );

// what's on the hub, once, then each new line as it comes
let loaded = false;
export function loadPilot() {
  if (loaded) return;
  loaded = true;
  api
    .get<{ running: boolean; lines: PilotLine[] }>("/pilot")
    .then((s) => set({ running: s.running, lines: s.lines }))
    .catch(() => {});
  listen((ev) => {
    if (ev.type !== "pilot") return;
    set({ lines: [...now.lines, ev.line].slice(-100), running: true, ...(ev.line.who === "pilot" ? { thinking: false } : {}) });
    if (ev.line.who === "pilot" && now.voice) void speakOut(ev.line.text);
  });
}

export function setVoice(on: boolean) {
  localStorage.setItem("pilot.voice", on ? "1" : "0");
  set({ voice: on });
  if (!on) stopSpeaking();
}

// ---- speaking ----
const queue: string[] = [];
let audio: HTMLAudioElement | undefined;
let talking = false;
function stopSpeaking() {
  queue.length = 0;
  audio?.pause();
  speechSynthesis?.cancel();
  talking = false;
  set({ speaking: false });
}
async function speakOut(text: string) {
  queue.push(text);
  if (talking) return;
  talking = true;
  set({ speaking: true });
  while (queue.length) {
    const t = queue.shift()!;
    await sayOne(t).catch(() => {});
  }
  talking = false;
  set({ speaking: false });
}
async function sayOne(text: string) {
  const res = await fetch("/api/pilot/speech", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
  if (res.ok) {
    const url = URL.createObjectURL(await res.blob());
    try {
      await new Promise<void>((done) => {
        audio = new Audio(url);
        audio.onended = () => done();
        audio.onerror = () => done();
        audio.onpause = () => done();
        void audio.play().catch(() => done());
      });
    } finally {
      URL.revokeObjectURL(url);
    }
    return;
  }
  // the browser's own voice, in the language the page is in
  if (!("speechSynthesis" in window)) return;
  await new Promise<void>((done) => {
    const u = new SpeechSynthesisUtterance(text);
    const lang = /[ãõçáéíóúâêô]/i.test(text) || /\b(o|a|que|não|para|com)\b/i.test(text) ? "pt-BR" : "en-US";
    u.lang = lang;
    u.voice = speechSynthesis.getVoices().find((v) => v.lang === lang) ?? null;
    u.onend = () => done();
    u.onerror = () => done();
    speechSynthesis.speak(u);
  });
}

// ---- listening ----
const toBase64 = (b: Blob) =>
  new Promise<string>((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = () => no(r.error);
    r.readAsDataURL(b);
  });

let stream: MediaStream | undefined;
let ctx: AudioContext | undefined;
let rec: MediaRecorder | undefined;
let chunks: Blob[] = [];
let tick: ReturnType<typeof setInterval> | undefined;
let thinkingTimer: ReturnType<typeof setTimeout> | undefined;
let heartbeat: ReturnType<typeof setInterval> | undefined;

// a pause this long ends what you're saying; shorter sounds than MIN are noise
const END_MS = 1100;
const MIN_MS = 350;
const MAX_MS = 60_000;

function newRecorder() {
  chunks = [];
  rec = new MediaRecorder(stream!);
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  rec.start(250);
}

// what was recorded since the last cut, sent when there was speech in it
function cut(spoke: boolean) {
  const r = rec;
  if (!r) return;
  r.onstop = async () => {
    const blob = new Blob(chunks, { type: r.mimeType || "audio/webm" });
    if (now.mic !== "off" && stream) newRecorder();
    if (!spoke || blob.size < 2000) return;
    set({ mic: now.mic === "off" ? "off" : "sending" });
    try {
      const { text } = await api.post<{ text: string }>("/pilot/hear", { data: await toBase64(blob), type: blob.type });
      set({ missed: text ? undefined : "Heard something, but no words in it" });
      if (text) {
        clearTimeout(thinkingTimer);
        set({ thinking: true });
        thinkingTimer = setTimeout(() => set({ thinking: false }), 90_000);
      }
      if (now.mic !== "off") set({ mic: "listening", error: undefined });
    } catch (e) {
      set({ mic: now.mic === "off" ? "off" : "listening", error: e instanceof Error ? e.message : String(e) });
    }
  };
  r.stop();
}

export async function startPilot() {
  if (now.mic !== "off" && now.mic !== "error") return;
  set({ mic: "starting", error: undefined });
  try {
    if (!now.running) await api.post("/pilot/open");
    set({ running: true });
    const id = localStorage.getItem("pilot.mic") || undefined;
    const want = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    stream = await navigator.mediaDevices.getUserMedia({ audio: id ? { ...want, deviceId: { exact: id } } : want }).catch(() => navigator.mediaDevices.getUserMedia({ audio: want }));
    set({ device: stream.getAudioTracks()[0]?.label || "the default microphone" });
  } catch (e) {
    set({ mic: "error", error: e instanceof Error ? e.message : String(e) });
    return;
  }
  ctx = new AudioContext();
  const an = ctx.createAnalyser();
  an.fftSize = 1024;
  ctx.createMediaStreamSource(stream).connect(an);
  const buf = new Float32Array(an.fftSize);
  newRecorder();
  set({ mic: "listening" });
  // the hub keeps the GPU free for Whisper while this stays on
  const hold = () => void api.post("/pilot/listening", { on: true, device: now.device }).catch(() => {});
  hold();
  heartbeat = setInterval(hold, 60_000);
  // the room's own noise, learned as it goes, sets how loud speech has to be
  let floor = 0.01;
  let loudSince = 0;
  let quietSince = 0;
  let speaking = false;
  let started = 0;
  tick = setInterval(() => {
    an.getFloatTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += v * v;
    const rms = Math.sqrt(sum / buf.length);
    const t = Date.now();
    set({ level: Math.min(1, rms * 8) });
    // while the pilot talks, nothing is heard, and what was recorded meanwhile is dropped
    if (now.speaking) {
      if (speaking || t - started > 2000) {
        speaking = false;
        started = t;
        cut(false);
      }
      loudSince = quietSince = 0;
      return;
    }
    const loud = rms > Math.max(0.01, floor * 2.5);
    if (!loud) floor = floor * 0.98 + rms * 0.02;
    if (!speaking) {
      if (loud) {
        loudSince ||= t;
        if (t - loudSince > 150) {
          speaking = true;
          started = loudSince;
          quietSince = 0;
          if (now.mic === "listening") set({ mic: "hearing" });
        }
      } else {
        loudSince = 0;
        // a recording of nothing but silence is started over every so often, so it stays short
        if (rec && t - started > 15_000) {
          started = t;
          cut(false);
        }
      }
      return;
    }
    if (loud) quietSince = 0;
    else quietSince ||= t;
    if ((quietSince && t - quietSince > END_MS) || t - started > MAX_MS) {
      speaking = false;
      loudSince = 0;
      const long = (quietSince || t) - started;
      started = t;
      quietSince = 0;
      if (now.mic === "hearing") set({ mic: "listening" });
      cut(long >= MIN_MS);
    }
  }, 50);
}

export function stopPilot() {
  clearInterval(tick);
  clearInterval(heartbeat);
  void api.post("/pilot/listening", { on: false }).catch(() => {});
  set({ mic: "off", level: 0 });
  try {
    rec?.state !== "inactive" && rec?.stop();
  } catch {}
  rec = undefined;
  stream?.getTracks().forEach((t) => t.stop());
  stream = undefined;
  void ctx?.close();
  ctx = undefined;
}

// typed instead of said
export async function tellPilot(text: string) {
  if (!text.trim()) return;
  if (!now.running) await api.post("/pilot/open");
  await api.post("/pilot/hear", { text });
  set({ running: true, thinking: true });
}

// the microphones there are, by name, once the page may know their names
export async function microphones() {
  const all = await navigator.mediaDevices.enumerateDevices();
  return all.filter((d) => d.kind === "audioinput" && d.deviceId !== "default" && d.deviceId !== "communications").map((d) => ({ id: d.deviceId, name: d.label || "Microphone" }));
}
export function pickMicrophone(id: string) {
  localStorage.setItem("pilot.mic", id);
  if (now.mic !== "off" && now.mic !== "error") {
    stopPilot();
    void startPilot();
  }
}
