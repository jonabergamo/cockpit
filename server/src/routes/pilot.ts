import { Hono } from "hono";
import { dictate } from "../dictate.ts";
import { hear, openPilot, pilotState, say } from "../pilot.ts";
import { speak, voiceReady } from "../speech.ts";
import { holdGpuForVoice } from "../quick.ts";

// the microphone the browser last listened with, for finding out why it hears nothing
let micInUse: string | undefined;
const fail = (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) });

// The pilot you talk to: its state and log, opening it, what you said (as text, or as audio for Whisper), what it
// says back, and that said out loud by a local voice
export const pilotRoutes = new Hono()
  .get("/", (c) => c.json({ ...pilotState(), voice: voiceReady(), mic: micInUse }))
  .post("/open", (c) => {
    try {
      return c.json(openPilot());
    } catch (e) {
      return c.json(fail(e), 400);
    }
  })
  // the microphone is on (said again every minute while it stays on) or off
  .post("/listening", async (c) => {
    const { on, device } = await c.req.json<{ on?: boolean; device?: string }>().catch(() => ({}) as { on?: boolean; device?: string });
    holdGpuForVoice(!!on);
    if (on) micInUse = device?.slice(0, 120);
    return c.json({ ok: true });
  })
  .post("/hear", async (c) => {
    const b = await c.req.json<{ text?: string; data?: string; type?: string }>().catch(() => ({}) as { text?: string; data?: string; type?: string });
    try {
      let text = b.text ?? "";
      if (!text && b.data) {
        if (b.data.length > 20_000_000) return c.json({ error: "That was too long" }, 413);
        text = (await dictate(b.data, b.type)).text;
      }
      // Whisper hears "obrigado" or "legendas" in silence and noise: those say nothing to the pilot
      if (!text.trim() || /^(\W*|obrigad[oa]\W*|legendas? .*|thank you\W*|you\W*)$/i.test(text.trim())) return c.json({ text: "" });
      await hear(text);
      return c.json({ text });
    } catch (e) {
      return c.json(fail(e), 500);
    }
  })
  .post("/say", async (c) => {
    const { text } = await c.req.json<{ text?: string }>().catch(() => ({}) as { text?: string });
    if (!text?.trim()) return c.json({ error: "say something" }, 400);
    return c.json(say(text));
  })
  .post("/speech", async (c) => {
    const { text } = await c.req.json<{ text?: string }>().catch(() => ({}) as { text?: string });
    if (!text?.trim()) return c.json({ error: "nothing to say" }, 400);
    try {
      const wav = await speak(text.slice(0, 2000));
      if (!wav) return c.json({ error: "no local voice" }, 501);
      return new Response(new Uint8Array(wav), { headers: { "content-type": "audio/wav", "cache-control": "no-store" } });
    } catch (e) {
      return c.json(fail(e), 500);
    }
  });
