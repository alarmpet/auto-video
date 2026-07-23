// scripts/lib/yadam/script-validators.mjs
import { renderFinalText } from "./canonical-script.mjs";

function splitSentences(text) {
  return text.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean);
}

function getNarrationOnly(text) {
  return text.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('"') && !l.startsWith('“'));
}

export function checkHanja(text) {
  const matches = text.match(/[\u4e00-\u9fff]/g) || [];
  return { passed: matches.length === 0, violations: matches.map(m => `Hanja character: ${m}`) };
}

export function checkMeta(text) {
  const patterns = [
    /^\[.*?\]\s*\w*$/u,
    /^【.*?】\s*\w*$/u,
    /^챕터\s*\d+.*$/u,
    /^제\s*\d+\s*장.*$/u,
    /^\d+\s*장\s+.*$/u,
    /^---+$u/,
    /^\*\*\*+$/u,
    /^===+$/u
  ];
  const violations = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    patterns.forEach(p => {
      if (p.test(trimmed)) {
        violations.push(`Line ${idx + 1} has meta info: ${trimmed}`);
      }
    });
  });
  return { passed: violations.length === 0, violations };
}

export function checkQuotePairs(text) {
  const smartOpen = (text.match(/“/g) || []).length;
  const smartClose = (text.match(/”/g) || []).length;
  const standardQuotes = (text.match(/"/g) || []).length;
  
  const violations = [];
  if (smartOpen !== smartClose) {
    violations.push(`Smart quotes mismatch: open ${smartOpen} vs close ${smartClose}`);
  }
  if (standardQuotes % 2 !== 0) {
    violations.push(`Standard quotes are odd: ${standardQuotes}`);
  }
  return { passed: violations.length === 0, violations };
}

export function checkAdjacentSameDialogue(text) {
  const dialogues = Array.from(text.matchAll(/[“"]([^”"]+)[”"]/g)).map(m => m[1].trim());
  const violations = [];
  for (let i = 1; i < dialogues.length; i++) {
    if (dialogues[i] === dialogues[i - 1]) {
      violations.push(`Adjacent same dialogue: "${dialogues[i]}"`);
    }
  }
  return { passed: violations.length === 0, violations };
}

export function checkSeumnida3(text) {
  const narration = getNarrationOnly(text);
  const violations = [];
  let consecutive = 0;
  for (const line of narration) {
    const sentences = splitSentences(line);
    for (const s of sentences) {
      if (s.endsWith("습니다") || s.endsWith("습니다.")) {
        consecutive++;
        if (consecutive >= 3) {
          violations.push(`Three consecutive "습니다": ${s}`);
        }
      } else {
        consecutive = 0;
      }
    }
  }
  return { passed: violations.length === 0, violations };
}

export function checkEndingRepeat(text) {
  const narration = getNarrationOnly(text);
  const endings = ["지요", "어요", "을까요", "군요", "네요", "습니다"];
  const violations = [];
  const sentenceEndings = [];
  
  for (const line of narration) {
    for (const s of splitSentences(line)) {
      let matched = "other";
      for (const end of endings) {
        if (s.endsWith(end) || s.endsWith(end + ".")) {
          matched = end;
          break;
        }
      }
      sentenceEndings.push({ text: s, end: matched });
    }
  }

  let consecutive = 1;
  for (let i = 1; i < sentenceEndings.length; i++) {
    if (sentenceEndings[i].end === sentenceEndings[i - 1].end && sentenceEndings[i].end !== "other") {
      consecutive++;
      if (consecutive >= 3) {
        violations.push(`Ending "${sentenceEndings[i].end}" repeated 3 times consecutive: ${sentenceEndings[i].text}`);
      }
    } else {
      consecutive = 1;
    }
  }
  return { passed: violations.length === 0, violations };
}

export function checkDerogatory(text) {
  const insultPattern = /(?:이|저|그|계집|같은|미친|어린|독한)\s*년(?![가-힣])/gu;
  const matches = text.match(insultPattern) || [];
  const passed = matches.length <= 2;
  return {
    passed,
    violations: passed ? [] : [`Derogatory term limit exceeded: found ${matches.length} times`]
  };
}

export function checkDialogueRatio(text) {
  const dialogues = Array.from(text.matchAll(/[“"]([^”"]+)[”"]/g)).map(m => m[0]);
  const dialogueChars = dialogues.reduce((sum, d) => sum + d.length, 0);
  const totalChars = text.length;
  const ratio = totalChars > 0 ? dialogueChars / totalChars : 0;
  const passed = ratio >= 0.35;
  return {
    passed,
    violations: passed ? [] : [`Dialogue ratio ${Math.round(ratio * 100)}% is below 35%`]
  };
}

export function checkNarration500(text) {
  const blocks = text.split(/[“"][^”"]+[”"]/g);
  const violations = [];
  blocks.forEach((b, idx) => {
    const len = b.trim().length;
    if (len > 500) {
      violations.push(`Narration block ${idx + 1} exceeds 500 characters: ${len} chars`);
    }
  });
  return { passed: violations.length === 0, violations };
}

export function checkDoubleConjunction(text) {
  const sentences = splitSentences(text);
  const patterns = [
    { regex: /그렇다면.*면/u, label: "이중 조건절" },
    { regex: /그리고.*그리고/u, label: "그리고 반복" },
    { regex: /그래서.*그래서/u, label: "그래서 반복" },
    { regex: /하지만.*하지만/u, label: "하지만 반복" }
  ];
  const violations = [];
  sentences.forEach(s => {
    patterns.forEach(p => {
      if (p.regex.test(s)) {
        violations.push(`${p.label}: ${s}`);
      }
    });
  });
  return { passed: violations.length === 0, violations };
}

export function checkTimeRedundancy(text) {
  const timeGroups = [
    ["삼 년", "3년", "봄이 세 번", "세 해"],
    ["일 년", "1년", "한 해"],
    ["하루", "한 날"]
  ];
  const violations = [];
  timeGroups.forEach(group => {
    const positions = [];
    group.forEach(term => {
      let idx = text.indexOf(term);
      while (idx !== -1) {
        positions.push({ pos: idx, term });
        idx = text.indexOf(term, idx + 1);
      }
    });
    positions.sort((a, b) => a.pos - b.pos);
    for (let i = 1; i < positions.length; i++) {
      if (positions[i].pos - positions[i - 1].pos < 200) {
        violations.push(`Time redundancy: "${positions[i - 1].term}" and "${positions[i].term}" within 200 chars`);
      }
    }
  });
  return { passed: violations.length === 0, violations };
}

export function checkLongSentences(text) {
  const sentences = splitSentences(text);
  const longCount = sentences.filter(s => s.length > 25).length;
  const ratio = sentences.length > 0 ? longCount / sentences.length : 0;
  const passed = ratio <= 0.20;
  return {
    passed,
    violations: passed ? [] : [`Too many long sentences: ${longCount}/${sentences.length} (${Math.round(ratio * 100)}%)`]
  };
}

function evaluateLegacyChecks(text) {
  const checks = [
    { name: "Hanja check", res: checkHanja(text) },
    { name: "Meta info check", res: checkMeta(text) },
    { name: "Smart quotes check", res: checkQuotePairs(text) },
    { name: "Adjacent same dialogue check", res: checkAdjacentSameDialogue(text) },
    { name: "습니다 3연속 check", res: checkSeumnida3(text) },
    { name: "Ending repeat check", res: checkEndingRepeat(text) },
    { name: "Derogatory terms limit check", res: checkDerogatory(text) },
    { name: "Dialogue ratio check", res: checkDialogueRatio(text) },
    { name: "Narration 500 chars limit check", res: checkNarration500(text) },
    { name: "Double conjunction check", res: checkDoubleConjunction(text) },
    { name: "Time redundancy check", res: checkTimeRedundancy(text) },
    { name: "Long sentences check", res: checkLongSentences(text) }
  ];

  const allPassed = checks.every(c => c.res.passed);
  return {
    gateStatus: allPassed ? "pass" : "warning",
    checks: checks.map(c => ({
      name: c.name,
      passed: c.res.passed,
      violations: c.res.violations
    }))
  };
}

const LEGACY_SCRIPT_QA = {
  dialogueRatioMin: 0.35,
  endingRepeatLimit: 3,
  endings: ["지요", "어요", "을까요", "군요", "네요", "습니다"],
  derogatoryMax: 2,
  longSentenceChars: 25,
  longSentenceRatioMax: 0.20,
  narrationBlockMax: 500,
  timeRedundancyWindowChars: 200
};

const CHECK_NAMES = {
  hanja: "Hanja check",
  meta: "Meta info check",
  quote_pair: "Smart quotes check",
  adjacent_same_dialogue: "Adjacent same dialogue check",
  seumnida_3: "습니다 3연속 check",
  ending_repeat: "Ending repeat check",
  derogatory: "Derogatory terms limit check",
  dialogue_ratio: "Dialogue ratio check",
  narration_block: "Narration 500 chars limit check",
  double_conjunction: "Double conjunction check",
  time_redundancy: "Time redundancy check",
  long_sentence: "Long sentences check",
  cross_segment_ngram: "Cross-segment n-gram boundary check"
};

/**
 * Tokenize for cross-segment n-gram comparison (Korean/Latin mixed).
 * @param {string} text
 * @returns {string[]}
 */
export function tokenizeForNgram(text) {
  return String(text || "")
    .normalize("NFKC")
    .replace(/["'`“”‘’]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .map(t => t.trim())
    .filter(t => t.length >= 2);
}

/**
 * Build n-gram set from a token list.
 * @param {string[]} tokens
 * @param {number} n
 * @returns {Set<string>}
 */
export function ngramSet(tokens, n = 5) {
  const out = new Set();
  if (!Array.isArray(tokens) || tokens.length < n) return out;
  for (let i = 0; i <= tokens.length - n; i += 1) {
    out.add(tokens.slice(i, i + n).join(" "));
  }
  return out;
}

/**
 * Cross-validate adjacent segments for shared 5-grams near segment boundaries.
 * Detects phrase echo that global whole-script minCount thresholds miss.
 *
 * @param {Array<{segmentId?: string|null, sceneId?: string|null, sourceText?: string, sentences?: Array<{text:string}>}>} indexedScenes
 * @param {{ n?: number, boundaryTokens?: number, maxHitsPerBoundary?: number }} [options]
 * @returns {Array<{checkId:string, segmentId:string|null, sceneId:string|null, sentenceIndex:number|null, severity:string, message:string}>}
 */
export function checkCrossSegmentNgramBoundary(indexedScenes, options = {}) {
  const n = Number.isFinite(options.n) ? options.n : 5;
  const boundaryTokens = Number.isFinite(options.boundaryTokens) ? options.boundaryTokens : 80;
  const maxHitsPerBoundary = Number.isFinite(options.maxHitsPerBoundary) ? options.maxHitsPerBoundary : 3;

  // Preserve first-seen order of segments
  const segmentOrder = [];
  const bySegment = new Map();
  for (const scene of indexedScenes || []) {
    const segId = scene?.segmentId;
    if (segId == null || segId === "") continue;
    if (!bySegment.has(segId)) {
      bySegment.set(segId, []);
      segmentOrder.push(segId);
    }
    bySegment.get(segId).push(scene);
  }
  if (segmentOrder.length < 2) return [];

  const violations = [];
  for (let i = 1; i < segmentOrder.length; i += 1) {
    const prevId = segmentOrder[i - 1];
    const currId = segmentOrder[i];
    const prevScenes = bySegment.get(prevId) || [];
    const currScenes = bySegment.get(currId) || [];
    if (!prevScenes.length || !currScenes.length) continue;

    const prevText = prevScenes.map(s => s.sourceText || "").join("\n");
    const currText = currScenes.map(s => s.sourceText || "").join("\n");
    const prevTokens = tokenizeForNgram(prevText);
    const currTokens = tokenizeForNgram(currText);
    const prevTail = prevTokens.slice(-boundaryTokens);
    const currHead = currTokens.slice(0, boundaryTokens);
    const prevGrams = ngramSet(prevTail, n);
    const currGrams = ngramSet(currHead, n);

    const shared = [];
    for (const gram of currGrams) {
      if (prevGrams.has(gram)) shared.push(gram);
      if (shared.length >= maxHitsPerBoundary) break;
    }
    if (!shared.length) continue;

    const firstCurr = currScenes[0];
    for (const phrase of shared) {
      violations.push({
        checkId: "cross_segment_ngram",
        segmentId: currId,
        sceneId: firstCurr.sceneId ?? null,
        sentenceIndex: 0,
        severity: "warning",
        message: `Cross-segment ${n}-gram echo at boundary ${prevId}→${currId}: "${phrase}"`
      });
    }
  }
  return violations;
}

function indexSentences(sourceText) {
  const text = String(sourceText || "");
  const sentences = [];
  const delimiter = /(?<=[.!?])\s+|\n+/gu;
  let sentenceStart = 0;

  const appendSentence = sentenceEnd => {
    const raw = text.slice(sentenceStart, sentenceEnd);
    const value = raw.trim();
    if (!value) return;
    const leadingWhitespace = raw.length - raw.trimStart().length;
    sentences.push({
      text: value,
      start: sentenceStart + leadingWhitespace,
      end: sentenceStart + leadingWhitespace + value.length
    });
  };

  for (const match of text.matchAll(delimiter)) {
    appendSentence(match.index);
    sentenceStart = match.index + match[0].length;
  }
  appendSentence(text.length);
  return sentences;
}

function sentenceIndexAt(sentences, offset) {
  const index = sentences.findIndex(sentence => offset >= sentence.start && offset < sentence.end);
  if (index !== -1) return index;
  const followingIndex = sentences.findIndex(sentence => sentence.start >= offset);
  if (followingIndex !== -1) return followingIndex;
  return sentences.length ? sentences.length - 1 : null;
}

function buildRenderedSceneIndex(scenes) {
  const sceneRows = scenes || [];
  let renderedOffset = 0;
  const indexedScenes = sceneRows.map((scene, sceneIndex) => {
    const sourceText = String(scene.sourceText ?? "").normalize("NFC").trim();
    const indexedScene = {
      ...scene,
      sourceText,
      sentences: indexSentences(sourceText),
      renderedStart: renderedOffset,
      renderedEnd: renderedOffset + sourceText.length
    };
    renderedOffset = indexedScene.renderedEnd + (sceneIndex < sceneRows.length - 1 ? 2 : 0);
    return indexedScene;
  });
  const text = renderFinalText(indexedScenes.map(scene => ({ text: scene.sourceText })));

  return {
    indexedScenes,
    text,
    locationAt(offset) {
      const scene = indexedScenes.find(candidate => offset >= candidate.renderedStart && offset < candidate.renderedEnd);
      if (!scene) return null;
      const sourceOffset = offset - scene.renderedStart;
      return { scene, sentenceIndex: sentenceIndexAt(scene.sentences, sourceOffset) };
    },
    actionableLocationAt(offset) {
      const exact = this.locationAt(offset);
      if (exact) return exact;

      // Canonical separators still count toward legacy thresholds. When a
      // threshold lands on one, attribute it to the next non-empty source;
      // only fall back to the previous source when there is no next source.
      const next = indexedScenes.find(candidate => candidate.renderedStart >= offset && candidate.renderedEnd > candidate.renderedStart);
      if (next) return this.locationAt(next.renderedStart);
      const previous = indexedScenes.findLast(candidate => candidate.renderedEnd <= offset && candidate.renderedEnd > candidate.renderedStart);
      return previous ? this.locationAt(previous.renderedEnd - 1) : null;
    }
  };
}

function renderedNarrationSentences(renderedIndex) {
  const rows = [];
  let lineStart = 0;
  while (lineStart <= renderedIndex.text.length) {
    const newlineOffset = renderedIndex.text.indexOf("\n", lineStart);
    const rawLine = newlineOffset === -1 ? renderedIndex.text.slice(lineStart) : renderedIndex.text.slice(lineStart, newlineOffset);
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('"') && !trimmed.startsWith("\u201C")) {
      for (const sentence of indexSentences(line)) {
        const location = renderedIndex.locationAt(lineStart + sentence.start);
        if (location) rows.push({ scene: location.scene, sentence, sentenceIndex: location.sentenceIndex });
      }
    }
    if (newlineOffset === -1) break;
    lineStart = newlineOffset + 1;
  }
  return rows;
}

function makeViolation(checkId, scene, sentenceIndex, message) {
  return {
    checkId,
    segmentId: scene?.segmentId ?? null,
    sceneId: scene?.sceneId ?? null,
    sentenceIndex: sentenceIndex ?? null,
    severity: "warning",
    message
  };
}

function buildCheck(checkId, violations) {
  return { name: CHECK_NAMES[checkId], passed: violations.length === 0, violations };
}

function makeRenderedViolation(checkId, renderedIndex, offset, message) {
  const location = renderedIndex.locationAt(offset);
  return makeViolation(checkId, location?.scene ?? null, location?.sentenceIndex ?? null, message);
}

function endingFor(sentence, endings) {
  for (const ending of endings) {
    if (sentence.endsWith(ending) || sentence.endsWith(`${ending}.`)) return ending;
  }
  return null;
}

function quotePairMismatches(text) {
  const smartOpenOffsets = Array.from(text.matchAll(/“/gu), match => match.index);
  const smartCloseOffsets = Array.from(text.matchAll(/”/gu), match => match.index);
  const smartOpens = smartOpenOffsets.length;
  const smartCloses = smartCloseOffsets.length;
  const standardQuotes = Array.from(text.matchAll(/"/gu), match => match.index);

  const mismatches = [];
  if (smartOpens !== smartCloses) {
    mismatches.push({
      message: `Smart quotes mismatch: open ${smartOpens} vs close ${smartCloses}`,
      offset: smartOpens > smartCloses ? smartOpenOffsets.at(-1) : smartCloseOffsets[0]
    });
  }
  if (standardQuotes.length % 2 !== 0) {
    mismatches.push({ message: `Standard quotes are odd: ${standardQuotes.length}`, offset: standardQuotes.at(-1) ?? 0 });
  }
  return mismatches;
}

/**
 * Runs QA against scene records while retaining the location of local violations.
 */
export function performSceneChecks(scenes, scriptQa = {}) {
  if (scriptQa === LEGACY_SCRIPT_QA && scenes?.length === 1 && scenes[0]?.segmentId === null && scenes[0]?.sceneId === null) {
    const legacy = evaluateLegacyChecks(scenes[0].sourceText);
    const checkIds = ["hanja", "meta", "quote_pair", "adjacent_same_dialogue", "seumnida_3", "ending_repeat", "derogatory", "dialogue_ratio", "narration_block", "double_conjunction", "time_redundancy", "long_sentence"];
    const scene = { ...scenes[0], sentences: indexSentences(scenes[0].sourceText) };
    const checks = legacy.checks.map((check, index) => ({
      name: check.name,
      passed: check.passed,
      violations: check.violations.map(message => makeViolation(checkIds[index], scene, null, message))
    }));
    return { gateStatus: legacy.gateStatus, checks, violations: checks.flatMap(check => check.violations) };
  }
  const config = { ...LEGACY_SCRIPT_QA, ...scriptQa };
  const renderedIndex = buildRenderedSceneIndex(scenes);
  const { indexedScenes, text: allText } = renderedIndex;
  const flattened = indexedScenes.flatMap(scene => scene.sentences.map((sentence, sentenceIndex) => ({ scene, sentence, sentenceIndex })));
  const checks = [];

  const hanja = [];
  for (const row of flattened) {
    for (const character of row.sentence.text.match(/[\u4e00-\u9fff]/gu) || []) {
      hanja.push(makeViolation("hanja", row.scene, row.sentenceIndex, `Hanja character: ${character}`));
    }
  }
  checks.push(buildCheck("hanja", hanja));

  const meta = [];
  indexedScenes.forEach(scene => {
    const sourceText = String(scene.sourceText || "");
    let lineIndex = 0;
    for (const match of sourceText.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/gu)) {
      if (!match[0] && match.index === sourceText.length) break;
      const line = match[0].replace(/(?:\r\n|\r|\n)$/u, "");
      const message = checkMeta(line).violations[0];
      if (message) meta.push(makeViolation("meta", scene, sentenceIndexAt(scene.sentences, match.index), message.replace("Line 1", `Line ${lineIndex + 1}`)));
      lineIndex += 1;
    }
  });
  checks.push(buildCheck("meta", meta));

  const quotePairs = quotePairMismatches(allText).map(({ message, offset }) =>
    makeRenderedViolation("quote_pair", renderedIndex, offset, message));
  checks.push(buildCheck("quote_pair", quotePairs));

  const endingRepeat = [];
  let repeatedEnding = null;
  let repeats = 0;
  for (const row of renderedNarrationSentences(renderedIndex)) {
    const ending = endingFor(row.sentence.text, config.endings);
    if (ending && ending === repeatedEnding) repeats += 1;
    else {
      repeatedEnding = ending;
      repeats = ending ? 1 : 0;
    }
    if (ending && repeats >= config.endingRepeatLimit) {
      endingRepeat.push(makeViolation("ending_repeat", row.scene, row.sentenceIndex, `Ending "${ending}" repeated ${config.endingRepeatLimit} times consecutive: ${row.sentence.text}`));
    }
  }
  checks.push(buildCheck("ending_repeat", endingRepeat));

  const dialogueChars = Array.from(allText.matchAll(/[“"]([^”"]+)[”"]/gu)).reduce((total, match) => total + match[0].length, 0);
  const dialogueRatio = allText.length ? dialogueChars / allText.length : 0;
  const dialogueRatioViolations = dialogueRatio >= config.dialogueRatioMin
    ? []
    : [makeViolation("dialogue_ratio", null, null, `Dialogue ratio ${Math.round(dialogueRatio * 100)}% is below ${Math.round(config.dialogueRatioMin * 100)}%`)];
  checks.push(buildCheck("dialogue_ratio", dialogueRatioViolations));

  const longCount = flattened.filter(row => row.sentence.text.length > config.longSentenceChars).length;
  const longRatio = flattened.length ? longCount / flattened.length : 0;
  const longSentence = longRatio > config.longSentenceRatioMax
    ? [makeViolation("long_sentence", null, null, `Too many long sentences: ${longCount}/${flattened.length} (${Math.round(longRatio * 100)}%)`)]
    : [];
  checks.push(buildCheck("long_sentence", longSentence));

  const narrationBlock = [];
  let renderedBlockStart = 0;
  let renderedBlockIndex = 0;
  const evaluateRenderedNarrationBlock = renderedBlockEnd => {
    const block = allText.slice(renderedBlockStart, renderedBlockEnd);
    const trimmed = block.trim();
    if (trimmed.length > config.narrationBlockMax) {
      const trimmedStart = block.length - block.trimStart().length;
      const violationOffset = renderedBlockStart + trimmedStart + config.narrationBlockMax;
      const location = renderedIndex.actionableLocationAt(violationOffset);
      narrationBlock.push(makeViolation("narration_block", location?.scene ?? null, location?.sentenceIndex ?? null, `Narration block ${renderedBlockIndex + 1} exceeds ${config.narrationBlockMax} characters: ${trimmed.length} chars`));
    }
    renderedBlockIndex += 1;
  };
  for (const match of allText.matchAll(/[\u201C"]([^\u201D"]+)[\u201D"]/gu)) {
    evaluateRenderedNarrationBlock(match.index);
    renderedBlockStart = match.index + match[0].length;
  }
  evaluateRenderedNarrationBlock(allText.length);
  checks.push(buildCheck("narration_block", narrationBlock));

  const adjacent = [];
  const renderedDialogues = Array.from(allText.matchAll(/[\u201C"]([^\u201D"]+)[\u201D"]/gu));
  for (let index = 1; index < renderedDialogues.length; index += 1) {
    if (renderedDialogues[index][1].trim() === renderedDialogues[index - 1][1].trim()) {
      adjacent.push(makeRenderedViolation("adjacent_same_dialogue", renderedIndex, renderedDialogues[index].index, `Adjacent same dialogue: "${renderedDialogues[index][1].trim()}"`));
    }
  }
  checks.push(buildCheck("adjacent_same_dialogue", adjacent));

  const seumnida = [];
  let renderedSeumnidaCount = 0;
  for (const row of renderedNarrationSentences(renderedIndex)) {
    if (row.sentence.text.endsWith("\uC2B5\uB2C8\uB2E4.") || row.sentence.text.endsWith("\uC2B5\uB2C8\uB2E4")) {
      renderedSeumnidaCount += 1;
      if (renderedSeumnidaCount >= 3) seumnida.push(makeViolation("seumnida_3", row.scene, row.sentenceIndex, `Three consecutive "\uC2B5\uB2C8\uB2E4": ${row.sentence.text}`));
    } else renderedSeumnidaCount = 0;
  }
  checks.push(buildCheck("seumnida_3", seumnida));

  const conjunction = [];
  const conjunctionPatterns = [
    { regex: /그렇다면.*면/u, label: "이중 조건절" },
    { regex: /그리고.*그리고/u, label: "그리고 반복" },
    { regex: /그래서.*그래서/u, label: "그래서 반복" },
    { regex: /하지만.*하지만/u, label: "하지만 반복" }
  ];
  for (const row of flattened) {
    for (const pattern of conjunctionPatterns) {
      if (pattern.regex.test(row.sentence.text)) conjunction.push(makeViolation("double_conjunction", row.scene, row.sentenceIndex, `${pattern.label}: ${row.sentence.text}`));
    }
  }
  checks.push(buildCheck("double_conjunction", conjunction));

  const derogatoryMatches = [];
  const insultPattern = /(?:이|저|그|계집|같은|미친|어린|독한)\s*년(?![가-힣])/gu;
  indexedScenes.forEach(scene => {
    for (const match of String(scene.sourceText || "").matchAll(insultPattern)) derogatoryMatches.push({ scene, offset: match.index });
  });
  const derogatory = derogatoryMatches.length > config.derogatoryMax
    ? derogatoryMatches.slice(config.derogatoryMax).map(match => makeViolation("derogatory", match.scene, sentenceIndexAt(match.scene.sentences, match.offset), `Derogatory term limit exceeded: found ${derogatoryMatches.length} times`))
    : [];
  checks.push(buildCheck("derogatory", derogatory));

  const timeGroups = [["삼 년", "3년", "봄이 세 번", "세 해"], ["일 년", "1년", "한 해"], ["하루", "한 날"]];
  const timeRedundancy = [];
  for (const group of timeGroups) {
    const occurrences = [];
    for (const term of group) {
      let offset = allText.indexOf(term);
      while (offset !== -1) {
        occurrences.push({ term, offset });
        offset = allText.indexOf(term, offset + 1);
      }
    }
    occurrences.sort((left, right) => left.offset - right.offset);
    for (let index = 1; index < occurrences.length; index += 1) {
      const previous = occurrences[index - 1];
      const current = occurrences[index];
      if (current.offset - previous.offset < config.timeRedundancyWindowChars) {
        timeRedundancy.push(makeRenderedViolation("time_redundancy", renderedIndex, current.offset, `Time redundancy: "${previous.term}" and "${current.term}" within ${config.timeRedundancyWindowChars} chars`));
      }
    }
  }
  checks.push(buildCheck("time_redundancy", timeRedundancy));

  // Cross-segment boundary n-gram pass: catch phrase echo between adjacent segments
  // that whole-script minCount thresholds often miss at longform scale.
  const crossSeg = checkCrossSegmentNgramBoundary(indexedScenes, {
    n: config.crossSegmentNgramSize ?? 5,
    boundaryTokens: config.crossSegmentBoundaryTokens ?? 80,
    maxHitsPerBoundary: config.crossSegmentMaxHits ?? 3
  }).map(v =>
    makeViolation(
      "cross_segment_ngram",
      indexedScenes.find(s => s.sceneId === v.sceneId) || { segmentId: v.segmentId, sceneId: v.sceneId, sentences: [] },
      v.sentenceIndex,
      v.message
    )
  );
  checks.push(buildCheck("cross_segment_ngram", crossSeg));

  const violations = checks.flatMap(check => check.violations);
  return { gateStatus: violations.length === 0 ? "pass" : "warning", checks, violations };
}

export function performAllChecks(text) {
  const result = performSceneChecks([{ segmentId: null, sceneId: null, sourceText: text }], LEGACY_SCRIPT_QA);
  return {
    gateStatus: result.gateStatus,
    checks: result.checks.map(check => ({
      name: check.name,
      passed: check.passed,
      violations: check.violations.map(violation => violation.message)
    }))
  };
}
