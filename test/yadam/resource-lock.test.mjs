import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { acquireResourceLock, releaseResourceLock } from "../../scripts/lib/pipeline/resource-lock.mjs";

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
