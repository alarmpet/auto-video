import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createFlowRequestPacer } from "../../scripts/lib/providers/google-flow/request-pacer.mjs";
import { prepareFlowPrompt } from "../../scripts/lib/providers/google-flow/prompt-safety.mjs";
import { createGoogleFlowImageProvider } from "../../scripts/lib/providers/google-flow/index.mjs";
import { createImageProvider } from "../../scripts/lib/yadam/images/image-provider.mjs";
import { classifyFlowLiveError } from "../../scripts/lib/providers/google-flow/flow-live.mjs";

const PNG = Buffer.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0,
  31, 21, 196, 137, 0, 0, 0, 10, 73, 68, 65, 84, 120, 156, 99, 0, 1, 0, 0, 5, 0, 1, 13, 10, 45, 180,
  0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130
]);

test("prompt safety strips policy-sensitive terms", () => {
  const { prompt, tier } = prepareFlowPrompt("cute chibi celebrity logo nike scene", { tier: "policy" });
  assert.equal(tier, "policy");
  assert.match(prompt, /illustrative|historical|anonymous/i);
  assert.doesNotMatch(prompt, /chibi/i);
});

test("pacer enforces min gap", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pacer-"));
  try {
    let t = 1_000_000;
    const pacer = createFlowRequestPacer({
      statePath: join(dir, "pace.json"),
      minSubmitGapMs: 60_000,
      now: () => t
    });
    await pacer.beforeSubmit({ n: 1 });
    await pacer.recordSubmit({ n: 1 });
    t += 1000;
    await assert.rejects(() => pacer.beforeSubmit({ n: 2 }), err => err.code === "FLOW_RATE_LIMITED");
    t += 60_000;
    await pacer.beforeSubmit({ n: 3 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("google-flow provider with generateImpl writes evidence", async () => {
  const dir = await mkdtemp(join(tmpdir(), "flow-prov-"));
  try {
    const provider = createGoogleFlowImageProvider(
      {
        googleFlow: {
          chromePath: "C:/fake/chrome.exe",
          profilesRoot: join(dir, "profiles"),
          minSubmitGapMs: 0,
          failureCooldownMs: 0
        }
      },
      {
        generateImpl: async () => PNG,
        now: () => Date.now()
      }
    );
    const pre = await provider.preflight();
    assert.equal(pre.ready, true);
    const out = await provider.generateAsset({
      jobDir: dir,
      assetId: "slot-001",
      prompt: "biblical hillside",
      idempotencyKey: "b".repeat(64)
    });
    assert.equal(out.provider, "google-flow");
    assert.ok(out.evidencePath);
    const ev = JSON.parse(await readFile(join(dir, out.evidencePath), "utf8"));
    assert.equal(ev.backend, "generateImpl");
    assert.ok(await readFile(join(dir, out.outputPath)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("factory google-flow not configured fails closed", async () => {
  const jobDir = await mkdtemp(join(tmpdir(), "fc-"));
  try {
    const p = createImageProvider({
      image: { provider: "google-flow" },
      googleFlow: {
        chromePath: "C:/Windows/System32/notepad.exe",
        profilesRoot: join(jobDir, "profiles")
      }
    });
    await assert.rejects(
      () =>
        p.generateAsset({
          jobDir,
          assetId: "a",
          prompt: "x",
          idempotencyKey: "c".repeat(64)
        }),
      err => err.code === "google_flow_not_configured"
    );
  } finally {
    await rm(jobDir, { recursive: true, force: true });
  }
});

test("classifyFlowLiveError maps Playwright timeouts to precise codes", () => {
  const elementTimeout = Object.assign(new Error("Timeout 30000ms exceeded.\nwaiting for locator('textarea') to be visible"), {
    name: "TimeoutError"
  });
  const classified = classifyFlowLiveError(elementTimeout);
  assert.equal(classified.code, "FLOW_ELEMENT_TIMEOUT");
  assert.equal(classified.failureCode, "FLOW_GENERATION_FAILED");
  assert.equal(classified.kind, "element_timeout");

  const pageTimeout = Object.assign(new Error("page.goto: Timeout 60000ms exceeded."), {
    name: "TimeoutError"
  });
  assert.equal(classifyFlowLiveError(pageTimeout).code, "FLOW_PAGE_TIMEOUT");

  const preserved = Object.assign(new Error("quota"), { code: "FLOW_QUOTA_EXCEEDED", failureCode: "FLOW_QUOTA_EXCEEDED" });
  assert.equal(classifyFlowLiveError(preserved).code, "FLOW_QUOTA_EXCEEDED");
});

// Tripping the local submit gap is not the same thing as Flow rejecting the request.
// Conflating them cost a whole book: the runner submitted faster than minSubmitGapMs, the
// pacer raised FLOW_RATE_LIMITED, and generateAsset's catch applied the 30-minute failure
// cooldown to that account. Six accounts went dark in seconds and 49 of 52 images failed.
test("the pacer marks its own submit-gap rejection as local", async () => {
  const dir = await mkdtemp(join(tmpdir(), "flow-pacer-"));
  try {
    let t = 1_000_000;
    const pacer = createFlowRequestPacer({
      statePath: join(dir, "state.json"),
      minSubmitGapMs: 60_000,
      failureCooldownMs: 1_800_000,
      now: () => t
    });

    await pacer.beforeSubmit({ n: 1 });
    await pacer.recordSubmit({ n: 1 });

    const err = await pacer.beforeSubmit({ n: 2 }).then(() => null, e => e);
    assert.equal(err.code, "FLOW_RATE_LIMITED");
    assert.equal(err.localPacing, true, "a local gap must be distinguishable from a Flow rejection");
    assert.equal(typeof err.nextAllowedAtMs, "number");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a local submit-gap rejection does not escalate into the long failure cooldown", async () => {
  const dir = await mkdtemp(join(tmpdir(), "flow-pacer2-"));
  try {
    let t = 1_000_000;
    const pacer = createFlowRequestPacer({
      statePath: join(dir, "state.json"),
      minSubmitGapMs: 60_000,
      failureCooldownMs: 1_800_000,
      now: () => t
    });

    await pacer.beforeSubmit({ n: 1 });
    await pacer.recordSubmit({ n: 1 });
    const localErr = await pacer.beforeSubmit({ n: 2 }).then(() => null, e => e);

    // What generateAsset does on a rate limit — but only when it came from Flow.
    if (!localErr.localPacing) await pacer.recordFlowRateLimit({ error: localErr.message });

    // The slot must free up after the 60s gap, not 30 minutes later.
    t += 60_001;
    await pacer.beforeSubmit({ n: 3 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
