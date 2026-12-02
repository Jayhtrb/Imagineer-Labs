/**
 * Visual Asset Studio end-to-end scenario (Phase 5.5). Drives the real app:
 * AI Director storyboard → visual prompt (edited) → generate candidates →
 * compare → reject/approve → insert into a scene (new revision) → preview →
 * render an MP4 through the render worker. Also checks the fail-closed paths:
 * tampered stored bytes make the render fail, and the spec never holds URLs.
 *
 * Needs: the local Supabase stack with migrations applied and a registered
 * integrity key (`pnpm asset-integrity-key --apply-local`), the web app on
 * BASE_URL started with DIRECTOR_MOCK_PROVIDER=true IMAGES_MOCK_PROVIDER=true,
 * the render worker running against the same stack, `psql`, `ffmpeg`, and
 * Playwright with Chromium. Uses only the offline Director and image
 * providers — no credentials, no paid calls. Run: `pnpm e2e:visual-assets`.
 */
const { chromium } = require("playwright");
const { execSync } = require("child_process");
const { mkdtempSync, writeFileSync } = require("fs");
const { tmpdir } = require("os");
const { join } = require("path");

const base = process.env.BASE_URL ?? "http://localhost:3000";
const DB_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const SUPABASE_URL = process.env.SUPABASE_URL ?? "http://127.0.0.1:54321";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SHOTS = process.env.E2E_SCREENSHOTS;
const psql = (sql) =>
  execSync(`psql ${DB_URL} -Atc "${sql.replace(/"/g, '\\"')}"`)
    .toString()
    .trim();
let failures = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "✓" : "✗"} ${name}${extra ? " — " + extra : ""}`);
  if (!cond) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (page, name) => SHOTS && page.screenshot({ path: join(SHOTS, `${name}.png`) });

async function waitForJob(jobId, timeoutMs = 480_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const status = psql(`select status from public.render_jobs where id='${jobId}'`);
    if (["succeeded", "failed", "canceled"].includes(status)) return status;
    await sleep(1000);
  }
  return "timeout";
}

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 160)));

  // ── Sign up, project, storyboard ─────────────────────────────────────
  await page.goto(base + "/signup");
  await page.fill("#fullName", "Visual");
  const email = `visual${Date.now()}@example.test`;
  await page.fill("#email", email);
  await page.fill("#password", "correct-horse-9");
  await page.click("button[type=submit]");
  await page.waitForURL("**/dashboard");
  const ws = psql(
    `select m.workspace_id from public.workspace_members m join auth.users u on u.id = m.user_id where u.email = '${email}'`,
  );

  await page.goto(base + "/projects");
  await page.click('button:has-text("New project")');
  await page.fill("#project-name", "Harbour film");
  await page.click('button:has-text("Create project")');
  await page.waitForURL(/projects\/[0-9a-f-]{36}$/);
  const projectId = page.url().split("/").pop();

  await page.goto(base + "/director");
  await page.click('button:has-text("New video")');
  await page.fill("#brief-idea", "A calm, cinematic tour of a fishing harbour at dawn");
  await page.selectOption("#brief-project", projectId);
  await page.fill("#brief-duration", "20");
  await page.click('button:has-text("Start directing")');
  await page.waitForURL(/director\/[0-9a-f-]{36}$/);
  const sessionId = page.url().split("/").pop();
  await page.click('button:has-text("Generate concepts")');
  await page.locator('button:has-text("Use this hook")').first().waitFor();
  await page.locator('button:has-text("Use this hook")').first().click();
  await page.locator("text=/Chose hook/").first().waitFor();
  await page.reload();
  await page.click('button:has-text("Generate storyboard")');
  try {
    await page.locator('a:has-text("Open Visual Asset Studio")').waitFor({ timeout: 60_000 });
  } catch (e) {
    await page.screenshot({
      path: join(SHOTS ?? tmpdir(), "debug-storyboard.png"),
      fullPage: true,
    });
    throw e;
  }
  check(
    "Director shows the Scene visuals step",
    await page.locator("text=No images").first().isVisible(),
  );
  await page.check("text=I've reviewed the storyboard");
  await page.uncheck("text=Generate narration with the assigned voices now");
  await page.click('button:has-text("Approve & create composition")');
  try {
    await page.waitForURL(/compositions\/[0-9a-f-]{36}/, { timeout: 60_000 });
  } catch (e) {
    await page.screenshot({ path: join(SHOTS ?? tmpdir(), "debug-approve.png"), fullPage: true });
    throw e;
  }
  const compositionId = page.url().split("?")[0].split("/").pop();
  const rev0 = +psql(`select revision from public.video_compositions where id='${compositionId}'`);

  // ── Studio: edit the AI prompt, generate candidates ───────────────────
  await page.goto(`${base}/projects/${projectId}/studio?session=${sessionId}`);
  const firstScene = page.locator("section[id^=scene-]").first();
  const sceneId = (await firstScene.getAttribute("id")).replace("scene-", "");
  const promptBox = firstScene.locator("textarea[name=prompt]");
  const proposed = await promptBox.inputValue();
  check("scene prompt proposed from the storyboard", proposed.length > 40, proposed.slice(0, 80));
  await promptBox.fill(proposed + " Soft golden dawn light.");
  await firstScene.locator("select[name=candidates]").selectOption("2");
  await shot(page, "1-studio-prompt");
  await firstScene.locator('button:has-text("Generate")').first().click();
  await firstScene.locator("li[aria-label^='Candidate 2: generated']").waitFor({ timeout: 60_000 });
  const rows = psql(
    `select id||'|'||status||'|'||(prompt <> proposed_prompt)::text||'|'||source_scene_id from public.visual_assets where source_session_id='${sessionId}' order by candidate_index`,
  ).split("\n");
  check(
    "2 candidates generated with edited prompt + original kept",
    rows.length === 2 && rows.every((r) => r.includes("|generated|true|" + sceneId)),
    rows.join(" ; "),
  );
  const [c1, c2] = rows.map((r) => r.split("|")[0]);
  const imgs = firstScene.locator("li[aria-label^=Candidate] img");
  check("gallery shows both images", (await imgs.count()) === 2);
  check(
    "images come from short-lived signed URLs",
    (await imgs.first().getAttribute("src")).includes("/storage/v1/object/sign/assets/"),
  );

  // ── Compare, inspect, reject one, approve the other ───────────────────
  const boxes = firstScene.locator("li[aria-label^=Candidate] input[type=checkbox]");
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await page.click('button:has-text("Compare (2)")');
  const compareDialog = page.locator("dialog[open]");
  await compareDialog.waitFor();
  check("compare view shows both", (await compareDialog.locator("figure").count()) === 2);
  await shot(page, "2-compare");
  await page.keyboard.press("Escape");
  await firstScene.locator('button[aria-label="Open candidate 1"]').click();
  const viewer = page.locator("dialog[open]");
  await viewer.waitFor();
  const viewerText = await viewer.innerText();
  check(
    "viewer shows provenance and original prompt",
    /mock-image-1/.test(viewerText) &&
      /AI-proposed prompt/.test(viewerText) &&
      /SHA-256/.test(viewerText),
  );
  await shot(page, "3-viewer");
  await page.keyboard.press("Escape");

  const card = (n) => firstScene.locator(`li[aria-label^='Candidate ${n}:']`);
  await card(2).locator('button:has-text("Reject")').click();
  await page.locator("li[aria-label='Candidate 2: rejected']").waitFor();
  await card(1).locator('button:has-text("Approve")').click();
  await page.locator("li[aria-label='Candidate 1: approved']").waitFor();
  check(
    "review recorded",
    psql(`select status from public.visual_assets where id='${c2}'`) === "rejected",
  );

  // ── Insert into the scene (explicit, new revision) ────────────────────
  await card(1).locator('button[aria-label="Insert into scene"]').click();
  await page.locator("text=Inserted — saved as revision").waitFor();
  const comp = JSON.parse(
    psql(`select spec::text from public.video_compositions where id='${compositionId}'`),
  );
  const rev1 = +psql(`select revision from public.video_compositions where id='${compositionId}'`);
  const libAssets = Object.values(comp.assets).filter((a) => a.kind === "library_image");
  const assetRow = psql(
    `select a.id||'|'||a.sha256 from public.assets a join public.visual_assets v on v.asset_id=a.id where v.id='${c1}'`,
  ).split("|");
  check(
    "composition references the asset id + hash only",
    libAssets.length === 1 &&
      libAssets[0].libraryAssetId === assetRow[0] &&
      libAssets[0].sha256 === assetRow[1] &&
      !JSON.stringify(comp).includes("/storage/v1/") &&
      !JSON.stringify(libAssets).includes("data:"),
  );
  check(
    "scene got the image layer under its other layers",
    comp.scenes.find((s) => s.id === sceneId).layers[0].id === "studio-image",
  );
  check("insertion created a new revision", rev1 === rev0 + 1, `${rev0} → ${rev1}`);
  check(
    "previous revision preserved",
    psql(
      `select count(*) from public.composition_checkpoints where composition_id='${compositionId}' and revision=${rev0}`,
    ) === "1",
  );
  check(
    "candidate pinned as in use",
    psql(`select status from public.visual_assets where id='${c1}'`) === "attached",
  );

  // ── Alternatives keep the original group ──────────────────────────────
  await page.goto(`${base}/projects/${projectId}/studio?session=${sessionId}`);
  const scene = page.locator(`#scene-${sceneId}`);
  await scene.locator('button:has-text("More alternatives")').click();
  await scene.locator("select[name=candidates]").last().selectOption("1");
  await scene.locator('button:has-text("Generate alternatives")').click();
  await page.waitForFunction(
    (id) => document.querySelectorAll(`#scene-${id} li[aria-label^=Candidate]`).length === 3,
    sceneId,
    { timeout: 60_000 },
  );
  const alternatives = psql(
    `select count(distinct batch_id)||'|'||count(*)||'|'||bool_and(source_scene_id='${sceneId}')||'|'||count(*) filter (where status='generated') from public.visual_assets where source_session_id='${sessionId}'`,
  );
  check(
    "alternatives are a new proposal from the same source",
    alternatives === "2|3|true|1",
    alternatives,
  );
  await page.selectOption("#studio-filter", "rejected");
  check(
    "history filter shows the rejected candidate",
    (await page.locator("li[aria-label='Candidate 2: rejected']").count()) === 1,
  );
  await shot(page, "4-studio-after");

  // ── Composition preview + scene images card ───────────────────────────
  await page.goto(`${base}/projects/${projectId}/compositions/${compositionId}`);
  await page.locator('li[aria-label^="Scene image:"]').first().waitFor();
  check(
    "scene images card shows the inserted image",
    (await page.locator('li[aria-label^="Scene image:"] img').count()) === 1,
  );
  await page.waitForFunction(() =>
    [...document.querySelectorAll('[aria-label^="Preview:"] svg image')].some((i) =>
      (i.getAttribute("href") ?? "").includes("/storage/v1/object/sign/assets/"),
    ),
  );
  check("player draws the image from a signed URL", true);
  await shot(page, "5-composition");

  // ── Render ────────────────────────────────────────────────────────────
  await page.click('button:has-text("Render MP4")');
  await sleep(1500);
  const jobId = psql(
    `select id from public.render_jobs where composition_id='${compositionId}' order by created_at desc limit 1`,
  );
  const status = await waitForJob(jobId);
  const job = psql(
    `select status||'|'||coalesce(output_path,'')||'|'||coalesce(error,'') from public.render_jobs where id='${jobId}'`,
  );
  check("render succeeded with the library image", status === "succeeded", job);
  if (status === "succeeded" && SERVICE_KEY) {
    const outPath = job.split("|")[1];
    const res = await fetch(`${SUPABASE_URL}/storage/v1/object/renders/${outPath}`, {
      headers: { authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY },
    });
    const dir = mkdtempSync(join(tmpdir(), "va-e2e-"));
    const mp4 = join(dir, "out.mp4");
    writeFileSync(mp4, Buffer.from(await res.arrayBuffer()));
    const frame = join(SHOTS ?? dir, "6-rendered-frame.png");
    execSync(`ffmpeg -loglevel error -y -ss 1 -i ${mp4} -frames:v 1 ${frame}`);
    const probe = execSync(`ffprobe -v error -show_entries format=duration -of csv=p=0 ${mp4}`)
      .toString()
      .trim();
    check("MP4 downloaded and decodes", +probe > 1, `${probe}s, frame → ${frame}`);
  }

  // ── Fail closed: tampered stored bytes stop the render ────────────────
  if (SERVICE_KEY) {
    const path = psql(`select storage_path from public.assets where id='${assetRow[0]}'`);
    const up = await fetch(`${SUPABASE_URL}/storage/v1/object/assets/${path}`, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${SERVICE_KEY}`,
        apikey: SERVICE_KEY,
        "content-type": "image/png",
        "x-upsert": "true",
      },
      body: Buffer.from("not the approved image"),
    });
    check("tampering simulated (service role overwrite)", up.ok, String(up.status));
    await page.reload();
    await page.click('button:has-text("Render MP4")');
    await sleep(1500);
    const badJob = psql(
      `select id from public.render_jobs where composition_id='${compositionId}' order by created_at desc limit 1`,
    );
    const badStatus = await waitForJob(badJob);
    const err = psql(`select coalesce(error,'') from public.render_jobs where id='${badJob}'`);
    check(
      "tampered image fails the render permanently",
      badStatus === "failed" && /integrity check/.test(err),
      err,
    );
  }

  // ── Library and Director views ────────────────────────────────────────
  await page.goto(base + "/assets");
  await page.selectOption("#lib-origin", "generated");
  check(
    "library lists generated images",
    (await page.locator("main ul li button img").count()) >= 2,
  );
  await shot(page, "7-library");
  await page.goto(`${base}/director/${sessionId}`);
  check(
    "Director shows scene visual progress",
    (await page.locator("#step-visuals ~ * >> text=/approved/").count()) +
      (await page.locator("text=/1 approved/").count()) >
      0,
  );

  check("no page errors", errors.length === 0, errors.join(" | "));
  await browser.close();
  console.log(failures ? `${failures} FAILED` : "ALL PASSED");
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
