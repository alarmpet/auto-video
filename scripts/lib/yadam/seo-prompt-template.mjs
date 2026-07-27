/**
 * YouTube SEO Prompt Template & Deterministic Policy Filters.
 * Complies with 2026 YouTube SEO guidelines and Sleep Classics profile safety.
 */

const FORBIDDEN_EFFICACY_PATTERNS = [
  /꿀잠\s*보장/gi,
  /불면증\s*치료/gi,
  /완벽\s*치유/gi,
  /임상\s*검증/gi,
  /\d+분\s*안에\s*숙면/gi
];

export function filterForbiddenEfficacyClaims(text) {
  let clean = String(text ?? "");
  for (const re of FORBIDDEN_EFFICACY_PATTERNS) {
    clean = clean.replace(re, "편안한 수면 낭독");
  }
  return clean;
}

export function buildPdLicenseNotice({ bookId, titleKo, authorName, authorDeathYear, firstPublicationYear }) {
  const authorInfo = authorDeathYear ? `${authorName} (작가 사망 ${authorDeathYear}년)` : authorName;
  const pubInfo = firstPublicationYear ? ` (초판 ${firstPublicationYear}년)` : "";

  return [
    `[저작권 및 퍼블릭 도메인(Public Domain) 안내]`,
    `• 본 영상에 사용된 원작 작품: ${titleKo} - ${authorInfo}${pubInfo}`,
    `• 본 원작은 저작권 보호 기간이 만료된 퍼블릭 도메인(Public Domain) 고전 텍스트를 바탕으로 제작되었습니다.`,
    `• 본 채널(Sleep Classics)의 한국어 재번역·각색·오디오 낭독 및 2차적 저작물 권리는 해당 채널에 귀속됩니다.`
  ].join("\n");
}

export function buildAbridgedDisclosureNotice(isAbridged = false) {
  if (!isAbridged) return "";
  return [
    `[작품 수면 각색 고지]`,
    `• 본 영상은 하룻밤에 편안히 감상하실 수 있도록 원작의 핵심 줄거리를 부드럽게 각색·압축한 수면 전용 오디오북입니다.`
  ].join("\n");
}

export function buildRetellingDisclosureNotice(isRetelling = false) {
  if (!isRetelling) return "";
  return [
    `[어른을 위한 수면 동화 힐링 재해석 고지]`,
    `• 본 영상은 전통 전래 동화·민담 모티프를 바탕으로 지친 하루 끝에 따뜻한 위로와 편안한 수면을 드릴 수 있도록 감성적으로 재해석한 힐링 오디오북입니다.`
  ].join("\n");
}

export function compileSeoPrompt({ bookId, titleKo, authorName, minutes = 90, part = 1 }) {
  return `
역할: 전문 유튜브 SEO 마케터 및 콘텐츠 기획자
목표: 고전 문학 오디오북 [${titleKo} (${authorName}) ${minutes}분 각색 ${part}부]의 유튜브 검색 최적화(SEO) 및 클릭률(CTR) 극대화 메타데이터 패키지를 작성하세요.

반드시 다음 JSON 스키마 구조로 응답하세요:
{
  "titles": [
    { "type": "sleep", "title": "감성 수면 유도형 제목 (60자 이내, N부 포함)" },
    { "type": "modern", "title": "현대적 재해석 서사형 제목 (60자 이내, N부 포함)" },
    { "type": "asmr", "title": "극저자극 ASMR 귓속말형 제목 (60자 이내, N부 포함)" }
  ],
  "summary3Lines": "현대적 감성으로 재해석한 줄거리 요약 3줄",
  "thumbnailCopies": [
    { "main": "썸네일 메인 헤드라인 문구", "sub": "서브 보조 문구" }
  ],
  "tags": "오디오북, 수면오디오북, ... (500자 이내 쉼표 구분 키워드)",
  "hashtags": ["#수면오디오북", "#오디오북", "#수면소설", "#꿀잠", "#고전문학"]
}

주의사항:
- '꿀잠 보장', '불면증 치료', '완벽 치유' 등 효능 단정 표현은 절대 사용하지 마세요.
- 한국어로 작성하세요.
`.trim();
}
