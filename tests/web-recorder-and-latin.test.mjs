import test, { describe } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { validateWebPlan, resolvePlaywright, recordWeb } from "../src/helpers/web-recorder.mjs";
import { getGlyphMask, measureText } from "../src/compositor/font.mjs";
import { executeTool } from "../src/mcp/server.mjs";

const plan = (steps, extra = {}) => ({ url: "http://localhost:1/", steps, ...extra });

describe("validateWebPlan", () => {
  test("accepts every supported action", () => {
    assert.doesNotThrow(() =>
      validateWebPlan(
        plan(
          [
            { action: "goto", url: "http://localhost:1/x", wait_until: "load" },
            { action: "click", selector: "#a" },
            { action: "hover", selector: "#a" },
            { action: "type", selector: "#a", text: "hola", delay_ms: 50 },
            { action: "press", key: "Enter" },
            { action: "wait", ms: 300 },
            { action: "wait_for", selector: "#b", state: "visible", timeout_ms: 2000 },
            { action: "scroll", y: -400 },
            { action: "screenshot", path: "shot.png" },
          ],
          { viewport: { width: 1280, height: 800 }, init_script: "window.x = 1" }
        )
      )
    );
  });

  test("rejects bad plans with a precise message", () => {
    assert.throws(() => validateWebPlan(null), /JSON object/);
    assert.throws(() => validateWebPlan({ url: "file:///etc/passwd", steps: [{ action: "wait", ms: 1 }] }), /http\(s\) URL/);
    assert.throws(() => validateWebPlan(plan([])), /non-empty array/);
    assert.throws(() => validateWebPlan(plan([{ action: "teleport" }])), /steps\[0\]\.action must be one of/);
    assert.throws(() => validateWebPlan(plan([{ action: "click" }])), /requires "selector"/);
    assert.throws(() => validateWebPlan(plan([{ action: "click", selector: "#a", force: true }])), /unknown key "force"/);
    assert.throws(() => validateWebPlan(plan([{ action: "wait", ms: 999_999 }])), /steps\[0\]\.ms/);
    assert.throws(() => validateWebPlan(plan([{ action: "wait", ms: 1 }], { viewport: { width: 10, height: 800 } })), /viewport\.width/);
    assert.throws(() => validateWebPlan(plan([{ action: "wait", ms: 1 }], { extra: 1 })), /unknown key "extra"/);
  });

  test("MCP capture_record_web enforces .webm output and required plan_path", async () => {
    await assert.rejects(() => executeTool("capture_record_web", { output: "/tmp/x.webm" }), /plan_path/);
    await assert.rejects(
      () => executeTool("capture_record_web", { plan_path: "/tmp/plan.json", output: "/tmp/x.mp4" }),
      /webm/i
    );
  });
});

describe("Latin glyph coverage", () => {
  const tofu = getGlyphMask("□", 32);
  for (const ch of "áéíóúñüçÁÉÍÓÚÑÜÇàèìòùâêîôûãõ¿¡") {
    test(`renders ${ch} as a real glyph`, () => {
      const mask = getGlyphMask(ch, 32);
      assert.ok(!Buffer.from(mask.alpha).equals(Buffer.from(tofu.alpha)));
    });
  }

  test("decomposed (NFD) input measures the same as composed (NFC)", () => {
    assert.equal(measureText("resume\u0301", 32).width, measureText("resum\u00e9", 32).width);
  });
});

let playwrightAvailable = true;
try {
  await resolvePlaywright();
} catch {
  playwrightAvailable = false;
}

describe("recordWeb end-to-end", { skip: !playwrightAvailable && "Playwright not installed" }, () => {
  test("records a local page from a plan into WebM + recording.json", async () => {
    const html = `<!doctype html><html><body style="font:20px sans-serif;padding:40px">
      <input id="who" placeholder="Name"><button id="go">Go</button><p id="out"></p>
      <script>document.getElementById('go').onclick=()=>{document.getElementById('out').textContent='Hello '+document.getElementById('who').value}</script></body></html>`;
    const server = http.createServer((_req, res) => res.end(html)).listen(0);
    const port = server.address().port;
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "open-capture-web-test-"));
    try {
      const planPath = path.join(dir, "plan.json");
      await fs.writeFile(
        planPath,
        JSON.stringify({
          url: `http://127.0.0.1:${port}/`,
          viewport: { width: 640, height: 360 },
          steps: [
            { action: "type", selector: "#who", text: "Ana", delay_ms: 30 },
            { action: "click", selector: "#go" },
            { action: "wait_for", selector: "#out:has-text('Hello Ana')" },
            { action: "screenshot", path: "final.png" },
          ],
        })
      );
      const result = await recordWeb(planPath, path.join(dir, "demo.webm"), { fps: 15 });
      assert.equal(result.steps, 4);
      const stat = await fs.stat(path.join(dir, "demo.webm"));
      assert.ok(stat.size > 0);
      const meta = JSON.parse(await fs.readFile(path.join(dir, "demo.json"), "utf8"));
      assert.equal(meta.recording.dimensions.width, 640);
      assert.ok(meta.recording.events.some((e) => e.type === "click"));
      await fs.access(path.join(dir, "final.png"));
    } finally {
      server.close();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test("fails loudly on a missing selector", async () => {
    const server = http.createServer((_req, res) => res.end("<html><body>x</body></html>")).listen(0);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "open-capture-web-test-"));
    try {
      await assert.rejects(
        () =>
          recordWeb(
            { url: `http://127.0.0.1:${server.address().port}/`, steps: [{ action: "wait_for", selector: "#nope", timeout_ms: 500 }] },
            path.join(dir, "demo.webm")
          ),
        /steps\[0\] \(wait_for\)/
      );
    } finally {
      server.close();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("OPEN_CAPTURE_ABSOLUTE_PATHS", () => {
  test("rejects relative path arguments with a retry hint, accepts absolute ones", async () => {
    const previous = process.env.OPEN_CAPTURE_ABSOLUTE_PATHS;
    process.env.OPEN_CAPTURE_ABSOLUTE_PATHS = "1";
    try {
      await assert.rejects(
        () => executeTool("capture_inspect_video", { path: "demo.webm" }),
        /'path' must be an absolute path/
      );
      await assert.rejects(
        () => executeTool("capture_inspect_video", { path: path.join(os.tmpdir(), "missing-open-capture.webm") }),
        (err) => !/absolute path/.test(err.message)
      );
    } finally {
      if (previous === undefined) delete process.env.OPEN_CAPTURE_ABSOLUTE_PATHS;
      else process.env.OPEN_CAPTURE_ABSOLUTE_PATHS = previous;
    }
  });
});
