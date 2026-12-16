// Loaded into a recorded run's Node processes (`cockpit run --record` puts it in NODE_OPTIONS), it paces any
// Playwright run for a person to follow on the video, with nothing added to the project: a cursor glides to each
// target, the target is outlined before the action, short text is typed key by key and each step holds a moment.
// The browser is made headed, so it shows on the recorded screen whatever the project's config says, and drawn at
// twice the pixels when that fits the screen (RECORD_SCREEN), so the video is sharp. RECORD_PACE scales the pauses
// (2 is twice as slow), RECORD_PACE=0 leaves the run as it is, and RECORD_HIDPI=0 keeps the project's pixel density.
"use strict";
const Module = require("node:module");

const pace = process.env.RECORD_PACE === undefined ? 1 : Number(process.env.RECORD_PACE);
if (pace > 0) hook();

function hook() {
  const ms = (n) => Math.round(n * pace);
  const [screenW, screenH] = (process.env.RECORD_SCREEN ?? "").split("x").map(Number);
  // twice the pixels for a context that didn't choose its own, when the window would still fit the screen with
  // the browser's own bars (about 200px at that size)
  const sharp = (o = {}) => {
    if (process.env.RECORD_HIDPI === "0" || !screenW || o.deviceScaleFactor !== undefined || o.isMobile || o.viewport === null) return o;
    const v = o.viewport ?? { width: 1280, height: 720 };
    return v.width * 2 <= screenW - 40 && v.height * 2 + 200 <= screenH ? { ...o, deviceScaleFactor: 2 } : o;
  };
  const headed = (o = {}) => (process.env.RECORDING ? { ...o, headless: false } : o);
  const timing = { glide: ms(450), aim: ms(350), after: ms(650), afterNav: ms(1200), typeDelay: ms(55) };

  // runs in the page: a dot that follows the mouse, shrinks on a press and leaves a ring where it clicked
  const cursor = () => {
    const install = () => {
      if (document.getElementById("__rec-cursor")) return;
      const style = document.createElement("style");
      style.textContent = `
        #__rec-cursor { position: fixed; left: -40px; top: -40px; width: 22px; height: 22px; margin: -11px 0 0 -11px;
          border-radius: 50%; background: rgba(255, 64, 64, .35); border: 2px solid rgba(220, 30, 30, .9);
          pointer-events: none; z-index: 2147483647; transition: transform .12s ease-out; }
        #__rec-cursor.down { transform: scale(.7); background: rgba(255, 64, 64, .6); }
        .__rec-ripple { position: fixed; width: 44px; height: 44px; margin: -22px 0 0 -22px; border-radius: 50%;
          border: 3px solid rgba(220, 30, 30, .8); pointer-events: none; z-index: 2147483646;
          animation: __rec-ripple .6s ease-out forwards; }
        @keyframes __rec-ripple { from { transform: scale(.3); opacity: 1 } to { transform: scale(1.6); opacity: 0 } }
        [data-rec-target] { outline: 3px solid rgba(220, 30, 30, .85) !important; outline-offset: 2px !important; }`;
      document.documentElement.appendChild(style);
      const dot = document.createElement("div");
      dot.id = "__rec-cursor";
      document.documentElement.appendChild(dot);
      const at = (e) => {
        dot.style.left = `${e.clientX}px`;
        dot.style.top = `${e.clientY}px`;
      };
      document.addEventListener("mousemove", at, true);
      document.addEventListener(
        "mousedown",
        (e) => {
          at(e);
          dot.classList.add("down");
          const ring = document.createElement("div");
          ring.className = "__rec-ripple";
          ring.style.left = `${e.clientX}px`;
          ring.style.top = `${e.clientY}px`;
          document.documentElement.appendChild(ring);
          setTimeout(() => ring.remove(), 700);
        },
        true,
      );
      document.addEventListener("mouseup", () => dot.classList.remove("down"), true);
    };
    if (document.documentElement) install();
    else document.addEventListener("DOMContentLoaded", install);
  };

  const last = new WeakMap();
  const wait = (page, n) => (n > 0 ? page.waitForTimeout(n) : undefined);

  const glide = async (locator) => {
    const page = locator.page();
    await locator.scrollIntoViewIfNeeded({ timeout: 3000 });
    const box = await locator.boundingBox({ timeout: 3000 });
    if (!box) return;
    const to = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const from = last.get(page) ?? { x: to.x - 120, y: to.y + 80 };
    const frames = Math.max(8, Math.round(timing.glide / 16));
    for (let i = 1; i <= frames; i++) {
      const t = i / frames;
      const ease = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      await page.mouse.move(from.x + (to.x - from.x) * ease, from.y + (to.y - from.y) * ease);
      await page.waitForTimeout(16);
    }
    last.set(page, to);
  };
  const mark = (locator, on) => locator.evaluate((el, flag) => (flag ? el.setAttribute("data-rec-target", "") : el.removeAttribute("data-rec-target")), on, { timeout: 1000 }).catch(() => undefined);
  const aim = async (locator) => {
    try {
      // a page whose document was replaced without a navigation (setContent, document.write) lost it
      await locator.page().evaluate(cursor).catch(() => {});
      await glide(locator);
      await mark(locator, true);
      await wait(locator.page(), timing.aim);
    } catch {
      // not on screen yet: the real action waits for it as it always does
    }
  };

  // Every locator action, once for the whole process: Locator is one class, reached from any page's locator
  let locatorsDone = false;
  const paceLocators = (proto) => {
    if (locatorsDone) return;
    locatorsDone = true;
    for (const name of ["click", "dblclick", "tap", "check", "uncheck", "setChecked", "selectOption", "hover"]) {
      const fn = proto[name];
      if (typeof fn !== "function") continue;
      proto[name] = async function (...args) {
        if (args.at(-1)?.trial) return fn.apply(this, args);
        await aim(this);
        const out = await fn.apply(this, args);
        await mark(this, false);
        await wait(this.page(), timing.after);
        return out;
      };
    }
    const fill = proto.fill;
    proto.fill = async function (...args) {
      const [value] = args;
      await aim(this);
      if (typeof value !== "string" || !value || value.length > 60) await fill.apply(this, args);
      else {
        await fill.call(this, "");
        await this.pressSequentially(value, { delay: timing.typeDelay });
        if ((await this.inputValue().catch(() => value)) !== value) await fill.apply(this, args);
      }
      await mark(this, false);
      await wait(this.page(), timing.after);
    };
    const press = proto.press;
    proto.press = async function (...args) {
      const out = await press.apply(this, args);
      await wait(this.page(), timing.after);
      return out;
    };
  };

  const pages = new WeakSet();
  const pacePage = (page) => {
    if (pages.has(page)) return;
    pages.add(page);
    void page.addInitScript(cursor).catch(() => {});
    void page.evaluate(cursor).catch(() => {});
    paceLocators(Object.getPrototypeOf(page.locator("body")));
    const goto = page.goto.bind(page);
    page.goto = async (...args) => {
      const res = await goto(...args);
      await wait(page, timing.afterNav);
      return res;
    };
  };
  const paceContext = (context) => {
    if (!context || typeof context.on !== "function" || context.__recPaced) return context;
    context.__recPaced = true;
    context.on("page", pacePage);
    for (const p of context.pages()) pacePage(p);
    return context;
  };
  // a browser's new contexts, through its class, the first time one is seen
  const paceBrowser = (browser) => {
    const proto = browser && Object.getPrototypeOf(browser);
    if (!proto || proto.__recPaced || typeof proto.newContext !== "function") return browser;
    proto.__recPaced = true;
    const newContext = proto.newContext;
    proto.newContext = async function (o, ...rest) {
      return paceContext(await newContext.call(this, sharp(o), ...rest));
    };
    return browser;
  };
  // Chromium, Firefox and WebKit share BrowserType: launching or connecting hands over the browser, and a
  // persistent launch hands over its context
  const paceTypes = (pw) => {
    const type = pw?.chromium && Object.getPrototypeOf(pw.chromium);
    if (!type || type.__recPaced) return;
    type.__recPaced = true;
    const launch = type.launch;
    if (typeof launch === "function") type.launch = async function (o, ...rest) {
      return paceBrowser(await launch.call(this, headed(o), ...rest));
    };
    for (const name of ["connect", "connectOverCDP"]) {
      const fn = type[name];
      if (typeof fn === "function") type[name] = async function (...args) {
        return paceBrowser(await fn.apply(this, args));
      };
    }
    const persistent = type.launchPersistentContext;
    if (typeof persistent === "function") type.launchPersistentContext = async function (dir, o, ...rest) {
      return paceContext(await persistent.call(this, dir, sharp(headed(o)), ...rest));
    };
  };

  const load = Module._load;
  Module._load = function (request, ...rest) {
    const out = load.call(this, request, ...rest);
    if (request === "playwright-core" || request === "playwright") {
      try {
        paceTypes(out);
      } catch {
        // a Playwright this doesn't know: the run goes on unpaced
      }
    }
    return out;
  };
}
