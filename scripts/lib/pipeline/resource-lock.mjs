import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

function pidState(pid) {
  try {
    process.kill(pid, 0);
    return "alive";
  } catch (error) {
    return error.code === "ESRCH" ? "dead" : "indeterminate";
  }
}

function validateLockPath({ workspaceRoot, lockPath, resource }) {
  if (!/^[a-z0-9][a-z0-9-]{0,127}$/.test(resource)) {
    throw Object.assign(new Error("resource name is unsafe"), { code: "resource_lock_name_invalid" });
  }
  const expected = resolve(workspaceRoot, "exports", ".locks", `${resource}.lock`);
  if (resolve(lockPath) !== expected) {
    throw Object.assign(new Error(`resource lock path must equal ${expected}`), { code: "resource_lock_path_invalid" });
  }
}

async function createLease({ lockPath, resource, ownerJobId, ownerStage }) {
  const lease = { schemaVersion: "1.0.0", leaseId: randomUUID(), resource, ownerJobId, ownerStage, pid: process.pid, acquiredAtMs: Date.now(), lockPath };
  const handle = await open(lockPath, "wx");
  try {
    await handle.writeFile(`${JSON.stringify(lease)}\n`, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  return Object.freeze(lease);
}

async function readLeaseRecord(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return { leaseId: "unknown", acquiredAtMs: 0, pid: 0 };
  }
}

async function writeExclusiveRecord(path, record) {
  const handle = await open(path, "wx");
  try {
    await handle.writeFile(`${JSON.stringify(record)}\n`, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function reclaimableRecord(record, staleAfterMs) {
  return Date.now() - (record?.acquiredAtMs || 0) > staleAfterMs || pidState(record?.pid) === "dead";
}

async function restoreMovedReclaimMarker(reclaimPath, record) {
  try {
    await writeExclusiveRecord(reclaimPath, record);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
}

async function acquireReclaimMarker({ reclaimPath, resource, ownerJobId, ownerStage, observedLeaseId, staleAfterMs }) {
  const marker = Object.freeze({
    schemaVersion: "1.0.0",
    reclaimId: randomUUID(),
    observedLeaseId,
    ownerJobId,
    ownerStage,
    pid: process.pid,
    acquiredAtMs: Date.now()
  });
  try {
    await writeExclusiveRecord(reclaimPath, marker);
    return marker;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }

  const observedMarker = await readLeaseRecord(reclaimPath);
  if (!reclaimableRecord(observedMarker, staleAfterMs)) {
    throw Object.assign(new Error("resource reclaim already in progress"), {
      code: "resource_locked",
      reclaim: observedMarker
    });
  }

  const retiredPath = `${reclaimPath}.stale-${observedMarker.reclaimId || "unknown"}-${randomUUID()}.json`;
  let retired = false;
  try {
    await rename(reclaimPath, retiredPath);
    retired = true;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (!retired) {
    try {
      await writeExclusiveRecord(reclaimPath, marker);
      return marker;
    } catch (error) {
      if (error.code === "EEXIST") {
        throw Object.assign(new Error("resource reclaim acquired by another contender"), {
          code: "resource_locked",
          reclaim: await readLeaseRecord(reclaimPath)
        });
      }
      throw error;
    }
  }
  const retiredMarker = await readLeaseRecord(retiredPath);
  if (retiredMarker.reclaimId !== observedMarker.reclaimId) {
    await restoreMovedReclaimMarker(reclaimPath, retiredMarker);
    throw Object.assign(new Error("resource reclaim ownership changed during takeover"), {
      code: "resource_locked",
      reclaim: retiredMarker
    });
  }
  try {
    await writeExclusiveRecord(reclaimPath, marker);
    return marker;
  } catch (error) {
    if (error.code === "EEXIST") {
      throw Object.assign(new Error("resource reclaim acquired by another contender"), {
        code: "resource_locked",
        reclaim: await readLeaseRecord(reclaimPath)
      });
    }
    throw error;
  }
}

async function assertReclaimOwnership(reclaimPath, marker) {
  const current = await readLeaseRecord(reclaimPath);
  if (current.reclaimId !== marker.reclaimId || current.pid !== marker.pid) {
    throw Object.assign(new Error("resource reclaim ownership mismatch"), {
      code: "resource_locked",
      reclaim: current
    });
  }
}

async function releaseReclaimMarker(reclaimPath, marker) {
  const current = await readLeaseRecord(reclaimPath);
  if (current.reclaimId === marker.reclaimId && current.pid === marker.pid) {
    await rm(reclaimPath, { force: true });
  }
}

export async function acquireResourceLock({ workspaceRoot = process.cwd(), lockPath, resource, ownerJobId, ownerStage, signal, staleAfterMs = 3600000 }) {
  if (signal?.aborted) throw Object.assign(new Error("resource wait cancelled"), { code: "cancelled" });
  validateLockPath({ workspaceRoot, lockPath, resource });
  await mkdir(dirname(lockPath), { recursive: true });
  try {
    return await createLease({ lockPath, resource, ownerJobId, ownerStage });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const observed = await readLeaseRecord(lockPath);
    const reclaimPath = `${lockPath}.reclaim`;
    const reclaimMarker = await acquireReclaimMarker({
      reclaimPath,
      resource,
      ownerJobId,
      ownerStage,
      observedLeaseId: observed.leaseId,
      staleAfterMs: Math.max(staleAfterMs, 30000)
    });
    try {
      await assertReclaimOwnership(reclaimPath, reclaimMarker);
      const current = await readLeaseRecord(lockPath);
      const reclaimable = current.leaseId === observed.leaseId && reclaimableRecord(current, staleAfterMs);
      if (!reclaimable) {
        throw Object.assign(new Error(`resource owned by ${current.ownerJobId}:${current.ownerStage}`), { code: "resource_locked", current });
      }
      const evidencePath = join(dirname(lockPath), `${resource}.stale-${current.leaseId || "unknown"}-${randomUUID()}.json`);
      await rename(lockPath, evidencePath);
    } finally {
      await releaseReclaimMarker(reclaimPath, reclaimMarker);
    }
    if (signal?.aborted) throw Object.assign(new Error("resource wait cancelled"), { code: "cancelled" });
    try {
      return await createLease({ lockPath, resource, ownerJobId, ownerStage });
    } catch (raceError) {
      if (raceError.code === "EEXIST") {
        throw Object.assign(new Error("resource acquired by another contender"), { code: "resource_locked" });
      }
      throw raceError;
    }
  }
}

export async function releaseResourceLock(lease) {
  const current = JSON.parse(await readFile(lease.lockPath, "utf8"));
  if (current.leaseId !== lease.leaseId || current.pid !== process.pid) {
    throw Object.assign(new Error("resource lease ownership mismatch"), { code: "resource_lease_mismatch" });
  }
  await rm(lease.lockPath);
}

export async function withResourceLock(options, fn) {
  const lease = await acquireResourceLock(options);
  try {
    return await fn(lease);
  } finally {
    await releaseResourceLock(lease);
  }
}
