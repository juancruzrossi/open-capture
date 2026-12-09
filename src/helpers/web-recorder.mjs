import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { startCapture } from "./cdp-recorder.mjs";

const execFileAsync = promisify(execFile);

const STEP_FIELDS = {
  goto: { required: ["url"], optional: ["wait_until"] },
  click: { required: ["selector"], optional: [] },
  hover: { required: ["selector"], optional: [] },
  type: { required: ["text"], optional: ["selector", "delay_ms"] },
  press: { required: ["key"], optional: [] },
  wait: { required: ["ms"], optional: [] },
  wait_for: { required: ["selector"], optional: ["state", "timeout_ms"] },
  scroll: { required: ["y"], optional: ["x"] },
  screenshot: { required: ["path"], optional: [] },
};
const PLAN_FIELDS = new Set(["url", "viewport", "steps", "init_script", "wait_until"]);
const WAIT_UNTIL = new Set(["load", "domcontentloaded", "networkidle", "commit"]);
const MAX_STEPS = 500;
const MAX_WAIT_MS = 120_000;

export function validateWebPlan(plan) {
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) {
    throw new Error("Web plan must be a JSON object.");
  }
  for (const key of Object.keys(plan)) {
    if (!PLAN_FIELDS.has(key)) throw new Error(`Web plan has unknown key "${key}".`);
  }
  if (typeof plan.url !== "string" || !/^https?:\/\//i.test(plan.url)) {
    throw new Error("Web plan 'url' must be an http(s) URL.");
  }
  if (plan.wait_until !== undefined && !WAIT_UNTIL.has(plan.wait_until)) {
    throw new Error(`Web plan 'wait_until' must be one of ${[...WAIT_UNTIL].join(", ")}.`);
  }
  if (plan.viewport !== undefined) {
    const { width, height } = plan.viewport ?? {};
    for (const [name, value] of [["width", width], ["height", height]]) {
      if (!Number.isInteger(value) || value < 200 || value > 3840) {
        throw new Error(`Web plan viewport.${name} must be an integer in [200, 3840].`);
      }
    }
  }
  if (plan.init_script !== undefined && typeof plan.init_script !== "string") {
    throw new Error("Web plan 'init_script' must be a string of JavaScript.");
  }
  if (!Array.isArray(plan.steps) || plan.steps.length === 0 || plan.steps.length > MAX_STEPS) {
    throw new Error(`Web plan 'steps' must be a non-empty array of at most ${MAX_STEPS} steps.`);
  }
  plan.steps.forEach((step, index) => {
    const where = `steps[${index}]`;
    if (!step || typeof step !== "object" || Array.isArray(step)) throw new Error(`${where} must be an object.`);
    const spec = STEP_FIELDS[step.action];
    if (!spec) throw new Error(`${where}.action must be one of ${Object.keys(STEP_FIELDS).join(", ")}.`);
    const allowed = new Set(["action", ...spec.required, ...spec.optional]);
    for (const key of Object.keys(step)) {
      if (!allowed.has(key)) throw new Error(`${where} (${step.action}) has unknown key "${key}".`);
    }
    for (const key of spec.required) {
      if (step[key] === undefined) throw new Error(`${where} (${step.action}) requires "${key}".`);
    }
    for (const key of ["ms", "delay_ms", "timeout_ms"]) {
      if (step[key] !== undefined && (!Number.isFinite(step[key]) || step[key] < 0 || step[key] > MAX_WAIT_MS)) {
        throw new Error(`${where}.${key} must be a number in [0, ${MAX_WAIT_MS}].`);
      }
    }
    for (const key of ["x", "y"]) {
      if (step[key] !== undefined && !Number.isFinite(step[key])) throw new Error(`${where}.${key} must be a finite number.`);
    }
    for (const key of ["selector", "text", "key", "path", "url"]) {
      if (step[key] !== undefined && (typeof step[key] !== "string" || step[key].length === 0)) {
        throw new Error(`${where}.${key} must be a non-empty string.`);
      }
    }
    if (step.wait_until !== undefined && !WAIT_UNTIL.has(step.wait_until)) {
      throw new Error(`${where}.wait_until must be one of ${[...WAIT_UNTIL].join(", ")}.`);
    }
  });
  return plan;
}

async function globalNodeModulesRoots() {
  const nodeBin = path.dirname(process.execPath);
  const roots = [path.resolve(nodeBin, "..", "lib", "node_modules"), path.join(nodeBin, "node_modules")];
  try {
    const { stdout } = await execFileAsync("npm", ["root", "-g"], {
      timeout: 15000,
      env: { ...process.env, PATH: [nodeBin, process.env.PATH].filter(Boolean).join(path.delimiter) },
    });
    if (stdout.trim()) roots.push(stdout.trim());
  } catch {}
  for (const dir of (process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    roots.push(path.resolve(dir, "..", "lib", "node_modules"));
  }
  const home = os.homedir();
  roots.push(
    "/opt/homebrew/lib/node_modules",
    "/usr/local/lib/node_modules",
    "/home/linuxbrew/.linuxbrew/lib/node_modules",
    path.join(home, ".npm-global", "lib", "node_modules"),
    path.join(home, ".volta", "tools", "shared", "node_modules")
  );
  const nvmVersions = path.join(process.env.NVM_DIR || path.join(home, ".nvm"), "versions", "node");
  try {
    for (const version of fs.readdirSync(nvmVersions)) roots.push(path.join(nvmVersions, version, "lib", "node_modules"));
  } catch {}
  return [...new Set(roots)].filter((root) => fs.existsSync(root));
}

export async function resolvePlaywright({ cwd = process.cwd() } = {}) {
  const anchors = [];
  if (process.env.OPEN_CAPTURE_PLAYWRIGHT) anchors.push(process.env.OPEN_CAPTURE_PLAYWRIGHT);
  anchors.push(path.join(cwd, "package.json"));
  for (const globalRoot of await globalNodeModulesRoots()) {
    anchors.push(path.join(globalRoot, "package.json"));
    anchors.push(path.join(globalRoot, "@playwright", "cli", "package.json"));
    anchors.push(path.join(globalRoot, "@playwright", "test", "package.json"));
  }
  for (const anchor of anchors) {
    const require = createRequire(anchor);
    for (const name of ["playwright", "playwright-core"]) {
      try {
        const mod = require(name);
        if (mod?.chromium) return mod;
      } catch {}
    }
  }
  throw new Error(
    "Playwright not found. Install it in the project (npm i -D playwright) or globally, or set OPEN_CAPTURE_PLAYWRIGHT to a file inside a folder that can resolve it."
  );
}

function newestMatch(dir, pattern, rel) {
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => pattern.test(name))
      .sort((a, b) => Number(b.split("-").pop()) - Number(a.split("-").pop()))
      .flatMap((name) => rel.map((r) => path.join(dir, name, r)))
      .find((candidate) => fs.existsSync(candidate));
  } catch {
    return undefined;
  }
}

export function resolveChromiumExecutable() {
  if (process.env.OPEN_CAPTURE_CHROMIUM) return process.env.OPEN_CAPTURE_CHROMIUM;
  const cache =
    process.env.PLAYWRIGHT_BROWSERS_PATH ||
    (process.platform === "darwin"
      ? path.join(os.homedir(), "Library", "Caches", "ms-playwright")
      : process.platform === "win32"
        ? path.join(os.homedir(), "AppData", "Local", "ms-playwright")
        : path.join(os.homedir(), ".cache", "ms-playwright"));
  const fromCache = newestMatch(cache, /^chromium-\d+$/, [
    "chrome-linux-arm64/chrome",
    "chrome-linux64/chrome",
    "chrome-linux/chrome",
    "chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium",
    "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
    "chrome-win/chrome.exe",
    "chrome-win64/chrome.exe",
  ]);
  if (fromCache) return fromCache;
  const system = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/opt/google/chrome/chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  ].find((candidate) => fs.existsSync(candidate));
  return system;
}

async function runStep(page, step, baseDir) {
  switch (step.action) {
    case "goto":
      await page.goto(step.url, { waitUntil: step.wait_until ?? "load" });
      return;
    case "click":
      await page.click(step.selector);
      return;
    case "hover":
      await page.hover(step.selector);
      return;
    case "type":
      if (step.selector) await page.click(step.selector);
      await page.keyboard.type(step.text, { delay: step.delay_ms ?? 60 });
      return;
    case "press":
      await page.keyboard.press(step.key);
      return;
    case "wait":
      await page.waitForTimeout(step.ms);
      return;
    case "wait_for":
      await page.waitForSelector(step.selector, { state: step.state ?? "visible", timeout: step.timeout_ms ?? 15000 });
      return;
    case "scroll":
      await page.mouse.wheel(step.x ?? 0, step.y);
      return;
    case "screenshot": {
      const out = path.resolve(baseDir, step.path);
      await fsp.mkdir(path.dirname(out), { recursive: true });
      await page.screenshot({ path: out });
      return;
    }
  }
}

export async function recordWeb(planInput, outputWebmPath, { fps = 30, keepFrames = false } = {}) {
  const planPath = typeof planInput === "string" ? path.resolve(planInput) : null;
  const plan = validateWebPlan(planPath ? JSON.parse(await fsp.readFile(planPath, "utf8")) : planInput);
  const baseDir = planPath ? path.dirname(planPath) : process.cwd();
  const output = path.resolve(outputWebmPath);
  if (path.extname(output).toLowerCase() !== ".webm") throw new Error("record-web output must be a .webm file.");

  const playwright = await resolvePlaywright();
  const executablePath = resolveChromiumExecutable();
  const framesDir = await fsp.mkdtemp(path.join(os.tmpdir(), "open-capture-web-"));
  const browser = await playwright.chromium.launch(executablePath ? { executablePath } : {});
  let manifestPath;
  const stepErrors = [];
  try {
    const page = await browser.newPage({ viewport: plan.viewport ?? { width: 1280, height: 800 } });
    if (plan.init_script) await page.addInitScript({ content: plan.init_script });
    await page.goto(plan.url, { waitUntil: plan.wait_until ?? "networkidle" });
    await page.waitForTimeout(500);
    const session = await startCapture(page, framesDir);
    await page.waitForTimeout(400);
    for (const [index, step] of plan.steps.entries()) {
      try {
        await runStep(page, step, baseDir);
      } catch (err) {
        stepErrors.push({ index, action: step.action, error: err.message });
        break;
      }
    }
    await page.waitForTimeout(600);
    ({ manifestPath } = await session.stop("record-web", stepErrors.length ? "failed" : "passed"));
  } finally {
    await browser.close();
  }
  if (stepErrors.length) {
    if (!keepFrames) await fsp.rm(framesDir, { recursive: true, force: true });
    throw new Error(`record-web stopped at steps[${stepErrors[0].index}] (${stepErrors[0].action}): ${stepErrors[0].error}`);
  }
  const { encodeCdpCapture } = await import("../media/render.mjs");
  const result = await encodeCdpCapture(manifestPath, output, { fps });
  if (!keepFrames) await fsp.rm(framesDir, { recursive: true, force: true });
  return { ...result, steps: plan.steps.length, chromium: executablePath ?? "playwright-bundled", frames_dir: keepFrames ? framesDir : null };
}
