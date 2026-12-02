/**
 * Code Mode end-to-end scenario (Phase 5). Drives the real app in Chromium:
 * Monaco + schema autocomplete, live preview, invalid code and recovery,
 * Creative Mode ↔ Code Mode sync and merges, stale-tab conflicts, the AI
 * assistant with API Hub fallback, sandboxed scripts (escape attempts, time and
 * size limits, CSP), history/rollback, crash recovery and tenant isolation.
 *
 * Needs: the local Supabase stack (`pnpm dlx supabase start`), the web app on
 * BASE_URL started with DIRECTOR_MOCK_PROVIDER=true, `psql`, and Playwright
 * with Chromium (`require("playwright")`). Run: `pnpm e2e:code-mode`.
 * It signs up throwaway users and adds a fake (invalid) OpenAI key on purpose
 * to exercise provider fallback; no real credentials are used.
 */
const { chromium } = require("playwright");
const { execSync } = require("child_process");
const base = process.env.BASE_URL ?? "http://localhost:3000";
const DB_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const psql = (sql) =>
  execSync(`psql ${DB_URL} -Atc "${sql.replace(/"/g, '\\"')}"`)
    .toString()
    .trim();
let failures = 0;
let lastCheck = "start";
const check = (name, cond, extra = "") => {
  lastCheck = name;
  console.log(`${cond ? "✓" : "✗"} ${name}${extra ? " — " + extra : ""}`);
  if (!cond) failures++;
};

async function signup(ctx, name) {
  const page = await ctx.newPage();
  await page.goto(base + "/signup");
  await page.fill("#fullName", name);
  const email = `${name.toLowerCase()}${Date.now()}@example.test`;
  await page.fill("#email", email);
  await page.fill("#password", "correct-horse-9");
  await page.click("button[type=submit]");
  await page.waitForURL("**/dashboard");
  return { page, email };
}

// The newest live editor of a kind (tab switches dispose and recreate editors).
const pick = (pattern) =>
  `window.monaco.editor.getEditors().filter((e) => ${pattern}.test(e.getModel()?.uri.path ?? "")).pop()`;
const JSON_EDITOR = pick("/\\.(composition|scene)\\.json$/");
const SCRIPT_EDITOR = pick("/\\.transform\\.js$/");

const editorHelpers = (page) => {
  const run = (editor, body, arg) =>
    page.evaluate(
      ({ editor, body, arg }) => new Function("arg", `const ed = ${editor}; ${body}`)(arg),
      {
        editor,
        body,
        arg,
      },
    );
  const replace =
    "ed.executeEdits('e2e', [{ range: ed.getModel().getFullModelRange(), text: arg }]);";
  return {
    get: () => run(JSON_EDITOR, "return ed.getValue();"),
    set: (text) => run(JSON_EDITOR, replace, text),
    edit: async (fn) => {
      const value = JSON.parse(await run(JSON_EDITOR, "return ed.getValue();"));
      const next = fn(value) ?? value;
      await run(JSON_EDITOR, replace, JSON.stringify(next, null, 2));
    },
    script: (code) => run(SCRIPT_EDITOR, replace, code),
  };
};

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  const { page, email } = await signup(ctx, "Coder");
  const errors = [];
  page.on("pageerror", (e) => errors.push(`[after: ${lastCheck}] ` + e.message.slice(0, 120)));
  page.on(
    "console",
    (m) =>
      m.type() === "error" &&
      !/Failed to load resource/.test(m.text()) &&
      errors.push(`[after: ${lastCheck}] ` + m.text().slice(0, 120)),
  );
  const ws = psql(
    `select m.workspace_id from public.workspace_members m join auth.users u on u.id = m.user_id where u.email = '${email}'`,
  );

  await page.goto(base + "/projects");
  await page.click('button:has-text("New project")');
  await page.fill("#project-name", "Code Mode test");
  await page.click('button:has-text("Create project")');
  await page.waitForURL(/projects\/[0-9a-f-]{36}$/);
  await page.click('button:has-text("New composition")');
  await page.fill("#composition-name", "Launch film");
  await page.click('button:has-text("Create composition")');
  await page.waitForURL(/compositions\/[0-9a-f-]{36}$/);
  const compUrl = page.url();
  const comp = compUrl.split("/").pop();
  const rev = () => +psql(`select revision from public.video_compositions where id='${comp}'`);
  const ed = editorHelpers(page);
  const drawer = page.locator('aside[aria-label="Code Mode"]');
  const status = drawer.locator('[aria-label="Validation"]');
  const notice = (re) =>
    drawer
      .locator("[role=status], [role=alert]")
      .filter({ hasText: re })
      .first()
      .waitFor({ timeout: 20000 });

  // ── 1. Monaco, autocomplete, live preview ─────────────────────────────
  await page.click('button:has-text("Code Mode")');
  await drawer.locator(".monaco-editor").first().waitFor({ timeout: 20000 });
  await page.waitForFunction(() => !!window.monaco?.editor?.getEditors().length);
  check(
    "Monaco served from our origin",
    await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .filter((r) => /monaco/.test(r.name))
        .every((r) => r.name.startsWith(location.origin)),
    ),
  );
  // Autocomplete from the generated JSON Schema: ask for suggestions inside a layer.
  const editorEl = drawer.locator(".monaco-editor").first();
  await page.evaluate(() => {
    const e = window.monaco.editor
      .getEditors()
      .find((x) => /\.composition\.json$/.test(x.getModel().uri.path));
    const m = e.getModel();
    const line = m.getLinesContent().findIndex((l) => l.includes('"id": "title"')) + 1;
    e.setPosition({ lineNumber: line, column: m.getLineMaxColumn(line) });
    e.trigger("e2e", "type", { text: '\n"' });
    e.focus();
  });
  await page.keyboard.press("Control+Space");
  const suggest = drawer.locator(".suggest-widget .monaco-list-row");
  await suggest
    .first()
    .waitFor({ timeout: 10000 })
    .catch(() => {});
  const suggestions = await suggest.allInnerTexts();
  check(
    "schema autocomplete offers layer properties",
    suggestions.some((s) => /typewriterFrames|enter|animations|fontSize/.test(s)),
    suggestions.slice(0, 6).join(", "),
  );
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");

  await ed.edit((c) => {
    c.name = "Edited live";
    c.scenes[0].layers[6].text = "Hello from Code Mode";
  });
  await page
    .locator('[role=region][aria-label="Preview: Edited live"]')
    .first()
    .waitFor({ timeout: 10000 });
  check("live preview reflects valid code immediately", true);
  check(
    "unsaved changes flagged in Creative Mode",
    await page.locator("text=Previewing unsaved Code Mode changes.").isVisible(),
  );

  // ── 2. Invalid code, diagnostics and recovery ─────────────────────────
  const good = await ed.get();
  await ed.set(good.replace('"fps": 30', '"fps": "fast"'));
  await status.filter({ hasText: /1 error/ }).waitFor();
  const problems = await drawer.locator('ul[aria-label="Problems"]').innerText();
  check("schema error mapped to the field", /fps/.test(problems), problems.split("\n")[0]);
  check(
    "save disabled while invalid",
    await drawer.locator('button:has-text("Save revision")').isDisabled(),
  );
  check(
    "preview keeps last valid version",
    await page.locator('[role=region][aria-label="Preview: Edited live"]').first().isVisible(),
  );
  await drawer.locator('ul[aria-label="Problems"] button').first().click();
  await drawer.locator('button:has-text("Revert to last valid")').click();
  await status.filter({ hasText: /Valid/ }).waitFor();
  check("revert to last valid recovers", JSON.parse(await ed.get()).name === "Edited live");

  await ed.set(good.slice(0, 200));
  await status.filter({ hasText: /error/ }).waitFor();
  check(
    "syntax errors reported",
    /JSON syntax/.test(await drawer.locator('ul[aria-label="Problems"]').innerText()),
  );
  await ed.set(
    '{"schemaVersion":1,"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}',
  );
  await status.filter({ hasText: /error/ }).waitFor();
  check(
    "prototype-polluting input rejected",
    /not allowed/.test(await drawer.locator('ul[aria-label="Problems"]').innerText()) &&
      (await page.evaluate(() => ({}).polluted === undefined)),
  );
  await page.keyboard.press("Control+z"); // Monaco undo history still intact
  await ed.set(good);
  await status.filter({ hasText: /Valid/ }).waitFor();

  // ── 3. Save, checkpoint, history, undo ─────────────────────────────────
  await drawer.locator('button:has-text("Review changes")').click();
  await drawer.locator("[data-testid=review-diff] .monaco-diff-editor").waitFor({ timeout: 15000 });
  check("review shows a diff before saving", true);
  await drawer.locator('button[aria-label="Close review"]').click();
  await drawer.locator('button:has-text("Save revision")').click();
  await notice(/Saved as revision 2/);
  check(
    "save creates revision 2 with source code",
    rev() === 2 &&
      psql(`select last_change_source from public.video_compositions where id='${comp}'`) ===
        "code",
  );
  check(
    "previous revision checkpointed",
    psql(
      `select count(*) from public.composition_checkpoints where composition_id='${comp}' and revision=1`,
    ) === "1",
  );

  // ── 4. Creative Mode ↔ Code Mode sync with merge ───────────────────────
  await ed.edit((c) => {
    c.scenes[0].layers[6].text = "Unsaved code edit";
  });
  await page.locator("#scene-shapes").fill("4.50");
  await page.click('button:has-text("Save settings")');
  await drawer
    .locator("[role=alert]")
    .filter({ hasText: /Revision r3 was saved \(Creative Mode/ })
    .waitFor({ timeout: 20000 });
  check(
    "Creative Mode save does not overwrite unsaved code",
    JSON.parse(await ed.get()).scenes[0].layers[6].text === "Unsaved code edit",
  );
  await drawer.locator('button:has-text("Merge my changes")').click();
  await notice(/Merged your changes onto r3/);
  let merged = JSON.parse(await ed.get());
  check(
    "merge keeps both Creative and Code changes",
    merged.scenes[0].layers[6].text === "Unsaved code edit" &&
      merged.scenes[1].durationInFrames === 135,
  );
  await drawer.locator('button:has-text("Save revision")').click();
  await notice(/Saved as revision 4/);
  const stored = JSON.parse(
    psql(`select spec::text from public.video_compositions where id='${comp}'`),
  );
  check(
    "saved revision 4 has both changes",
    stored.scenes[0].layers[6].text === "Unsaved code edit" &&
      stored.scenes[1].durationInFrames === 135,
  );

  // ── 5. Stale tab conflict ──────────────────────────────────────────────
  const tabB = await ctx.newPage();
  await tabB.goto(compUrl);
  await tabB.click('button:has-text("Code Mode")');
  await tabB.waitForFunction(() => !!window.monaco?.editor?.getEditors().length);
  const edB = editorHelpers(tabB);
  await edB.edit((c) => {
    c.subtitleStyle.fontSize = 44;
  });
  await tabB.locator('aside button:has-text("Save revision")').click();
  await tabB
    .locator("aside [role=status]")
    .filter({ hasText: /Saved as revision 5/ })
    .waitFor({ timeout: 20000 });
  await ed.edit((c) => {
    c.audioMix.music = 0.5;
  });
  // Tab A hasn't refreshed; its save must be rejected, not overwrite tab B.
  await drawer.locator('button:has-text("Save revision")').click();
  await notice(/someone saved a newer revision/);
  check(
    "stale save rejected",
    rev() === 5 &&
      JSON.parse(psql(`select spec::text from public.video_compositions where id='${comp}'`))
        .subtitleStyle.fontSize === 44,
  );
  await drawer.locator('button:has-text("Merge my changes")').click();
  await drawer.locator('button:has-text("Save revision")').click();
  await notice(/Saved as revision 6/);
  const s6 = JSON.parse(
    psql(`select spec::text from public.video_compositions where id='${comp}'`),
  );
  check(
    "after merge both tabs' edits are saved",
    s6.subtitleStyle.fontSize === 44 && s6.audioMix.music === 0.5,
  );
  await tabB.close();

  // ── 6. AI assistant with provider fallback through the API Hub ────────
  await page.goto(base + "/api-hub");
  await page.click('button[aria-label="Add OpenAI connection"]');
  await page.fill("#connection-label", "OpenAI");
  await page.fill("#connection-key", "sk-proj-FAKEKEYFORTESTING000000000000");
  await page.click("dialog button[type=submit]");
  await page.locator('article[aria-label^="OpenAI"]').waitFor();
  const cred = psql(
    `select id from public.api_credentials where workspace_id = '${ws}' and provider = 'openai'`,
  );
  psql(
    `insert into public.director_settings (workspace_id, model_chain) values ('${ws}', '[{"connectionId":"${cred}","model":"gpt-4o-mini"},{"connectionId":"mock","model":"mock"}]')`,
  );
  await page.goto(compUrl);
  await page.click('button:has-text("Code Mode")');
  await page.waitForFunction(() => !!window.monaco?.editor?.getEditors().length);
  await drawer.locator('select[aria-label="Editing scope"]').selectOption("scene:intro");
  await page.waitForFunction(() =>
    /\.scene\.json$/.test(
      window.monaco.editor
        .getEditors()
        .find((e) => /\.(composition|scene)\.json$/.test(e.getModel()?.uri.path ?? ""))
        ?.getModel().uri.path ?? "",
    ),
  );
  check("scene scope shows only that scene", JSON.parse(await ed.get()).id === "intro");
  await drawer.locator("#code-assistant").fill("Make the title bounce in");
  await drawer.locator('button:has-text("Propose")').click();
  await drawer.locator('section[aria-label="Review AI change"]').waitFor({ timeout: 60000 });
  const reviewText = await drawer.locator('section[aria-label="Review AI change"]').innerText();
  check(
    "AI proposal shown as a diff before applying",
    /pop entrance/.test(reviewText) && /not applied yet/.test(reviewText),
  );
  check(
    "fell back after the real provider failed",
    /after OpenAI · gpt-4o-mini failed/.test(reviewText),
  );
  check("nothing saved by the proposal", rev() === 6);
  await drawer.locator("[data-testid=review-diff] .monaco-diff-editor").waitFor();
  await drawer.locator('button:has-text("Apply to draft")').click();
  await notice(/Applied to your draft/);
  check(
    "applied to draft only",
    JSON.parse(await ed.get()).layers[6].enter.type === "pop" && rev() === 6,
  );
  await drawer.locator('button:has-text("Save revision")').click();
  await notice(/Saved as revision 7/);
  check(
    "AI change saved with its source",
    psql(
      `select last_change_source||'|'||last_change_summary from public.video_compositions where id='${comp}'`,
    ) === "ai_assistant|Make the title bounce in",
  );
  check(
    "usage recorded for the failed provider attempt",
    psql(
      `select count(*) from public.api_usage_events where workspace_id='${ws}' and operation='code.assist' and not succeeded`,
    ) !== "0",
  );

  // ── 7. Sandbox: scripts are isolated, limited and validated ─────────────
  await drawer.locator('select[aria-label="Editing scope"]').selectOption("composition");
  await drawer.locator('button[role=tab]:has-text("Script")').click();
  await page.waitForFunction(() =>
    window.monaco.editor
      .getEditors()
      .some((e) => /\.transform\.js$/.test(e.getModel()?.uri.path ?? "")),
  );
  const requests = [];
  page.on("request", (r) => requests.push(r.url()));
  const runScript = async (code) => {
    await ed.script(code);
    await drawer.locator('button:has-text("Run in sandbox")').click();
    await page.waitForFunction(
      () =>
        !document.querySelector("[data-testid=code-sandbox]") &&
        ![...document.querySelectorAll("aside button")].some((b) =>
          b.textContent.includes("Running"),
        ),
      null,
      { timeout: 15000 },
    );
    const review = await drawer.locator('section[aria-label="Review script result"]').count();
    if (review) return "REVIEW";
    return (
      await drawer
        .locator("[role=alert]")
        .last()
        .innerText()
        .catch(() => "")
    ).trim();
  };
  let out = await runScript(
    `throw new Error([typeof fetch, typeof XMLHttpRequest, typeof importScripts, typeof WebSocket, typeof indexedDB, typeof caches, typeof postMessage, typeof setTimeout].join(","))`,
  );
  check(
    "network/storage/messaging globals removed in the worker",
    /undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined/.test(out),
    out.slice(0, 80),
  );
  out = await runScript(
    `const proto = Object.getPrototypeOf(self); let p = self, found = []; while (p) { for (const k of ["fetch","XMLHttpRequest","importScripts"]) if (Object.prototype.hasOwnProperty.call(p, k) && p[k]) found.push(k); p = Object.getPrototypeOf(p); } throw new Error("found:" + found.join(","))`,
  );
  check(
    "no network APIs left on any prototype",
    /found:$/m.test(out) || /found:\s*$/.test(out.split("\n")[0]),
    out.slice(0, 60),
  );
  out = await runScript(
    `throw new Error(typeof document + "," + typeof window + "," + typeof parent + "," + typeof localStorage)`,
  );
  check(
    "no DOM, parent or storage access",
    /undefined,undefined,undefined,undefined/.test(out),
    out.slice(0, 60),
  );
  const t0 = Date.now();
  out = await runScript(`while (true) {}`);
  check(
    "infinite loop stopped by the time limit",
    /longer than 2000 ms/.test(out) && Date.now() - t0 < 8000,
    `${Date.now() - t0} ms`,
  );
  out = await runScript(`return new Promise(() => {})`);
  check("async results rejected", /synchronous/.test(out));
  out = await runScript(`composition.fps = 9999; return composition;`);
  check(
    "invalid output rejected by the schema",
    /isn't a valid composition/.test(out) && /fps/.test(out),
  );
  out = await runScript(`return { a: "x".repeat(3000000) }`);
  check("oversized output rejected", /larger than/.test(out));
  out = await runScript(`return JSON.parse('{"__proto__": {"polluted": 1}}')`);
  check("polluting output rejected", /not allowed|unusable/.test(out));
  // CSP is the network boundary even if a capability survived: try to rebuild one.
  out = await runScript(
    `try { const W = (0, eval)("this"); throw new Error("fetch:" + typeof W.fetch) } catch (e) { throw e }`,
  );
  check("eval cannot recover fetch", /fetch:undefined/.test(out));
  const leaked = requests.filter(
    (u) =>
      !u.includes("/sandbox/runner") &&
      !u.includes("/_next/") &&
      !u.includes("/monaco/") &&
      !u.startsWith("data:") &&
      !u.startsWith("blob:"),
  );
  check("sandbox runs made no other network requests", leaked.length === 0, leaked.join(", "));
  out = await runScript(
    `composition.scenes.forEach((s) => s.layers.filter((l) => l.type === "text").forEach((l) => { l.fill = "#8b5cf6"; })); return composition;`,
  );
  check(
    "valid script result goes to review, not straight to the draft",
    out === "REVIEW" && rev() === 7,
  );
  await drawer.locator('button:has-text("Apply to draft")').click();
  await notice(/Applied to your draft/);
  await drawer.locator('button:has-text("Save revision")').click();
  await notice(/Saved as revision 8/);
  check(
    "script change saved with its source",
    psql(`select last_change_source from public.video_compositions where id='${comp}'`) ===
      "script",
  );
  // The runner can't be framed by other sites and has no access to cookies.
  const runner = await page.evaluate(async () =>
    (await fetch("/sandbox/runner")).headers.get("content-security-policy"),
  );
  check(
    "runner CSP blocks network and pins its script",
    /connect-src 'none'/.test(runner) &&
      /sha256-/.test(runner) &&
      /sandbox allow-scripts/.test(runner),
  );

  // The runner's CSP is the network boundary on its own, even for code that
  // still had fetch (e.g. a worker without the lockdown).
  const raw = await ctx.newPage();
  await raw.goto(base + "/sandbox/runner");
  const csp = await raw.evaluate(async (origin) => {
    const out = { origin: self.origin };
    try {
      out.cookie = "readable:" + document.cookie;
    } catch (e) {
      out.cookie = "blocked";
    }
    try {
      localStorage.length;
      out.storage = "readable";
    } catch (e) {
      out.storage = "blocked";
    }
    out.fetch = await fetch(origin + "/login").then(
      () => "ALLOWED",
      () => "blocked",
    );
    const w = new Worker(
      URL.createObjectURL(
        new Blob(
          [
            `fetch("${origin}/login").then(() => postMessage("ALLOWED"), () => postMessage("blocked"))`,
          ],
          { type: "text/javascript" },
        ),
      ),
    );
    out.worker = await new Promise((res) => {
      w.onmessage = (e) => res(e.data);
      setTimeout(() => res("timeout"), 3000);
    });
    return out;
  }, base);
  check(
    "runner is an opaque origin without cookies or storage",
    csp.origin === "null" && csp.cookie === "blocked" && csp.storage === "blocked",
  );
  check(
    "runner CSP blocks fetch from the page and from workers",
    csp.fetch === "blocked" && csp.worker === "blocked",
  );
  await raw.close();

  // ── 8. History: compare, restore, undo ─────────────────────────────────
  await drawer.locator('button[role=tab]:has-text("History")').click();
  const hist = drawer.locator('ol[aria-label="Revision history"]');
  await hist.locator("li").filter({ hasText: "r7" }).waitFor();
  check(
    "history lists every revision with its source",
    /AI assistant/.test(await hist.innerText()) && /Creative Mode/.test(await hist.innerText()),
  );
  await drawer.locator('button[aria-label="Compare revision 1 with current"]').click();
  await drawer
    .locator('section[aria-label^="Revision r1 vs current"] .monaco-diff-editor')
    .waitFor({ timeout: 15000 });
  await drawer.locator('button:has-text("Restore r1")').click();
  await notice(/Restored revision 1 as revision 9/);
  const r9 = JSON.parse(
    psql(`select spec::text from public.video_compositions where id='${comp}'`),
  );
  check("rollback restores revision 1 as a new revision", r9.name === "Launch film" && rev() === 9);
  await drawer.locator('button:has-text("Undo last save")').waitFor();
  await drawer.locator('button:has-text("Undo last save")').click();
  await notice(/Restored revision 8 as revision 10/);
  check(
    "undo brings back the script change",
    JSON.parse(psql(`select spec::text from public.video_compositions where id='${comp}'`))
      .scenes[0].layers[6].fill === "#8b5cf6",
  );
  check(
    "history kept everything",
    psql(`select count(*) from public.composition_checkpoints where composition_id='${comp}'`) ===
      "9",
  );

  // ── 9. Crash recovery ───────────────────────────────────────────────────
  await drawer.locator('button[role=tab]:has-text("Editor")').click();
  await page.waitForFunction(() =>
    window.monaco.editor
      .getEditors()
      .some((e) => /\.composition\.json$/.test(e.getModel()?.uri.path ?? "")),
  );
  await ed.edit((c) => {
    c.name = "Not saved before reload";
  });
  // Wait for the autosave instead of a fixed delay.
  await page.waitForFunction(
    (id) =>
      (localStorage.getItem("imagineer:code-draft:" + id) ?? "").includes(
        "Not saved before reload",
      ),
    comp,
    { timeout: 10000 },
  );
  await page.reload();
  await page.click('button:has-text("Code Mode")');
  await drawer.locator("text=were found in this browser").waitFor({ timeout: 15000 });
  await drawer.locator('button:has-text("Restore")').first().click();
  await page.waitForFunction(() => !!window.monaco?.editor?.getEditors().length);
  await page.waitForTimeout(500);
  check(
    "unsaved code recovered after reload",
    JSON.parse(await ed.get()).name === "Not saved before reload",
  );
  await drawer.locator('button:has-text("Discard")').last().click();

  // ── 10. Renders use the saved revision; isolation ──────────────────────
  await page.click('button:has-text("Render MP4")');
  await page.waitForTimeout(1500);
  check(
    "render pinned to the saved revision",
    psql(
      `select composition_revision from public.render_jobs where composition_id='${comp}' order by created_at desc limit 1`,
    ) === String(rev()),
  );
  const other = await browser.newContext();
  const { page: eve } = await signup(other, "Eve");
  const eveRes = await eve.goto(compUrl);
  check("other tenant gets 404 for the composition", eveRes.status() === 404);
  await page.screenshot({
    path: require("node:path").join(require("node:os").tmpdir(), "code-mode-e2e.png"),
  });
  check("no browser errors", errors.length === 0, errors.join("\n   "));
  console.log(failures ? `${failures} FAILED` : "ALL PASSED");
  await browser.close();
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
