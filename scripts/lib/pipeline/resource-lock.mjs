import { createHash, randomUUID } from "node:crypto";
import { dirname, basename, join, resolve } from "node:path";
import { link, mkdir, open, opendir, readFile, rename, rm, stat } from "node:fs/promises";

const DEFAULT_DEBRIS_RETENTION_MS = 24 * 60 * 60 * 1000;
const DEFAULT_DEBRIS_SCAN_LIMIT = 128;
const DEFAULT_DEBRIS_REMOVE_LIMIT = 8;
const MAX_DEBRIS_SCAN_LIMIT = 512;
const MAX_DEBRIS_REMOVE_LIMIT = 32;
const MAX_RECLAIM_CHAIN_DEPTH = 32;
const LEGACY_RESOURCE_BASENAME_LIMIT = 64;
const HASHED_RESOURCE_PREFIX_LENGTH = 16;

function pidState(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return "indeterminate";
  try {
    process.kill(pid, 0);
    return "alive";
  } catch (error) {
    return error.code === "ESRCH" ? "dead" : "indeterminate";
  }
}

function resourceLocked(message, details = {}) {
  return Object.assign(new Error(message), { code: "resource_locked", ...details });
}

function validateResource(resource) {
  if (!/^[a-z0-9][a-z0-9-]{0,127}$/.test(resource)) {
    throw Object.assign(new Error("resource name is unsafe"), { code: "resource_lock_name_invalid" });
  }
}

export function resourceLockPath(workspaceRoot, resource) {
  validateResource(resource);
  const filename = resource.length <= LEGACY_RESOURCE_BASENAME_LIMIT
    ? `${resource}.lock`
    : `${resource.slice(0, HASHED_RESOURCE_PREFIX_LENGTH)}-${markerKey(resource)}.lock`;
  return resolve(workspaceRoot, "exports", ".locks", filename);
}

function legacyResourceLockPath(workspaceRoot, resource) {
  return resolve(workspaceRoot, "exports", ".locks", `${resource}.lock`);
}

function validateLockPath({ workspaceRoot, lockPath, resource }) {
  const expected = resourceLockPath(workspaceRoot, resource);
  if (resolve(lockPath) !== expected) {
    throw Object.assign(new Error(`resource lock path must equal ${expected}`), { code: "resource_lock_path_invalid" });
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

async function callHook(hooks, name, details) {
  if (typeof hooks?.[name] === "function") await hooks[name](details);
}

async function removeCandidateBestEffort(path, candidateCleanupImpl) {
  try {
    await candidateCleanupImpl(path, { force: true });
  } catch {
    // A UUID candidate is never reused. Once its canonical hard link exists,
    // candidate debris cannot affect ownership and is reclaimed by the bounded
    // dead-candidate collector after the publisher exits.
  }
}

async function createLease({
  lockPath,
  resource,
  ownerJobId,
  ownerStage,
  hooks,
  candidateCleanupImpl,
  publishedCleanupImpl,
  publicationHookName = "afterLeaseCreated",
  leaseExtras
}) {
  const lease = Object.freeze({
    ...leaseExtras,
    schemaVersion: "1.0.0",
    leaseId: randomUUID(),
    resource,
    ownerJobId,
    ownerStage,
    pid: process.pid,
    acquiredAtMs: Date.now(),
    lockPath
  });
  const candidatePath = `${lockPath}.lease-candidate-${lease.leaseId}.json`;
  await writeExclusiveRecord(candidatePath, lease);
  let publicationError;
  try {
    // link() publishes a fully written record and, unlike rename() on POSIX,
    // never replaces an existing destination. The candidate is on the same
    // volume as the canonical lock, including on Windows/NTFS.
    await link(candidatePath, lockPath);
  } catch (error) {
    publicationError = error;
  }
  await removeCandidateBestEffort(candidatePath, candidateCleanupImpl);
  if (publicationError) throw publicationError;
  try {
    await callHook(hooks, publicationHookName, { lease });
  } catch (error) {
    try {
      // The canonical entry is still our immutable publication. Unlink it
      // exactly once; a replacement can appear only after this call returns,
      // and this failed publisher performs no later operation on the path.
      await publishedCleanupImpl(lockPath);
    } catch (cleanupError) {
      error.publicationCleanupError = cleanupError;
    }
    throw error;
  }
  return lease;
}

async function readLeaseRecord(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return { leaseId: "unknown", acquiredAtMs: 0, pid: 0 };
  }
}

async function readReclaimMarker(path) {
  try {
    const marker = JSON.parse(await readFile(path, "utf8"));
    if (
      marker?.schemaVersion !== "1.0.0" ||
      typeof marker.reclaimId !== "string" || !marker.reclaimId ||
      typeof marker.observedLeaseId !== "string" || !marker.observedLeaseId
    ) {
      throw new Error("invalid marker");
    }
    return marker;
  } catch (cause) {
    throw resourceLocked("resource reclaim marker is invalid", {
      reclaim: { reclaimId: "unknown", acquiredAtMs: 0, pid: 0 },
      cause
    });
  }
}

function reclaimableLease(record, staleAfterMs) {
  const acquiredAtMs = Number(record?.acquiredAtMs);
  const oldEnough = Number.isFinite(acquiredAtMs) && Date.now() - acquiredAtMs > staleAfterMs;
  return oldEnough && pidState(record?.pid) === "dead";
}

function throwLegacyResourceConflict({ legacy, legacyPath, staleAfterMs }) {
  if (reclaimableLease(legacy, staleAfterMs)) {
    throw Object.assign(new Error("stale legacy resource lock requires explicit migration"), {
      code: "resource_lock_migration_required",
      current: legacy,
      legacyPath
    });
  }
  throw resourceLocked(`legacy resource owned by ${legacy.ownerJobId}:${legacy.ownerStage}`, {
    current: legacy,
    legacyPath
  });
}

async function readLegacyResourceNamespace(legacyPath) {
  try {
    return JSON.parse(await readFile(legacyPath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw resourceLocked("legacy resource lock is indeterminate", {
      current: { leaseId: "unknown", acquiredAtMs: 0, pid: 0 },
      legacyPath
    });
  }
}

async function acquireLegacyResourceSentinel({
  workspaceRoot,
  lockPath,
  resource,
  ownerJobId,
  ownerStage,
  staleAfterMs,
  hooks,
  candidateCleanupImpl,
  publishedCleanupImpl
}) {
  const legacyPath = legacyResourceLockPath(workspaceRoot, resource);
  if (resolve(lockPath) === legacyPath) return null;
  const observed = await readLegacyResourceNamespace(legacyPath);
  await callHook(hooks, "afterLegacyNamespaceObserved", {
    exists: observed !== null,
    current: observed,
    legacyPath,
    lockPath
  });
  if (observed !== null) {
    throwLegacyResourceConflict({ legacy: observed, legacyPath, staleAfterMs });
  }

  try {
    return await createLease({
      lockPath: legacyPath,
      resource,
      ownerJobId,
      ownerStage,
      hooks,
      candidateCleanupImpl,
      publishedCleanupImpl,
      publicationHookName: "afterLegacySentinelCreated",
      leaseExtras: { namespaceSentinelFor: lockPath }
    });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }

  const raced = await readLegacyResourceNamespace(legacyPath);
  if (raced === null) {
    throw resourceLocked("legacy resource lock changed during sentinel publication", {
      current: { leaseId: "unknown", acquiredAtMs: 0, pid: 0 },
      legacyPath
    });
  }
  throwLegacyResourceConflict({ legacy: raced, legacyPath, staleAfterMs });
}

function markerKey(value) {
  return createHash("sha256").update(String(value)).digest("hex");
}

function reclaimRootPath(lockPath, observedLeaseId) {
  return `${lockPath}.reclaim-${markerKey(observedLeaseId)}.json`;
}

function reclaimSuccessorPath(rootPath, predecessor) {
  return `${rootPath}.after-${markerKey(predecessor.reclaimId)}.json`;
}

async function assertNoLiveLegacyReclaimer(lockPath) {
  const legacyPath = `${lockPath}.reclaim`;
  let legacy;
  try {
    legacy = JSON.parse(await readFile(legacyPath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw resourceLocked("legacy resource reclaim marker is indeterminate", {
      reclaim: { reclaimId: "unknown", acquiredAtMs: 0, pid: 0 }
    });
  }
  if (pidState(legacy?.pid) !== "dead") {
    throw resourceLocked("legacy resource reclaim already in progress", { reclaim: legacy });
  }
  // A dead legacy marker is intentionally left untouched. Older code reused
  // this shared pathname, so renaming/removing it after a read would recreate
  // the very stale-observation race this protocol avoids.
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw Object.assign(new Error("resource wait cancelled"), { code: "cancelled" });
}

async function acquireReclaimPermit({ lockPath, ownerJobId, ownerStage, observedLeaseId, hooks, signal, candidateCleanupImpl, publishedCleanupImpl }) {
  const marker = Object.freeze({
    schemaVersion: "1.0.0",
    reclaimId: randomUUID(),
    observedLeaseId,
    ownerJobId,
    ownerStage,
    pid: process.pid,
    acquiredAtMs: Date.now()
  });
  const candidatePath = `${lockPath}.reclaim-candidate-${marker.reclaimId}.json`;
  const rootPath = reclaimRootPath(lockPath, observedLeaseId);
  const predecessors = [];
  const visitedPaths = new Set();
  const visitedReclaimIds = new Set();
  let targetPath = rootPath;
  await writeExclusiveRecord(candidatePath, marker);
  let result;
  let publicationError;
  try {
    for (;;) {
      throwIfAborted(signal);
      if (visitedPaths.has(targetPath)) {
        throw resourceLocked("resource reclaim chain contains a cycle");
      }
      await callHook(hooks, "beforeReclaimPermitPublish", {
        marker,
        path: targetPath,
        predecessor: predecessors.at(-1)?.marker ?? null
      });
      throwIfAborted(signal);
      try {
        await link(candidatePath, targetPath);
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        const existing = await readReclaimMarker(targetPath);
        await callHook(hooks, "afterReclaimMarkerObserved", { marker: existing, path: targetPath, contender: marker });
        if (existing.observedLeaseId !== observedLeaseId) {
          throw resourceLocked("resource reclaim marker targets another lease", { reclaim: existing });
        }
        if (pidState(existing.pid) !== "dead") {
          throw resourceLocked("resource reclaim already in progress", { reclaim: existing });
        }
        if (
          predecessors.length >= MAX_RECLAIM_CHAIN_DEPTH ||
          visitedReclaimIds.has(existing.reclaimId)
        ) {
          throw resourceLocked("resource reclaim chain is malformed or too deep", { reclaim: existing });
        }
        visitedPaths.add(targetPath);
        visitedReclaimIds.add(existing.reclaimId);
        predecessors.push(Object.freeze({ marker: existing, path: targetPath }));
        targetPath = reclaimSuccessorPath(rootPath, existing);
        continue;
      }
      try {
        await callHook(hooks, "afterReclaimPermitPublished", { marker, path: targetPath, predecessors });
      } catch (error) {
        try {
          // Like a main lease, this occupied immutable slot is still ours.
          // Remove it exactly once before losing the only permit token.
          await publishedCleanupImpl(targetPath);
        } catch (cleanupError) {
          error.publicationCleanupError = cleanupError;
        }
        throw error;
      }
      result = Object.freeze({ marker, path: targetPath, predecessors: Object.freeze([...predecessors]) });
      break;
    }
  } catch (error) {
    publicationError = error;
  }
  await removeCandidateBestEffort(candidatePath, candidateCleanupImpl);
  if (publicationError) throw publicationError;
  return result;
}

async function releaseReclaimPermit(permit, hooks) {
  let hookError;
  try {
    await callHook(hooks, "beforeReclaimPermitRelease", permit);
  } catch (error) {
    hookError = error;
  }
  // Reclaim nodes are immutable: contenders can only create the absent slot
  // or create a deterministic successor. Therefore the occupied path cannot
  // be replaced before this unlink, and no read-then-rm ownership CAS is used.
  await rm(permit.path);
  try {
    await callHook(hooks, "afterReclaimPermitReleased", permit);
  } catch (error) {
    if (!hookError) hookError = error;
  }
  if (hookError) throw hookError;
}

async function cleanupDeadReclaimPredecessors(permit) {
  let removed = 0;
  for (const predecessor of permit.predecessors) {
    if (removed >= DEFAULT_DEBRIS_REMOVE_LIMIT) break;
    // The slot is still occupied by the exact dead predecessor observed while
    // walking the immutable chain. No protocol actor replaces occupied slots;
    // a delayed contender can publish only after this unlink has returned.
    await rm(predecessor.path, { force: true });
    removed += 1;
  }
}

function boundedInteger(value, fallback, maximum) {
  if (!Number.isInteger(value) || value < 0) return fallback;
  return Math.min(value, maximum);
}

async function cleanupRetiredDebris({
  lockPath,
  resource,
  retentionMs = DEFAULT_DEBRIS_RETENTION_MS,
  scanLimit = DEFAULT_DEBRIS_SCAN_LIMIT,
  removeLimit = DEFAULT_DEBRIS_REMOVE_LIMIT
}) {
  const boundedScanLimit = boundedInteger(scanLimit, DEFAULT_DEBRIS_SCAN_LIMIT, MAX_DEBRIS_SCAN_LIMIT);
  const boundedRemoveLimit = boundedInteger(removeLimit, DEFAULT_DEBRIS_REMOVE_LIMIT, MAX_DEBRIS_REMOVE_LIMIT);
  if (boundedScanLimit === 0 || boundedRemoveLimit === 0) return;
  const directory = dirname(lockPath);
  const lockName = basename(lockPath);
  let scanned = 0;
  let removed = 0;
  let handle;
  try {
    let currentLease;
    try {
      currentLease = JSON.parse(await readFile(lockPath, "utf8"));
    } catch (error) {
      currentLease = error.code === "ENOENT" ? null : undefined;
    }
    handle = await opendir(directory);
    for await (const entry of handle) {
      if (scanned >= boundedScanLimit || removed >= boundedRemoveLimit) break;
      scanned += 1;
      if (!entry.isFile()) continue;
      const isEvidence = entry.name.startsWith(`${resource}.stale-`) && entry.name.endsWith(".json");
      const isLegacyRetiredMarker = entry.name.startsWith(`${lockName}.reclaim.stale-`) && entry.name.endsWith(".json");
      const isUniqueCandidate =
        entry.name.startsWith(`${lockName}.lease-candidate-`) ||
        entry.name.startsWith(`${lockName}.reclaim-candidate-`);
      const isImmutableReclaimNode =
        entry.name.startsWith(`${lockName}.reclaim-`) &&
        !entry.name.startsWith(`${lockName}.reclaim-candidate-`) &&
        entry.name.endsWith(".json");
      if (!isEvidence && !isLegacyRetiredMarker && !isUniqueCandidate && !isImmutableReclaimNode) continue;
      const path = join(directory, entry.name);
      const info = await stat(path).catch(() => null);
      if (!info || Date.now() - info.mtimeMs <= Math.max(0, retentionMs)) continue;
      if (isUniqueCandidate) {
        const candidate = await readLeaseRecord(path);
        if (pidState(candidate.pid) !== "dead") continue;
      }
      if (isImmutableReclaimNode) {
        let reclaim;
        try {
          reclaim = await readReclaimMarker(path);
        } catch {
          continue;
        }
        if (pidState(reclaim.pid) !== "dead") continue;
        if (currentLease === undefined || currentLease?.leaseId === reclaim.observedLeaseId) continue;
      }
      await rm(path, { force: true });
      removed += 1;
    }
  } catch {
    // Debris collection is best-effort and cannot participate in ownership.
  } finally {
    await handle?.close().catch(() => {});
  }
}

/*
Reclaim invariants and the relevant interleavings:

1. A reclaim record is fully written at a UUID candidate path before link()
   publishes it into an absent immutable election slot. link() never replaces.
2. No contender renames, restores, or removes a record owned by another
   contender. A dead owner is bypassed by a deterministic successor slot.
3. A permit owner unlinks its own still-occupied slot directly. There is no
   identity-read/unlink gap in which a replacement can be deleted.
4. A stale main lease is moved only while its PID is proven dead, its age is
   above the lease threshold, and this contender owns the only live permit for
   that leaseId. The dead lease owner cannot release it, same-lease reclaimers
   cannot pass the live permit, and fresh acquisition cannot replace an
   existing main path. Those invariants make the final read/rename safe; this
   code does not claim that Node provides filesystem compare-and-swap.
5. If a reclaimer crashes, its immutable node remains. The next contender
   proves that PID dead and atomically elects one successor immediately; it
   does not wait for the main lease's five-minute/hour timeout.
6. After the main lease has moved, a winner removes at most eight proven-dead
   predecessor nodes. Delayed contenders may publish only after each unlink;
   the winner never acts on those paths again.

Reviewer A/B interleaving: after A publishes its successor to stale M, B's
stale observation can only lead it to the same occupied successor path. B's
link fails with EEXIST and B reads A as live; it cannot move A. If A unlinks
its slot after moving M, B may publish afterward, but A has no later operation
on that pathname and therefore cannot delete B's replacement.
*/
async function acquireCanonicalResourceLock({
  workspaceRoot = process.cwd(),
  lockPath,
  resource,
  ownerJobId,
  ownerStage,
  signal,
  staleAfterMs = 3600000,
  hooks,
  debrisRetentionMs,
  debrisScanLimit,
  debrisRemoveLimit,
  candidateCleanupImpl = rm,
  publishedCleanupImpl = rm
}) {
  throwIfAborted(signal);
  validateLockPath({ workspaceRoot, lockPath, resource });
  await mkdir(dirname(lockPath), { recursive: true });
  await cleanupRetiredDebris({
    lockPath,
    resource,
    retentionMs: debrisRetentionMs,
    scanLimit: debrisScanLimit,
    removeLimit: debrisRemoveLimit
  });
  try {
    return await createLease({ lockPath, resource, ownerJobId, ownerStage, hooks, candidateCleanupImpl, publishedCleanupImpl });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }

  const observed = await readLeaseRecord(lockPath);
  if (!reclaimableLease(observed, staleAfterMs)) {
    throw resourceLocked(`resource owned by ${observed.ownerJobId}:${observed.ownerStage}`, { current: observed });
  }
  await assertNoLiveLegacyReclaimer(lockPath);
  const permit = await acquireReclaimPermit({
    lockPath,
    ownerJobId,
    ownerStage,
    observedLeaseId: observed.leaseId,
    hooks,
    signal,
    candidateCleanupImpl,
    publishedCleanupImpl
  });
  try {
    throwIfAborted(signal);
    const current = await readLeaseRecord(lockPath);
    if (current.leaseId !== observed.leaseId || !reclaimableLease(current, staleAfterMs)) {
      throw resourceLocked(`resource owned by ${current.ownerJobId}:${current.ownerStage}`, { current });
    }
    const evidencePath = join(dirname(lockPath), `${resource}.stale-${current.leaseId || "unknown"}-${randomUUID()}.json`);
    await rename(lockPath, evidencePath);
    await callHook(hooks, "afterStaleLeaseMoved", { observed, current, evidencePath, permit });
    await cleanupDeadReclaimPredecessors(permit);
  } finally {
    await releaseReclaimPermit(permit, hooks);
  }

  throwIfAborted(signal);
  try {
    return await createLease({ lockPath, resource, ownerJobId, ownerStage, hooks, candidateCleanupImpl, publishedCleanupImpl });
  } catch (error) {
    if (error.code === "EEXIST") {
      throw resourceLocked("resource acquired by another contender");
    }
    throw error;
  }
}

async function releaseSingleResourceLock(lease) {
  const current = JSON.parse(await readFile(lease.lockPath, "utf8"));
  if (current.leaseId !== lease.leaseId || current.pid !== process.pid) {
    throw Object.assign(new Error("resource lease ownership mismatch"), { code: "resource_lease_mismatch" });
  }
  // A live main lease cannot be reclaimed. Once this unlink returns, a new
  // lease may be published, but no pending operation targets the pathname.
  await rm(lease.lockPath);
}

export async function acquireResourceLock(options) {
  const workspaceRoot = options.workspaceRoot ?? process.cwd();
  const { lockPath, resource, ownerJobId, ownerStage } = options;
  const staleAfterMs = options.staleAfterMs ?? 3600000;
  const candidateCleanupImpl = options.candidateCleanupImpl ?? rm;
  const publishedCleanupImpl = options.publishedCleanupImpl ?? rm;
  throwIfAborted(options.signal);
  validateLockPath({ workspaceRoot, lockPath, resource });
  await mkdir(dirname(lockPath), { recursive: true });

  const legacySentinel = await acquireLegacyResourceSentinel({
    workspaceRoot,
    lockPath,
    resource,
    ownerJobId,
    ownerStage,
    staleAfterMs,
    hooks: options.hooks,
    candidateCleanupImpl,
    publishedCleanupImpl
  });
  try {
    const lease = await acquireCanonicalResourceLock({
      ...options,
      workspaceRoot,
      staleAfterMs,
      candidateCleanupImpl,
      publishedCleanupImpl
    });
    return legacySentinel ? Object.freeze({ ...lease, legacySentinel }) : lease;
  } catch (error) {
    if (legacySentinel) {
      try {
        await releaseSingleResourceLock(legacySentinel);
      } catch (rollbackError) {
        error.legacySentinelRollbackError = rollbackError;
      }
    }
    throw error;
  }
}

export async function releaseResourceLock(lease) {
  await releaseSingleResourceLock(lease);
  if (lease.legacySentinel) await releaseSingleResourceLock(lease.legacySentinel);
}

export async function withResourceLock(options, fn) {
  const lease = await acquireResourceLock(options);
  try {
    return await fn(lease);
  } finally {
    await releaseResourceLock(lease);
  }
}
