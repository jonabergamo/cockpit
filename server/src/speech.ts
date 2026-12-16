// Text to speech on this machine with Piper, a small neural voice that runs offline: the pilot's answers read out
// loud. It lives in its own Python environment (~/.local/share/cockpit-piper) with its voices in voices/; without it
// the browser's own voice is used instead.
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "./util.ts";

const dir = () => (process.env.COCKPIT_PIPER_DIR ?? "~/.local/share/cockpit-piper").replace(/^~/, homedir());
const python = () => join(dir(), "bin", "python");
// the voice: COCKPIT_PIPER_VOICE by name, or the first one there, Brazilian Portuguese first
function voice() {
  const v = join(dir(), "voices");
  if (!existsSync(v)) return undefined;
  const all = readdirSync(v).filter((f) => f.endsWith(".onnx"));
  const want = process.env.COCKPIT_PIPER_VOICE;
  const pick = (want && all.find((f) => f.startsWith(want))) ?? all.find((f) => f.startsWith("pt_BR")) ?? all[0];
  return pick && join(v, pick);
}

export const voiceReady = () => existsSync(python()) && !!voice();

// the text as a WAV, or undefined when there's no local voice
export async function speak(text: string): Promise<Buffer | undefined> {
  const model = voice();
  if (!existsSync(python()) || !model) return undefined;
  const out = join(tmpdir(), `cockpit-say-${randomUUID()}.wav`);
  try {
    await run(python(), ["-m", "piper", "-m", model, "-f", out, "--length-scale", "0.95"], { input: text.replace(/\s+/g, " "), timeout: 60_000 });
    return readFileSync(out);
  } finally {
    rmSync(out, { force: true });
  }
}
