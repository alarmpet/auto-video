import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { acquireResourceLock, releaseResourceLock } from "../../scripts/lib/pipeline/resource-lock.mjs";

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
