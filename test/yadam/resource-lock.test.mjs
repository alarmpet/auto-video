import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { acquireResourceLock, releaseResourceLock, resourceLockPath } from "../../scripts/lib/pipeline/resource-lock.mjs";
import { createOllamaVisionCritic } from "../../scripts/lib/yadam/images/ollama-vision-critic.mjs";
import { createOllamaTextEngine } from "../../scripts/lib/providers/ollama-text.mjs";
import { loadOllamaModelLock } from "../../scripts/lib/yadam/images/model-lock.mjs";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function withTimeout(promise, label, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out: ${label}`)), timeoutMs);
    promise.then(
      value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); }
    );
  });
}

function reclaimRootPath(lockPath, observedLeaseId) {
  const key = createHash("sha256").update(String(observedLeaseId)).digest("hex");
  return `${lockPath}.reclaim-${key}.json`;
}

function portableLockPath(workspaceRoot, resource) {
  const prefix = resource.slice(0, 16);
  const key = createHash("sha256").update(resource).digest("hex");
  return join(workspaceRoot, "exports", ".locks", `${prefix}-${key}.lock`);
}

function reclaimSuccessorPath(rootPath, reclaimId) {
  const key = createHash("sha256").update(String(reclaimId)).digest("hex");
  return `${rootPath}.after-${key}.json`;
}

test("published lease ownership survives candidate cleanup failure", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gpu-lock-cleanup-failure-"));
  const lockPath = join(dir, "exports", ".locks", "gpu.lock");
  let cleanupAttempts = 0;
  const lease = await acquireResourceLock({
    workspaceRoot: dir,
    lockPath,
    resource: "gpu",
    ownerJobId: "job-a",
    ownerStage: "comfy",
    candidateCleanupImpl: async () => {
      cleanupAttempts += 1;
      throw Object.assign(new Error("injected candidate cleanup failure"), { code: "EACCES" });
    }
  });

  assert.equal(cleanupAttempts, 1);
  assert.equal(JSON.parse(await readFile(lockPath, "utf8")).leaseId, lease.leaseId);
  await releaseResourceLock(lease);
  await assert.rejects(readFile(lockPath, "utf8"), error => error.code === "ENOENT");
});

test("published reclaim permit and successor lease survive candidate cleanup failures", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gpu-lock-permit-cleanup-failure-"));
  const lockPath = await seedStaleLease(dir);
  let cleanupAttempts = 0;
  const lease = await acquireResourceLock({
    workspaceRoot: dir,
    lockPath,
    resource: "gpu",
    ownerJobId: "successor",
    ownerStage: "recovery",
    staleAfterMs: 1,
    candidateCleanupImpl: async () => {
      cleanupAttempts += 1;
      throw Object.assign(new Error("injected candidate cleanup failure"), { code: "EACCES" });
    }
  });

  assert.equal(cleanupAttempts, 3);
  assert.equal(JSON.parse(await readFile(lockPath, "utf8")).leaseId, lease.leaseId);
  await releaseResourceLock(lease);
});

test("throwing lease publication hook unlinks only its own publication and cannot delete a replacement", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gpu-lock-hook-failure-"));
  const lockPath = join(dir, "exports", ".locks", "gpu.lock");
  const ownUnlinked = deferred();
  const replacementPublished = deferred();
  let cleanupCalls = 0;
  const failed = acquireResourceLock({
    workspaceRoot: dir,
    lockPath,
    resource: "gpu",
    ownerJobId: "hook-failure",
    ownerStage: "publish",
    hooks: {
      afterLeaseCreated() { throw Object.assign(new Error("injected lease hook failure"), { code: "injected_hook_failure" }); }
    },
    publishedCleanupImpl: async path => {
      cleanupCalls += 1;
      await rm(path);
      ownUnlinked.resolve();
      await withTimeout(replacementPublished.promise, "replacement lease publication");
    }
  }).then(value => ({ value }), error => ({ error }));

  await withTimeout(ownUnlinked.promise, "failed lease publication cleanup");
  const replacement = await acquireResourceLock({
    workspaceRoot: dir,
    lockPath,
    resource: "gpu",
    ownerJobId: "replacement",
    ownerStage: "publish",
    hooks: { afterLeaseCreated() { replacementPublished.resolve(); } }
  });
  const failedResult = await failed;
  assert.equal(failedResult.error?.code, "injected_hook_failure");
  assert.equal(cleanupCalls, 1);
  assert.equal(JSON.parse(await readFile(lockPath, "utf8")).leaseId, replacement.leaseId);
  await releaseResourceLock(replacement);
});

test("throwing reclaim publication hook unlinks only its own permit and cannot delete a replacement", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gpu-lock-reclaim-hook-failure-"));
  const lockPath = await seedStaleLease(dir);
  const ownUnlinked = deferred();
  const replacementPublished = deferred();
  const allowReplacement = deferred();
  let replacementPath;
  let cleanupCalls = 0;
  const failed = acquireResourceLock({
    workspaceRoot: dir,
    lockPath,
    resource: "gpu",
    ownerJobId: "hook-failure",
    ownerStage: "reclaim",
    staleAfterMs: 1,
    hooks: {
      afterReclaimPermitPublished() { throw Object.assign(new Error("injected permit hook failure"), { code: "injected_hook_failure" }); }
    },
    publishedCleanupImpl: async path => {
      cleanupCalls += 1;
      await rm(path);
      ownUnlinked.resolve();
      await withTimeout(replacementPublished.promise, "replacement permit publication");
    }
  }).then(value => ({ value }), error => ({ error }));

  await withTimeout(ownUnlinked.promise, "failed permit publication cleanup");
  const replacementAttempt = acquireResourceLock({
    workspaceRoot: dir,
    lockPath,
    resource: "gpu",
    ownerJobId: "replacement",
    ownerStage: "reclaim",
    staleAfterMs: 1,
    hooks: {
      async afterReclaimPermitPublished({ path }) {
        replacementPath = path;
        replacementPublished.resolve();
        await withTimeout(allowReplacement.promise, "allow replacement reclaim");
      }
    }
  });
  const failedResult = await failed;
  assert.equal(failedResult.error?.code, "injected_hook_failure");
  assert.equal(cleanupCalls, 1);
  assert.equal(JSON.parse(await readFile(replacementPath, "utf8")).ownerJobId, "replacement");
  allowReplacement.resolve();
  const replacement = await replacementAttempt;
  await releaseResourceLock(replacement);
});

test("throwing permit release hook still removes the immutable permit", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gpu-lock-release-hook-failure-"));
  const lockPath = await seedStaleLease(dir);
  const rootPath = reclaimRootPath(lockPath, "stale-lease");
  await assert.rejects(
    acquireResourceLock({
      workspaceRoot: dir,
      lockPath,
      resource: "gpu",
      ownerJobId: "release-hook-failure",
      ownerStage: "reclaim",
      staleAfterMs: 1,
      hooks: {
        beforeReclaimPermitRelease() { throw Object.assign(new Error("injected release hook failure"), { code: "injected_hook_failure" }); }
      }
    }),
    error => error.code === "injected_hook_failure"
  );
  await assert.rejects(readFile(rootPath, "utf8"), error => error.code === "ENOENT");
});

test("128-character resources use portable collision-resistant paths and recover successors", async () => {
  const dir = await mkdtemp(join(tmpdir(), "resource-long-name-"));
  const resourceA = `${"a".repeat(127)}b`;
  const resourceB = `${"a".repeat(127)}c`;
  const lockPathA = portableLockPath(dir, resourceA);
  const lockPathB = portableLockPath(dir, resourceB);
  assert.notEqual(lockPathA, lockPathB);
  assert.ok(basename(reclaimSuccessorPath(reclaimRootPath(lockPathA, "stale-lease"), "dead-reclaimer")).length <= 255);

  await mkdir(join(dir, "exports", ".locks"), { recursive: true });
  await writeFile(lockPathA, `${JSON.stringify({
    schemaVersion: "1.0.0",
    leaseId: "stale-lease",
    resource: resourceA,
    ownerJobId: "crashed-job",
    ownerStage: "crashed-stage",
    pid: 2147483647,
    acquiredAtMs: 0,
    lockPath: lockPathA
  })}\n`);
  const rootPath = reclaimRootPath(lockPathA, "stale-lease");
  await writeFile(rootPath, `${JSON.stringify({
    schemaVersion: "1.0.0",
    reclaimId: "dead-reclaimer",
    observedLeaseId: "stale-lease",
    ownerJobId: "dead-job",
    ownerStage: "reclaim",
    pid: 2147483647,
    acquiredAtMs: 0
  })}\n`);

  const first = await acquireResourceLock({
    workspaceRoot: dir,
    lockPath: lockPathA,
    resource: resourceA,
    ownerJobId: "successor",
    ownerStage: "recovery",
    staleAfterMs: 1
  });
  const second = await acquireResourceLock({
    workspaceRoot: dir,
    lockPath: lockPathB,
    resource: resourceB,
    ownerJobId: "separate-resource",
    ownerStage: "recovery"
  });
  assert.equal(first.resource, resourceA);
  assert.equal(second.resource, resourceB);
  await releaseResourceLock(first);
  await releaseResourceLock(second);
});

test("65, 97, and 128 character resources never split from an existing legacy namespace", async () => {
  for (const length of [65, 97, 128]) {
    const resource = `r${"a".repeat(length - 1)}`;
    for (const stale of [false, true]) {
      const dir = await mkdtemp(join(tmpdir(), `resource-legacy-${length}-${stale ? "stale" : "live"}-`));
      const locksDir = join(dir, "exports", ".locks");
      await mkdir(locksDir, { recursive: true });
      const legacyPath = join(locksDir, `${resource}.lock`);
      const hashedPath = resourceLockPath(dir, resource);
      assert.equal(hashedPath, portableLockPath(dir, resource));
      assert.notEqual(hashedPath, legacyPath);
      await writeFile(legacyPath, `${JSON.stringify({
        schemaVersion: "1.0.0",
        leaseId: `legacy-${length}`,
        resource,
        ownerJobId: stale ? "crashed-legacy" : "live-legacy",
        ownerStage: "legacy",
        pid: stale ? 2147483647 : process.pid,
        acquiredAtMs: stale ? 0 : Date.now(),
        lockPath: legacyPath
      })}\n`);

      await assert.rejects(
        acquireResourceLock({
          workspaceRoot: dir,
          lockPath: hashedPath,
          resource,
          ownerJobId: "new-namespace-contender",
          ownerStage: "migration",
          staleAfterMs: 1
        }),
        error => stale
          ? error.code === "resource_lock_migration_required"
          : error.code === "resource_locked",
        `${length}:${stale ? "stale" : "live"}`
      );
      await assert.rejects(readFile(hashedPath, "utf8"), error => error.code === "ENOENT");
      assert.equal(JSON.parse(await readFile(legacyPath, "utf8")).leaseId, `legacy-${length}`);
    }
  }
});

test("hashed resources hold one compatible literal sentinel for the complete lease", async () => {
  for (const length of [65, 97, 128]) {
    const resource = `r${"b".repeat(length - 1)}`;
    const dir = await mkdtemp(join(tmpdir(), `resource-sentinel-${length}-`));
    const hashedPath = resourceLockPath(dir, resource);
    const literalPath = join(dir, "exports", ".locks", `${resource}.lock`);

    const lease = await acquireResourceLock({
      workspaceRoot: dir,
      lockPath: hashedPath,
      resource,
      ownerJobId: `new-${length}`,
      ownerStage: "hashed-owner"
    });
    const literal = JSON.parse(await readFile(literalPath, "utf8"));
    assert.equal(literal.resource, resource);
    assert.equal(literal.ownerJobId, `new-${length}`);
    assert.equal(literal.namespaceSentinelFor, hashedPath);
    assert.equal(JSON.parse(await readFile(hashedPath, "utf8")).leaseId, lease.leaseId);

    await assert.rejects(
      writeFile(literalPath, "old publisher\n", { flag: "wx" }),
      error => error.code === "EEXIST"
    );
    await assert.rejects(
      acquireResourceLock({
        workspaceRoot: dir,
        lockPath: hashedPath,
        resource,
        ownerJobId: `second-${length}`,
        ownerStage: "hashed-contender"
      }),
      error => error.code === "resource_locked"
    );

    await releaseResourceLock(lease);
    await assert.rejects(readFile(hashedPath, "utf8"), error => error.code === "ENOENT");
    await assert.rejects(readFile(literalPath, "utf8"), error => error.code === "ENOENT");
  }
});

test("an old literal publisher racing after the new observation is the only owner", async () => {
  const dir = await mkdtemp(join(tmpdir(), "resource-rolling-race-"));
  const resource = `r${"c".repeat(96)}`;
  const hashedPath = resourceLockPath(dir, resource);
  const literalPath = join(dir, "exports", ".locks", `${resource}.lock`);
  const observed = deferred();
  const continuePublication = deferred();
  const oldLease = {
    schemaVersion: "1.0.0",
    leaseId: "old-publisher",
    resource,
    ownerJobId: "old-job",
    ownerStage: "old-version",
    pid: process.pid,
    acquiredAtMs: Date.now(),
    lockPath: literalPath
  };

  const acquisition = acquireResourceLock({
    workspaceRoot: dir,
    lockPath: hashedPath,
    resource,
    ownerJobId: "new-job",
    ownerStage: "new-version",
    hooks: {
      async afterLegacyNamespaceObserved(details) {
        assert.equal(details.exists, false);
        observed.resolve();
        await continuePublication.promise;
      }
    }
  });
  const first = await Promise.race([
    observed.promise.then(() => "observed"),
    acquisition.then(() => "new-acquired", () => "new-rejected")
  ]);
  assert.equal(first, "observed");
  await writeFile(literalPath, `${JSON.stringify(oldLease)}\n`, { flag: "wx" });
  continuePublication.resolve();

  await assert.rejects(acquisition, error => error.code === "resource_locked");
  assert.equal(JSON.parse(await readFile(literalPath, "utf8")).leaseId, "old-publisher");
  await assert.rejects(readFile(hashedPath, "utf8"), error => error.code === "ENOENT");
});

test("hashed acquisition rollback removes its sentinel and crashed sentinels fail closed", async () => {
  const resource = `r${"d".repeat(96)}`;
  const rollbackDir = await mkdtemp(join(tmpdir(), "resource-sentinel-rollback-"));
  const hashedPath = resourceLockPath(rollbackDir, resource);
  const literalPath = join(rollbackDir, "exports", ".locks", `${resource}.lock`);
  await mkdir(join(rollbackDir, "exports", ".locks"), { recursive: true });
  await writeFile(hashedPath, `${JSON.stringify({
    schemaVersion: "1.0.0",
    leaseId: "existing-hashed",
    resource,
    ownerJobId: "existing-job",
    ownerStage: "existing-stage",
    pid: process.pid,
    acquiredAtMs: Date.now(),
    lockPath: hashedPath
  })}\n`);

  let sentinelCreated = false;
  await assert.rejects(
    acquireResourceLock({
      workspaceRoot: rollbackDir,
      lockPath: hashedPath,
      resource,
      ownerJobId: "rolling-job",
      ownerStage: "rolling-stage",
      hooks: {
        afterLegacySentinelCreated() { sentinelCreated = true; }
      }
    }),
    error => error.code === "resource_locked"
  );
  assert.equal(sentinelCreated, true);
  await assert.rejects(readFile(literalPath, "utf8"), error => error.code === "ENOENT");
  assert.equal(JSON.parse(await readFile(hashedPath, "utf8")).leaseId, "existing-hashed");

  const crashDir = await mkdtemp(join(tmpdir(), "resource-sentinel-crash-"));
  const crashedHashedPath = resourceLockPath(crashDir, resource);
  const crashedLiteralPath = join(crashDir, "exports", ".locks", `${resource}.lock`);
  await mkdir(join(crashDir, "exports", ".locks"), { recursive: true });
  const crashedSentinel = {
    schemaVersion: "1.0.0",
    leaseId: "crashed-sentinel",
    resource,
    ownerJobId: "crashed-job",
    ownerStage: "rolling-stage",
    pid: 2147483647,
    acquiredAtMs: 0,
    lockPath: crashedLiteralPath,
    namespaceSentinelFor: crashedHashedPath
  };
  await writeFile(crashedLiteralPath, `${JSON.stringify(crashedSentinel)}\n`);
  await assert.rejects(
    acquireResourceLock({
      workspaceRoot: crashDir,
      lockPath: crashedHashedPath,
      resource,
      ownerJobId: "recovery-job",
      ownerStage: "rolling-recovery",
      staleAfterMs: 1
    }),
    error => error.code === "resource_lock_migration_required"
  );
  assert.equal(JSON.parse(await readFile(crashedLiteralPath, "utf8")).leaseId, "crashed-sentinel");
  await assert.rejects(readFile(crashedHashedPath, "utf8"), error => error.code === "ENOENT");
});

test("64-character and shorter resources preserve their literal lock path compatibility", async () => {
  const dir = await mkdtemp(join(tmpdir(), "resource-short-compat-"));
  const resource = "s".repeat(64);
  const lockPath = join(dir, "exports", ".locks", `${resource}.lock`);
  assert.equal(resourceLockPath(dir, resource), lockPath);
  const lease = await acquireResourceLock({ workspaceRoot: dir, lockPath, resource, ownerJobId: "short", ownerStage: "compat" });
  assert.equal(lease.lockPath, lockPath);
  await releaseResourceLock(lease);
});

test("one workspace GPU lease serializes different jobs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gpu-lock-"));
  const lockPath = join(dir, "exports", ".locks", "gpu.lock");
  const first = await acquireResourceLock({ workspaceRoot: dir, lockPath, resource: "gpu", ownerJobId: "job-a", ownerStage: "comfy", staleAfterMs: 3600000 });
  await assert.rejects(
    acquireResourceLock({ workspaceRoot: dir, lockPath, resource: "gpu", ownerJobId: "job-b", ownerStage: "ollama", staleAfterMs: 3600000 }),
    error => error.code === "resource_locked"
  );
  await releaseResourceLock(first);
  const second = await acquireResourceLock({ workspaceRoot: dir, lockPath, resource: "gpu", ownerJobId: "job-b", ownerStage: "ollama", staleAfterMs: 3600000 });
  await releaseResourceLock(second);
});

test("resource lock rejects invalid lock path", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gpu-lock-"));
  await assert.rejects(
    acquireResourceLock({ workspaceRoot: dir, lockPath: join(dir, "wrong.lock"), resource: "gpu", ownerJobId: "job-a", ownerStage: "comfy" }),
    error => error.code === "resource_lock_path_invalid"
  );
});

test("resource lock rejects invalid resource name", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gpu-lock-"));
  await assert.rejects(
    acquireResourceLock({ workspaceRoot: dir, lockPath: join(dir, "exports", ".locks", "GPU.lock"), resource: "GPU", ownerJobId: "job-a", ownerStage: "comfy" }),
    error => error.code === "resource_lock_name_invalid"
  );
});

async function seedStaleLease(dir, resource = "gpu") {
  const lockPath = join(dir, "exports", ".locks", `${resource}.lock`);
  await mkdir(join(dir, "exports", ".locks"), { recursive: true });
  await writeFile(lockPath, `${JSON.stringify({
    schemaVersion: "1.0.0",
    leaseId: "stale-lease",
    resource,
    ownerJobId: "crashed-job",
    ownerStage: "crashed-stage",
    pid: 2147483647,
    acquiredAtMs: 0,
    lockPath
  })}\n`);
  return lockPath;
}

test("an orphaned stale reclaim marker is recovered", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gpu-lock-reclaim-"));
  const lockPath = await seedStaleLease(dir);
  await writeFile(`${lockPath}.reclaim`, `${JSON.stringify({
    schemaVersion: "1.0.0",
    reclaimId: "orphaned-reclaimer",
    observedLeaseId: "stale-lease",
    ownerJobId: "orphaned-job",
    ownerStage: "orphaned-stage",
    pid: 2147483647,
    acquiredAtMs: 0
  })}\n`);

  const lease = await acquireResourceLock({
    workspaceRoot: dir,
    lockPath,
    resource: "gpu",
    ownerJobId: "replacement-job",
    ownerStage: "replacement-stage",
    staleAfterMs: 1
  });

  assert.equal(lease.ownerJobId, "replacement-job");
  await releaseResourceLock(lease);
});

test("a live reclaim owner excludes another reclaimer", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gpu-lock-reclaim-"));
  const lockPath = await seedStaleLease(dir);
  const marker = {
    schemaVersion: "1.0.0",
    reclaimId: "live-reclaimer",
    observedLeaseId: "stale-lease",
    ownerJobId: "live-job",
    ownerStage: "live-stage",
    pid: process.pid,
    acquiredAtMs: Date.now()
  };
  await writeFile(`${lockPath}.reclaim`, `${JSON.stringify(marker)}\n`);

  await assert.rejects(
    acquireResourceLock({
      workspaceRoot: dir,
      lockPath,
      resource: "gpu",
      ownerJobId: "contender",
      ownerStage: "contender-stage",
      staleAfterMs: 3600000
    }),
    error => error.code === "resource_locked" && error.reclaim?.reclaimId === marker.reclaimId
  );
  assert.equal(JSON.parse(await readFile(`${lockPath}.reclaim`, "utf8")).reclaimId, marker.reclaimId);
});

test("an aged lease with a live owner is never reclaimed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gpu-lock-live-"));
  const lockPath = join(dir, "exports", ".locks", "gpu.lock");
  await mkdir(join(dir, "exports", ".locks"), { recursive: true });
  await writeFile(lockPath, `${JSON.stringify({
    schemaVersion: "1.0.0",
    leaseId: "live-aged-lease",
    resource: "gpu",
    ownerJobId: "live-job",
    ownerStage: "live-stage",
    pid: process.pid,
    acquiredAtMs: 0,
    lockPath
  })}\n`);

  await assert.rejects(
    acquireResourceLock({
      workspaceRoot: dir,
      lockPath,
      resource: "gpu",
      ownerJobId: "contender",
      ownerStage: "contender-stage",
      staleAfterMs: 1
    }),
    error => error.code === "resource_locked" && error.current?.leaseId === "live-aged-lease"
  );
  assert.equal(JSON.parse(await readFile(lockPath, "utf8")).leaseId, "live-aged-lease");
});

test("a stale A/B observation cannot move or restore the live reclaim winner", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gpu-lock-adversarial-"));
  const lockPath = await seedStaleLease(dir);
  const rootPath = reclaimRootPath(lockPath, "stale-lease");
  const orphan = {
    schemaVersion: "1.0.0",
    reclaimId: "orphan-m",
    observedLeaseId: "stale-lease",
    ownerJobId: "orphaned-job",
    ownerStage: "orphaned-stage",
    pid: 2147483647,
    acquiredAtMs: Date.now()
  };
  await writeFile(rootPath, `${JSON.stringify(orphan)}\n`);

  const bothObserved = deferred();
  const aPublished = deferred();
  const bObservedA = deferred();
  const trace = [];
  let orphanObservations = 0;
  const hooksFor = owner => ({
    async afterReclaimMarkerObserved({ marker }) {
      trace.push(`${owner}:observed:${marker.reclaimId}`);
      if (marker.reclaimId === orphan.reclaimId) {
        orphanObservations += 1;
        if (orphanObservations === 2) bothObserved.resolve();
        await withTimeout(bothObserved.promise, "both contenders observed M");
      }
      if (owner === "b" && marker.ownerJobId === "job-a") bObservedA.resolve();
    },
    async beforeReclaimPermitPublish({ predecessor }) {
      if (owner === "b" && predecessor?.reclaimId === orphan.reclaimId) {
        await withTimeout(aPublished.promise, "A published its live marker");
      }
    },
    async afterReclaimPermitPublished({ marker }) {
      trace.push(`${owner}:published:${marker.reclaimId}`);
      if (owner === "a") {
        aPublished.resolve();
        await withTimeout(bObservedA.promise, "B observed A instead of moving it");
      }
    }
  });

  const attempts = await Promise.allSettled([
    acquireResourceLock({ workspaceRoot: dir, lockPath, resource: "gpu", ownerJobId: "job-a", ownerStage: "stage-a", staleAfterMs: 1, hooks: hooksFor("a") }),
    acquireResourceLock({ workspaceRoot: dir, lockPath, resource: "gpu", ownerJobId: "job-b", ownerStage: "stage-b", staleAfterMs: 1, hooks: hooksFor("b") })
  ]);
  const a = attempts[0];
  const b = attempts[1];
  assert.equal(a.status, "fulfilled", a.status === "rejected" ? `${a.reason.stack}\ntrace=${JSON.stringify(trace)}\nb=${attempts[1].status === "rejected" ? attempts[1].reason.stack : "fulfilled"}` : undefined);
  assert.equal(b.status, "rejected");
  assert.equal(b.reason.code, "resource_locked");
  assert.ok(trace.includes("a:observed:orphan-m"));
  assert.ok(trace.includes("b:observed:orphan-m"));
  assert.ok(trace.some(entry => entry.startsWith("a:published:")));
  assert.ok(trace.some(entry => entry.startsWith("b:observed:") && entry !== "b:observed:orphan-m"));
  await assert.rejects(readFile(rootPath, "utf8"), error => error.code === "ENOENT");
  await releaseResourceLock(a.value);
});

test("owner cleanup cannot unlink a replacement reclaim marker", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gpu-lock-cleanup-race-"));
  const lockPath = await seedStaleLease(dir);
  const rootPath = reclaimRootPath(lockPath, "stale-lease");
  await writeFile(rootPath, `${JSON.stringify({
    schemaVersion: "1.0.0",
    reclaimId: "orphan-m",
    observedLeaseId: "stale-lease",
    ownerJobId: "orphaned-job",
    ownerStage: "orphaned-stage",
    pid: 2147483647,
    acquiredAtMs: Date.now()
  })}\n`);

  const bothObserved = deferred();
  const aReleased = deferred();
  const bPublished = deferred();
  const aCreatedLease = deferred();
  let orphanObservations = 0;
  let replacementPath;
  let replacementVisibleToA = false;
  const aHooks = {
    async afterReclaimMarkerObserved({ marker }) {
      if (marker.reclaimId === "orphan-m") {
        orphanObservations += 1;
        if (orphanObservations === 2) bothObserved.resolve();
        await withTimeout(bothObserved.promise, "both cleanup contenders observed M");
      }
    },
    async afterReclaimPermitReleased() {
      aReleased.resolve();
      await withTimeout(bPublished.promise, "replacement marker publication");
    },
    async afterLeaseCreated() {
      replacementVisibleToA = JSON.parse(await readFile(replacementPath, "utf8")).ownerJobId === "job-b";
      aCreatedLease.resolve();
    }
  };
  const bHooks = {
    async afterReclaimMarkerObserved({ marker }) {
      if (marker.reclaimId === "orphan-m") {
        orphanObservations += 1;
        if (orphanObservations === 2) bothObserved.resolve();
        await withTimeout(bothObserved.promise, "both cleanup contenders observed M");
      }
    },
    async beforeReclaimPermitPublish({ predecessor }) {
      if (predecessor?.reclaimId === "orphan-m") {
        await withTimeout(aReleased.promise, "A released only its own marker");
      }
    },
    async afterReclaimPermitPublished({ path }) {
      replacementPath = path;
      bPublished.resolve();
      await withTimeout(aCreatedLease.promise, "A created the replacement lease");
    }
  };

  const attempts = await Promise.allSettled([
    acquireResourceLock({ workspaceRoot: dir, lockPath, resource: "gpu", ownerJobId: "job-a", ownerStage: "stage-a", staleAfterMs: 1, hooks: aHooks }),
    acquireResourceLock({ workspaceRoot: dir, lockPath, resource: "gpu", ownerJobId: "job-b", ownerStage: "stage-b", staleAfterMs: 1, hooks: bHooks })
  ]);
  assert.equal(attempts[0].status, "fulfilled", attempts[0].status === "rejected" ? attempts[0].reason.stack : undefined);
  assert.equal(attempts[1].status, "rejected");
  assert.equal(attempts[1].reason.code, "resource_locked");
  assert.equal(replacementVisibleToA, true);
  await assert.rejects(readFile(replacementPath, "utf8"), error => error.code === "ENOENT");
  await releaseResourceLock(attempts[0].value);
});

test("a freshly crashed reclaim owner is recovered without the lease timeout", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gpu-lock-crash-chain-"));
  const lockPath = await seedStaleLease(dir);
  const rootPath = reclaimRootPath(lockPath, "stale-lease");
  await writeFile(rootPath, `${JSON.stringify({
    schemaVersion: "1.0.0",
    reclaimId: "just-crashed",
    observedLeaseId: "stale-lease",
    ownerJobId: "crashed-reclaimer",
    ownerStage: "reclaim",
    pid: 2147483647,
    acquiredAtMs: Date.now()
  })}\n`);

  const lease = await acquireResourceLock({
    workspaceRoot: dir,
    lockPath,
    resource: "gpu",
    ownerJobId: "recovery-job",
    ownerStage: "recovery-stage",
    staleAfterMs: 60 * 60 * 1000
  });
  assert.equal(lease.ownerJobId, "recovery-job");
  await assert.rejects(readFile(rootPath, "utf8"), error => error.code === "ENOENT");
  await releaseResourceLock(lease);
});

test("reclaim traversal fails closed on cycles and observes cancellation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gpu-lock-cycle-"));
  const lockPath = await seedStaleLease(dir);
  const rootPath = reclaimRootPath(lockPath, "stale-lease");
  const marker = {
    schemaVersion: "1.0.0",
    reclaimId: "cycle",
    observedLeaseId: "stale-lease",
    ownerJobId: "dead-reclaimer",
    ownerStage: "reclaim",
    pid: 2147483647,
    acquiredAtMs: 0
  };
  await writeFile(rootPath, `${JSON.stringify(marker)}\n`);
  await writeFile(reclaimSuccessorPath(rootPath, marker.reclaimId), `${JSON.stringify(marker)}\n`);

  let observations = 0;
  await assert.rejects(
    acquireResourceLock({
      workspaceRoot: dir,
      lockPath,
      resource: "gpu",
      ownerJobId: "cycle-contender",
      ownerStage: "recovery",
      staleAfterMs: 1,
      hooks: {
        afterReclaimMarkerObserved() {
          observations += 1;
          if (observations > 2) throw Object.assign(new Error("cycle was not bounded"), { code: "unbounded_cycle" });
        }
      }
    }),
    error => error.code === "resource_locked"
  );
  assert.ok(observations <= 2);

  const cancelledDir = await mkdtemp(join(tmpdir(), "gpu-lock-cancel-"));
  const cancelledPath = await seedStaleLease(cancelledDir);
  const controller = new AbortController();
  await assert.rejects(
    acquireResourceLock({
      workspaceRoot: cancelledDir,
      lockPath: cancelledPath,
      resource: "gpu",
      ownerJobId: "cancelled-contender",
      ownerStage: "recovery",
      staleAfterMs: 1,
      signal: controller.signal,
      hooks: {
        beforeReclaimPermitPublish() { controller.abort(); }
      }
    }),
    error => error.code === "cancelled"
  );
  assert.equal(JSON.parse(await readFile(cancelledPath, "utf8")).leaseId, "stale-lease");
});

test("abort immediately after reclaim permit publication leaves the stale main lease untouched", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gpu-lock-post-permit-cancel-"));
  const lockPath = await seedStaleLease(dir);
  const rootPath = reclaimRootPath(lockPath, "stale-lease");
  const controller = new AbortController();
  await assert.rejects(
    acquireResourceLock({
      workspaceRoot: dir,
      lockPath,
      resource: "gpu",
      ownerJobId: "cancelled-after-publication",
      ownerStage: "recovery",
      staleAfterMs: 1,
      signal: controller.signal,
      hooks: {
        afterReclaimPermitPublished() { controller.abort(); }
      }
    }),
    error => error.code === "cancelled"
  );
  assert.equal(JSON.parse(await readFile(lockPath, "utf8")).leaseId, "stale-lease");
  await assert.rejects(readFile(rootPath, "utf8"), error => error.code === "ENOENT");
});

test("reclaim traversal has a strict depth bound", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gpu-lock-depth-"));
  const lockPath = await seedStaleLease(dir);
  const rootPath = reclaimRootPath(lockPath, "stale-lease");
  let targetPath = rootPath;
  for (let index = 0; index < 33; index += 1) {
    const reclaimId = `dead-${index}`;
    await writeFile(targetPath, `${JSON.stringify({
      schemaVersion: "1.0.0",
      reclaimId,
      observedLeaseId: "stale-lease",
      ownerJobId: "dead-job",
      ownerStage: "reclaim",
      pid: 2147483647,
      acquiredAtMs: 0
    })}\n`);
    targetPath = reclaimSuccessorPath(rootPath, reclaimId);
  }

  await assert.rejects(
    acquireResourceLock({
      workspaceRoot: dir,
      lockPath,
      resource: "gpu",
      ownerJobId: "depth-contender",
      ownerStage: "recovery",
      staleAfterMs: 1
    }),
    error => error.code === "resource_locked" && /too deep/.test(error.message)
  );
});

test("orphan immutable reclaim nodes are cleaned with live-node and removal bounds", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gpu-lock-orphan-nodes-"));
  const lockPath = join(dir, "exports", ".locks", "gpu.lock");
  await mkdir(join(dir, "exports", ".locks"), { recursive: true });
  const deadPaths = [];
  for (let index = 0; index < 4; index += 1) {
    const path = reclaimRootPath(lockPath, `retired-lease-${index}`);
    deadPaths.push(path);
    await writeFile(path, `${JSON.stringify({
      schemaVersion: "1.0.0",
      reclaimId: `dead-${index}`,
      observedLeaseId: `retired-lease-${index}`,
      ownerJobId: "dead-job",
      ownerStage: "reclaim",
      pid: 2147483647,
      acquiredAtMs: 0
    })}\n`);
    await utimes(path, new Date(0), new Date(0));
  }
  const livePath = reclaimRootPath(lockPath, "live-observed-lease");
  await writeFile(livePath, `${JSON.stringify({
    schemaVersion: "1.0.0",
    reclaimId: "live-node",
    observedLeaseId: "live-observed-lease",
    ownerJobId: "live-job",
    ownerStage: "reclaim",
    pid: process.pid,
    acquiredAtMs: 0
  })}\n`);
  await utimes(livePath, new Date(0), new Date(0));

  const lease = await acquireResourceLock({
    workspaceRoot: dir,
    lockPath,
    resource: "gpu",
    ownerJobId: "cleanup-job",
    ownerStage: "cleanup-stage",
    debrisRetentionMs: 0,
    debrisScanLimit: 32,
    debrisRemoveLimit: 2
  });
  const remainingDead = await Promise.all(deadPaths.map(path => readFile(path, "utf8").then(() => true, () => false)));
  assert.equal(remainingDead.filter(Boolean).length, 2);
  assert.equal(JSON.parse(await readFile(livePath, "utf8")).reclaimId, "live-node");
  await releaseResourceLock(lease);
});

test("retired unique lock debris cleanup is bounded", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gpu-lock-debris-"));
  const lockPath = join(dir, "exports", ".locks", "gpu.lock");
  await mkdir(join(dir, "exports", ".locks"), { recursive: true });
  const debris = Array.from({ length: 5 }, (_, index) => join(dir, "exports", ".locks", `gpu.lock.reclaim.stale-old-${index}.json`));
  for (const path of debris) {
    await writeFile(path, "{}\n");
    await utimes(path, new Date(0), new Date(0));
  }

  const lease = await acquireResourceLock({
    workspaceRoot: dir,
    lockPath,
    resource: "gpu",
    ownerJobId: "cleanup-job",
    ownerStage: "cleanup-stage",
    debrisRetentionMs: 0,
    debrisScanLimit: 5,
    debrisRemoveLimit: 2
  });
  const remaining = (await readdir(join(dir, "exports", ".locks"))).filter(name => name.startsWith("gpu.lock.reclaim.stale-old-"));
  assert.equal(remaining.length, 3);
  await releaseResourceLock(lease);
});

test("concurrent stale reclaim attempts produce exactly one live lease", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gpu-lock-reclaim-"));
  const lockPath = await seedStaleLease(dir);
  await writeFile(`${lockPath}.reclaim`, `${JSON.stringify({
    schemaVersion: "1.0.0",
    reclaimId: "orphaned-reclaimer",
    observedLeaseId: "stale-lease",
    ownerJobId: "orphaned-job",
    ownerStage: "orphaned-stage",
    pid: 2147483647,
    acquiredAtMs: 0
  })}\n`);

  const attempts = await Promise.allSettled([
    acquireResourceLock({ workspaceRoot: dir, lockPath, resource: "gpu", ownerJobId: "job-a", ownerStage: "stage-a", staleAfterMs: 1 }),
    acquireResourceLock({ workspaceRoot: dir, lockPath, resource: "gpu", ownerJobId: "job-b", ownerStage: "stage-b", staleAfterMs: 1 })
  ]);
  const winners = attempts.filter(result => result.status === "fulfilled");
  const losers = attempts.filter(result => result.status === "rejected");
  assert.equal(winners.length, 1);
  assert.equal(losers.length, 1);
  assert.equal(losers[0].reason.code, "resource_locked");
  await releaseResourceLock(winners[0].value);
});

test("repeated high-contention stale reclaim has exactly one winner", async () => {
  for (let round = 0; round < 12; round += 1) {
    const dir = await mkdtemp(join(tmpdir(), "gpu-lock-repeat-"));
    const lockPath = await seedStaleLease(dir);
    let reclaimPublications = 0;
    const attempts = await Promise.allSettled(
      Array.from({ length: 12 }, (_, contender) => acquireResourceLock({
        workspaceRoot: dir,
        lockPath,
        resource: "gpu",
        ownerJobId: `round-${round}-job-${contender}`,
        ownerStage: "contention",
        staleAfterMs: 1,
        hooks: {
          afterReclaimPermitPublished() { reclaimPublications += 1; }
        }
      }))
    );
    const winners = attempts.filter(result => result.status === "fulfilled");
    assert.equal(winners.length, 1, `round ${round}`);
    assert.ok(reclaimPublications >= 1, `round ${round} exercised the immutable reclaim protocol`);
    assert.ok(attempts.filter(result => result.status === "rejected").every(result => result.reason.code === "resource_locked"));
    await releaseResourceLock(winners[0].value);
  }
});

test("the vision critic and the text engine serialize on one shared gpu lease", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gpu-lock-ollama-shared-"));
  await mkdir(join(dir, "config", "model-locks"), { recursive: true });
  await writeFile(
    join(dir, "config", "model-locks", "ollama-gemma4-12b.json"),
    await readFile(join(process.cwd(), "config", "model-locks", "ollama-gemma4-12b.json"))
  );
  const lock = await loadOllamaModelLock(dir);
  const tagResponse = () => Response.json({ models: [{ name: lock.model, digest: lock.digest, size: lock.sizeBytes }] });

  const visionStarted = deferred();
  const releaseVision = deferred();
  const critic = createOllamaVisionCritic({
    baseUrl: "http://127.0.0.1:11434",
    lock,
    workspaceRoot: dir,
    fetchImpl: async url => {
      if (String(url).endsWith("/api/tags")) return tagResponse();
      visionStarted.resolve();
      await releaseVision.promise;
      return Response.json({ message: { content: JSON.stringify({ scores: { contextMatch: 8, focalCharacterMatch: 8, eraWardrobeMatch: 8, colorStyleMatch: 8 }, flags: { requiredFocalSubjectPresent: true, unexpectedFocalSubject: false, readableText: false, watermark: false, modernObject: false, severeAnatomyDefect: false, minorSafetyViolation: false, reservedTextRectClear: null, faceInTextRect: null, criticalObjectInTextRect: null, subjectPlacementMatch: null } }) } });
    }
  });

  const engine = createOllamaTextEngine({
    workspaceRoot: dir,
    hostConfig: { llm: { ollamaTextEnabled: true }, ollama: { baseUrl: "http://127.0.0.1:11434" } },
    fetchImpl: async url => {
      if (String(url).endsWith("/api/tags")) return tagResponse();
      return Response.json({ message: { content: JSON.stringify({ text: "x" }) } });
    }
  });
  const repairSchema = { type: "object", properties: { text: { type: "string" } }, required: ["text"] };

  const visionPending = critic.inspect({
    imageBytes: Buffer.from("image"),
    request: { render: { seed: 1701 }, identity: {}, story: {}, composition: {}, purpose: "scene" }
  });
  await visionStarted.promise;

  await assert.rejects(
    engine.generateJson({ jobId: "job-a", stageId: "segment_repair", targetId: "seg-001", system: "s", user: "u", schema: repairSchema }),
    error => error.code === "resource_locked"
  );

  releaseVision.resolve();
  const visionResult = await visionPending;
  assert.equal(visionResult.status, "ok");

  const textResult = await engine.generateJson({ jobId: "job-a", stageId: "segment_repair", targetId: "seg-001", system: "s", user: "u", schema: repairSchema });
  assert.equal(textResult.value.text, "x");
});
