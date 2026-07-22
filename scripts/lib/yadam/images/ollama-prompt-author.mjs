import {
  decideDisabledOllamaTextRoute,
  loadOllamaModelLock,
  normalizeOllamaLoopbackOrigin,
  validateOllamaModelLock
} from "./model-lock.mjs";

function promptAuthorError(code, message) {
  return Object.assign(new Error(message), { code });
}

export function isOllamaTextEnabled(hostConfig = {}) {
  return hostConfig?.llm?.ollamaTextEnabled === true;
}

export async function createOllamaPromptAuthor({
  baseUrl,
  workspaceRoot = process.cwd(),
  lock,
  model,
  hostConfig = {}
}) {
  const origin = normalizeOllamaLoopbackOrigin(baseUrl);
  const validatedLock = lock
    ? validateOllamaModelLock(lock)
    : await loadOllamaModelLock(workspaceRoot);
  if (model !== undefined && model !== validatedLock.model) {
    throw promptAuthorError("prompt_author_model_not_locked", "unlocked prompt author model");
  }
  const enabled = isOllamaTextEnabled(hostConfig);
  return Object.freeze({
    enabled,
    origin,
    model: validatedLock.model,
    modelLockHash: validatedLock.modelLockHash,
    routeDisabled(violation) {
      return decideDisabledOllamaTextRoute({ hostConfig, violation });
    }
  });
}
