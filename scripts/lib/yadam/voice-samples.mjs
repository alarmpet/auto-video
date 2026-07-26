/**
 * Supertonic TTS 10-Voice Audiobook Audition & Selection Module.
 *
 * Provides curated 10-voice palette (5 Male: M1..M5, 5 Female: F1..F5)
 * tailored for sleep audiobooks with sleep preset alignment (speed: 0.9, step: 8).
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

export const VOICE_WHITELIST = Object.freeze([
  "M1", "M2", "M3", "M4", "M5", "M6", "M7",
  "F1", "F2", "F3", "F4", "F5", "F6", "F7"
]);

/**
 * The presets the Supertonic engine can actually synthesize.
 *
 * Confirmed against the running server: GET /api/voices returns exactly these ten, and
 * POST /api/tts with anything else fails with "Unsupported voice". M6/M7/F6/F7 and any
 * recorded "my voice" have audition samples on disk but no way to reproduce them —
 * `voice_style_path` wants a style file with `style_ttl`/`style_dp` fields, which does
 * not exist for them. Synthesis silently substituted M4/F4, so a chosen voice and the
 * delivered audiobook could differ completely. They stay listed (and auditionable) but
 * are marked unsupported instead of pretending.
 */
export const ENGINE_VOICES = Object.freeze(["M1", "M2", "M3", "M4", "M5", "F1", "F2", "F3", "F4", "F5"]);

export function isEngineSupportedVoice(voiceId) {
  return ENGINE_VOICES.includes(voiceId);
}

/** The preset actually heard when an unsupported voice is requested. */
export function fallbackVoiceFor(voiceId) {
  if (isEngineSupportedVoice(voiceId)) return null;
  return String(voiceId).startsWith("F") ? "F4" : "M4";
}

export const VOICE_DEFINITIONS = Object.freeze({
  M1: {
    voiceId: "M1",
    gender: "male",
    titleKo: "M1 - 수면 낭독 중저음 베이스",
    titleEn: "M1 - Soothing Deep Bass",
    description: "울림이 깊고 안정적인 따뜻한 베이스 톤 (고전 소설 메인 낭독 추천)",
    bestFor: ["novel", "classic"]
  },
  M2: {
    voiceId: "M2",
    gender: "male",
    titleKo: "M2 - 지적인 아카데믹 톤",
    titleEn: "M2 - Intellectual Academic",
    description: "명확하고 차분한 지적인 낭독 톤 (수필, 사상 및 철학서 추천)",
    bestFor: ["philosophy", "essay"]
  },
  M3: {
    voiceId: "M3",
    gender: "male",
    titleKo: "M3 - 포근한 이야기꾼 톤",
    titleEn: "M3 - Warm Storyteller",
    description: "친근하고 부드러운 구비 낭독 톤 (동화, 전래동화, 민담 추천)",
    bestFor: ["fairy_tale", "folklore"]
  },
  M4: {
    voiceId: "M4",
    gender: "male",
    titleKo: "M4 - 나이트 라디오 DJ 톤",
    titleEn: "M4 - Night Radio DJ",
    description: "감미롭고 부드러운 저음의 귓속말 톤 (야간 심야 수면 유도 낭독)",
    bestFor: ["novel", "essay"]
  },
  M5: {
    voiceId: "M5",
    gender: "male",
    titleKo: "M5 - 클래식 서사 낭독 톤",
    titleEn: "M5 - Epic Classic Narrator",
    description: "기품 있고 묵직한 정통 클래식 낭독 톤 (대서사시, 영웅 소설 추천)",
    bestFor: ["novel", "classic"]
  },
  M6: {
    voiceId: "M6",
    gender: "male",
    titleKo: "M6 - 초저음 속삭임 수면 톤 🌙",
    titleEn: "M6 - Ultra-Low Whisper Sleep",
    description: "귀에 자극이 없는 극저음 속삭임 톤 (깊은 수면 유도 및 초심야 낭독 추천)",
    bestFor: ["novel", "essay"]
  },
  M7: {
    voiceId: "M7",
    gender: "male",
    titleKo: "M7 - 몽환적 ASMR 귓속말 톤 🌙",
    titleEn: "M7 - Dreamy Night ASMR Whisper",
    description: "숨소리가 느껴지듯 매우 낮고 조용한 귓속말 톤 (불면증 케어 및 ASMR 낭독)",
    bestFor: ["essay", "fairy_tale"]
  },
  F1: {
    voiceId: "F1",
    gender: "female",
    titleKo: "F1 - 수면 낭독 온화한 톤",
    titleEn: "F1 - Gentle Warm Comfort",
    description: "깊고 포근하며 위로감을 주는 온화한 톤 (고전 소설 메인 낭독 추천)",
    bestFor: ["novel", "classic"]
  },
  F2: {
    voiceId: "F2",
    gender: "female",
    titleKo: "F2 - 차분한 아나운서 톤",
    titleEn: "F2 - Calm Articulate Announcer",
    description: "또박또박하고 깔끔한 명료한 톤 (수필, 명상 및 에세이 추천)",
    bestFor: ["essay", "philosophy"]
  },
  F3: {
    voiceId: "F3",
    gender: "female",
    titleKo: "F3 - 감성 동화 낭독 톤",
    titleEn: "F3 - Tender Fairy Storyteller",
    description: "부드럽고 맑은 느낌의 동화 낭독 톤 (동화 및 어린이 고전 추천)",
    bestFor: ["fairy_tale", "folklore"]
  },
  F4: {
    voiceId: "F4",
    gender: "female",
    titleKo: "F4 - 잔잔한 밤 라디오 톤",
    titleEn: "F4 - Velvet Night Radio",
    description: "몽환적이고 감성적인 속삭임 톤 (수면 유도 낭독 추천)",
    bestFor: ["novel", "essay"]
  },
  F5: {
    voiceId: "F5",
    gender: "female",
    titleKo: "F5 - 자연스러운 서사 낭독 톤",
    titleEn: "F5 - Modern Fluent Narrator",
    description: "유려하고 세련된 현대적 서사 낭독 톤 (장편 클래식 추천)",
    bestFor: ["novel", "classic"]
  },
  F6: {
    voiceId: "F6",
    gender: "female",
    titleKo: "F6 - 달빛 속삭임 힐링 톤 🌙",
    titleEn: "F6 - Moonlight Soft Whisper",
    description: "자극 없이 감싸주는 차분하고 부드러운 속삭임 톤 (초심야 수면 낭독 추천)",
    bestFor: ["novel", "essay"]
  },
  F7: {
    voiceId: "F7",
    gender: "female",
    titleKo: "F7 - 포근한 심야 자장가 톤 🌙",
    titleEn: "F7 - Midnight Lullaby Soft Voice",
    description: "천천히 따뜻하게 들려주는 극저자극 힐링 낭독 톤 (동화 및 수면 소설 추천)",
    bestFor: ["fairy_tale", "folklore"]
  }
});

export const SAMPLE_TEXT_KO = "조용한 밤하늘 아래, 나뭇잎이 바람에 부드럽게 흔들립니다. 편안하게 숨을 쉬며, 이제 따뜻하고 깊은 이야기 속으로 빠져듭니다.";

const SUPERTONIC_ENGINE_SAMPLE_DIR = "C:\\Users\\petbl\\supertonic3-local-tts-20260517-r4\\supertonic3-local-tts\\public\\voice-samples";

export function loadCustomVoiceDefinitions(workspaceRoot) {
  const root = workspaceRoot || process.cwd();
  const customDir = join(root, "data/sleep-classics/custom-voices");
  if (!existsSync(customDir)) return [];
  try {
    const files = readdirSync(customDir).filter(f => f.endsWith(".json"));
    return files.map(f => {
      try {
        const content = JSON.parse(readFileSync(join(customDir, f), "utf8"));
        if (content?.voiceId) {
          return {
            voiceId: content.voiceId,
            gender: content.gender || "custom",
            titleKo: content.titleKo || `${content.voiceId} - 사용자 목소리`,
            titleEn: content.titleEn || content.voiceId,
            description: content.description || "사용자가 수동 등록한 마이 보이스 낭독 성우",
            bestFor: content.bestFor || ["novel", "classic"],
            isCustom: true
          };
        }
      } catch {}
      return null;
    }).filter(Boolean);
  } catch {
    return [];
  }
}

export function resolveSamplePath({ workspaceRoot, voiceId }) {
  const customDefs = loadCustomVoiceDefinitions(workspaceRoot);
  const isCustom = customDefs.some(c => c.voiceId === voiceId);
  if (!VOICE_WHITELIST.includes(voiceId) && !isCustom) {
    throw new Error(`Invalid voiceId: ${voiceId}.`);
  }
  const customPath = join(workspaceRoot, `data/sleep-classics/samples/${voiceId}_s0.9_ts8.wav`);
  if (existsSync(customPath)) return customPath;

  const enginePath = join(SUPERTONIC_ENGINE_SAMPLE_DIR, `${voiceId}.wav`);
  if (existsSync(enginePath)) return enginePath;

  const fallbackId = voiceId.startsWith("M") ? "M4" : "F4";
  const fallbackEnginePath = join(SUPERTONIC_ENGINE_SAMPLE_DIR, `${fallbackId}.wav`);
  if (existsSync(fallbackEnginePath)) return fallbackEnginePath;

  return customPath;
}

export function getVoiceCatalog({ workspaceRoot }) {
  let selectedVoice = "M1";

  const customDefs = loadCustomVoiceDefinitions(workspaceRoot);
  const customIds = customDefs.map(c => c.voiceId);

  // Read host.local.json if present
  const hostPath = join(workspaceRoot, "config/host.local.json");
  if (existsSync(hostPath)) {
    try {
      const cfg = JSON.parse(readFileSync(hostPath, "utf8"));
      const saved = cfg?.sleepClassics?.tts?.voice;
      if (saved && (VOICE_WHITELIST.includes(saved) || customIds.includes(saved))) {
        selectedVoice = saved;
      }
    } catch {}
  }

  const describeSupport = (voiceId) => {
    const fallbackVoiceId = fallbackVoiceFor(voiceId);
    return {
      engineSupported: fallbackVoiceId === null,
      fallbackVoiceId,
      unsupportedReason: fallbackVoiceId === null
        ? null
        : `Supertonic 엔진이 지원하지 않는 음색입니다. 선택해도 실제 낭독은 ${fallbackVoiceId} 목소리로 합성됩니다.`
    };
  };

  const builtinVoices = VOICE_WHITELIST.map(id => {
    const meta = VOICE_DEFINITIONS[id];
    const samplePath = resolveSamplePath({ workspaceRoot, voiceId: id });
    return {
      ...meta,
      ...describeSupport(id),
      samplePath,
      hasSample: existsSync(samplePath),
      isSelected: id === selectedVoice
    };
  });

  const customVoices = customDefs.map(meta => {
    const samplePath = resolveSamplePath({ workspaceRoot, voiceId: meta.voiceId });
    return {
      ...meta,
      ...describeSupport(meta.voiceId),
      samplePath,
      hasSample: existsSync(samplePath),
      isSelected: meta.voiceId === selectedVoice
    };
  });

  return {
    ok: true,
    selectedVoice,
    voices: [...builtinVoices, ...customVoices]
  };
}

export function selectVoiceNarrator({ workspaceRoot, voiceId, scope = "global" }) {
  const customDefs = loadCustomVoiceDefinitions(workspaceRoot);
  const isCustom = customDefs.some(c => c.voiceId === voiceId);

  if (!VOICE_WHITELIST.includes(voiceId) && !isCustom) {
    return { ok: false, error: `Invalid voiceId: ${voiceId}` };
  }

  // Refuse rather than persist a voice that synthesis would silently swap out.
  const fallbackVoiceId = fallbackVoiceFor(voiceId);
  if (fallbackVoiceId) {
    return {
      ok: false,
      error: `${voiceId}은(는) Supertonic 엔진이 지원하지 않는 음색입니다. 선택해도 실제 낭독은 ${fallbackVoiceId} 목소리로 합성되므로 선택할 수 없습니다.`,
      fallbackVoiceId
    };
  }

  if (scope === "global") {
    const hostPath = join(workspaceRoot, "config/host.local.json");
    let cfg = {};
    if (existsSync(hostPath)) {
      try { cfg = JSON.parse(readFileSync(hostPath, "utf8")); } catch {}
    }

    if (!cfg.sleepClassics) cfg.sleepClassics = {};
    if (!cfg.sleepClassics.tts) cfg.sleepClassics.tts = {};
    cfg.sleepClassics.tts.voice = voiceId;

    mkdirSync(join(workspaceRoot, "config"), { recursive: true });
    writeFileSync(hostPath, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  }

  return {
    ok: true,
    selectedVoice: voiceId,
    scope
  };
}
