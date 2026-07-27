import { test } from "node:test";
import assert from "node:assert/strict";
import { formatSrtTimestamp, generateSrtFromTimeline, escapeSrtPathForFfmpeg, buildAudioConcatPlan, buildImageTrackPlan, buildCaptionCues, buildCapCutHandoff } from "../../scripts/lib/yadam/sleep-assemble-utils.mjs";

test("formatSrtTimestamp formats milliseconds into HH:MM:SS,mmm string", () => {
  assert.equal(formatSrtTimestamp(0), "00:00:00,000");
  assert.equal(formatSrtTimestamp(1500), "00:00:01,500");
  assert.equal(formatSrtTimestamp(3665123), "01:01:05,123");
});

test("generateSrtFromTimeline generates valid deterministic SRT captions string", () => {
  const timeline = [
    { startMs: 0, endMs: 4500, text: "첫 번째 구절입니다." },
    { startMs: 5100, endMs: 10100, text: "두 번째 구절입니다." }
  ];

  const srt = generateSrtFromTimeline(timeline);
  assert.ok(srt.includes("1\n00:00:00,000 --> 00:00:04,500\n첫 번째 구절입니다."));
  assert.ok(srt.includes("2\n00:00:05,100 --> 00:00:10,100\n두 번째 구절입니다."));
});

test("generateSrtFromTimeline prefixes multi-voice character lines with the speaker name", () => {
  const timeline = [
    { startMs: 0, endMs: 2000, text: "그는 조용히 걸었다.", speakerNameKo: "나레이션" },
    { startMs: 2100, endMs: 4000, text: "바로 이런 집을 찾고 있었어요!", speakerNameKo: "파스파르투" }
  ];

  const srt = generateSrtFromTimeline(timeline);
  assert.ok(srt.includes("그는 조용히 걸었다."));
  assert.ok(!srt.includes("[나레이션]"), "narrator lines stay unprefixed");
  assert.ok(srt.includes("[파스파르투] 바로 이런 집을 찾고 있었어요!"));
});

test("escapeSrtPathForFfmpeg escapes drive-letter colons and backslashes for the subtitles filter", () => {
  const escaped = escapeSrtPathForFfmpeg("C:\\Users\\petbl\\exports\\book\\captions.srt");
  assert.equal(escaped, "C\\:/Users/petbl/exports/book/captions.srt");
});

// ---- audio/subtitle drift (P0) ----
// The timeline reserves a silence gap between every scene, but `ffmpeg -f concat -c copy`
// used to splice the scene WAVs edge-to-edge, so the rendered audio was shorter than the
// timeline by the sum of every gap (measured: 4.24 min over a 431-scene, 108-min book) and
// the burned-in captions drifted ahead of the narration. The concat plan must materialise
// those gaps as real silence so audio length == timeline length.

test("buildAudioConcatPlan interleaves real silence for every timeline gap", () => {
  const timeline = [
    { sceneId: "scene-0001", durationMs: 4500, startMs: 0, endMs: 4500, wavPath: "/a/scene-0001.wav" },
    { sceneId: "scene-0002", durationMs: 5000, startMs: 5100, endMs: 10100, wavPath: "/a/scene-0002.wav" },
    { sceneId: "scene-0003", durationMs: 2000, startMs: 10250, endMs: 12250, wavPath: "/a/scene-0003.wav" }
  ];

  const plan = buildAudioConcatPlan(timeline);

  assert.deepEqual(plan.entries.map(e => e.kind), ["scene", "silence", "scene", "silence", "scene"]);
  assert.equal(plan.entries[1].durationMs, 600, "0.6s sentence gap becomes real silence");
  assert.equal(plan.entries[3].durationMs, 150, "0.15s continuation gap becomes real silence");
  assert.equal(plan.expectedDurationMs, 12250, "rendered audio must be exactly as long as the timeline");
  assert.deepEqual(plan.droppedSceneIds, []);
});

test("buildAudioConcatPlan keeps the timeline unchanged when every wav exists", () => {
  const timeline = [
    { sceneId: "scene-0001", durationMs: 4500, startMs: 0, endMs: 4500, wavPath: "/a/scene-0001.wav" },
    { sceneId: "scene-0002", durationMs: 5000, startMs: 5100, endMs: 10100, wavPath: "/a/scene-0002.wav" }
  ];

  const plan = buildAudioConcatPlan(timeline, { fileExists: () => true });

  assert.equal(plan.retimed, false);
  assert.deepEqual(plan.timeline.map(t => [t.startMs, t.endMs]), [[0, 4500], [5100, 10100]]);
});

test("buildAudioConcatPlan retimes the timeline when a scene wav is missing", () => {
  const timeline = [
    { sceneId: "scene-0001", durationMs: 4500, startMs: 0, endMs: 4500, wavPath: "/a/scene-0001.wav" },
    { sceneId: "scene-0002", durationMs: 5000, startMs: 5100, endMs: 10100, wavPath: "/a/scene-0002.wav" },
    { sceneId: "scene-0003", durationMs: 2000, startMs: 10700, endMs: 12700, wavPath: "/a/scene-0003.wav" }
  ];

  const plan = buildAudioConcatPlan(timeline, { fileExists: p => p !== "/a/scene-0002.wav" });

  assert.deepEqual(plan.droppedSceneIds, ["scene-0002"]);
  assert.equal(plan.retimed, true);
  assert.deepEqual(plan.entries.map(e => e.kind), ["scene", "silence", "scene"]);
  // scene-0003 moves up to right after the gap that followed scene-0001.
  assert.deepEqual(plan.timeline.map(t => [t.sceneId, t.startMs, t.endMs]), [
    ["scene-0001", 0, 4500],
    ["scene-0003", 5100, 7100]
  ]);
  assert.equal(plan.expectedDurationMs, 7100);
});

test("buildAudioConcatPlan drops scenes whose wavPath is null and never emits a trailing gap", () => {
  const timeline = [
    { sceneId: "scene-0001", durationMs: 1000, startMs: 0, endMs: 1000, wavPath: null },
    { sceneId: "scene-0002", durationMs: 2000, startMs: 1600, endMs: 3600, wavPath: "/a/scene-0002.wav" }
  ];

  const plan = buildAudioConcatPlan(timeline);

  assert.deepEqual(plan.droppedSceneIds, ["scene-0001"]);
  assert.deepEqual(plan.entries.map(e => e.kind), ["scene"]);
  assert.equal(plan.entries.at(-1).kind, "scene", "plan must not end on silence");
  assert.equal(plan.expectedDurationMs, 2000);
});

test("buildAudioConcatPlan returns an empty plan for an empty timeline", () => {
  const plan = buildAudioConcatPlan([]);
  assert.deepEqual(plan.entries, []);
  assert.equal(plan.expectedDurationMs, 0);
});

// ---- chapter image track (M7) ----
// Assembly used to loop one ambient still for the entire runtime. With a chapter image
// manifest it builds a segment per slot instead; the segments must tile the narration
// exactly or the video and the audio drift apart just like the captions used to.

test("buildImageTrackPlan turns manifest slots into contiguous segments", () => {
  const plan = buildImageTrackPlan({
    slots: [
      { slotId: "img-0001", startMs: 0, endMs: 150_000, imagePath: "/a/1.png" },
      { slotId: "img-0002", startMs: 150_000, endMs: 300_000, imagePath: "/a/2.png" }
    ],
    totalDurationMs: 300_000
  });

  assert.equal(plan.ok, true);
  assert.deepEqual(plan.segments.map(s => s.durationSec), [150, 150]);
  assert.equal(plan.segments[0].imagePath, "/a/1.png");
  assert.equal(plan.totalDurationSec, 300);
});

test("buildImageTrackPlan stretches the last segment to cover the full narration", () => {
  // The narration can run a beat past the last slot; the screen must not go black.
  const plan = buildImageTrackPlan({
    slots: [{ slotId: "img-0001", startMs: 0, endMs: 100_000, imagePath: "/a/1.png" }],
    totalDurationMs: 120_000
  });

  assert.equal(plan.segments.length, 1);
  assert.equal(plan.segments[0].durationSec, 120);
  assert.equal(plan.totalDurationSec, 120);
});

test("buildImageTrackPlan refuses a manifest with a missing image", () => {
  const plan = buildImageTrackPlan({
    slots: [
      { slotId: "img-0001", startMs: 0, endMs: 100_000, imagePath: "/a/1.png" },
      { slotId: "img-0002", startMs: 100_000, endMs: 200_000, imagePath: null }
    ],
    totalDurationMs: 200_000
  });

  assert.equal(plan.ok, false);
  assert.match(plan.error, /img-0002/);
});

test("buildImageTrackPlan refuses an empty manifest so assembly falls back to the single still", () => {
  const plan = buildImageTrackPlan({ slots: [], totalDurationMs: 200_000 });
  assert.equal(plan.ok, false);
});

test("buildImageTrackPlan drops zero-length slots rather than emitting an empty segment", () => {
  const plan = buildImageTrackPlan({
    slots: [
      { slotId: "img-0001", startMs: 0, endMs: 100_000, imagePath: "/a/1.png" },
      { slotId: "img-0002", startMs: 100_000, endMs: 100_000, imagePath: "/a/2.png" },
      { slotId: "img-0003", startMs: 100_000, endMs: 200_000, imagePath: "/a/3.png" }
    ],
    totalDurationMs: 200_000
  });

  assert.equal(plan.ok, true);
  assert.deepEqual(plan.segments.map(s => s.slotId), ["img-0001", "img-0003"]);
  assert.equal(plan.totalDurationSec, 200);
});

// ---- caption re-cueing (N1) ----
// Captions used to be one-per-TTS-scene. Scene size is the ONNX tensor limit (200 chars),
// not a reading limit, so a caption could be 200 characters over 33 seconds rendered as
// five full-bleed lines. Cues are now derived from the text independently of scene size.

test("buildCaptionCues splits a long scene into short readable cues that tile the scene", () => {
  const timeline = [{
    sceneId: "scene-0001",
    startMs: 0,
    endMs: 33_000,
    text: "제1장. 필리어스 포그와 파스파르투, 서로를 주인과 하인으로 받아들이다 1872년, 필리어스 포그 씨는 벌링턴 가든스의 새빌 로 7번지에 살고 있었다."
  }];

  const cues = buildCaptionCues(timeline);

  assert.ok(cues.length > 1, "a 33-second scene must not be a single caption");
  for (const c of cues) {
    assert.ok(c.text.length <= 30, `cue too long: ${c.text.length} — ${c.text}`);
    assert.ok(!c.text.includes("\n"), "a cue must be a single line");
  }
  // Cues tile the scene exactly: no gaps, no overlap, no spill outside it.
  assert.equal(cues[0].startMs, 0);
  assert.equal(cues.at(-1).endMs, 33_000);
  for (let i = 1; i < cues.length; i++) {
    assert.equal(cues[i].startMs, cues[i - 1].endMs, "cues must be contiguous");
  }
});

test("buildCaptionCues collapses blank lines that would terminate an SRT cue", () => {
  // Chapter headings in the adapted script carry a trailing \n\n. A blank line ends a cue
  // in SRT, so this used to truncate the caption and orphan the rest of the text.
  const timeline = [{
    sceneId: "scene-0001",
    startMs: 0,
    endMs: 20_000,
    text: "제1장. 어떤 제목\n\n1872년, 이야기가 시작되었다. 그는 조용히 걸었다."
  }];

  const cues = buildCaptionCues(timeline);

  for (const c of cues) {
    assert.ok(!/\n/.test(c.text), "no newline may survive into a cue");
  }
  const joined = cues.map(c => c.text).join(" ");
  assert.ok(joined.includes("어떤 제목"));
  assert.ok(joined.includes("이야기가 시작되었다"), "text after the blank line must not be lost");
});

test("buildCaptionCues puts the speaker label on the first cue only", () => {
  const timeline = [{
    sceneId: "scene-0001",
    startMs: 0,
    endMs: 20_000,
    speakerNameKo: "파스파르투",
    text: "바로 이런 집을 찾고 있었어요! 정말이지 오래 기다렸답니다. 이제야 마음이 놓이는군요."
  }];

  const cues = buildCaptionCues(timeline);

  assert.ok(cues.length > 1);
  assert.ok(cues[0].text.startsWith("[파스파르투]"));
  for (const c of cues.slice(1)) {
    assert.ok(!c.text.includes("[파스파르투]"), "the label must not repeat on every cue");
  }
});

test("buildCaptionCues leaves narrator scenes unlabelled", () => {
  const timeline = [{ sceneId: "scene-0001", startMs: 0, endMs: 5000, speakerNameKo: "나레이션", text: "그는 조용히 걸었다." }];
  const cues = buildCaptionCues(timeline);
  assert.ok(!cues[0].text.includes("["));
});

test("buildCaptionCues keeps a short scene as one cue", () => {
  const timeline = [{ sceneId: "scene-0001", startMs: 1000, endMs: 4000, text: "네, 알겠습니다." }];
  const cues = buildCaptionCues(timeline);
  assert.equal(cues.length, 1);
  assert.equal(cues[0].startMs, 1000);
  assert.equal(cues[0].endMs, 4000);
});

test("buildCaptionCues skips scenes with no speakable text", () => {
  const timeline = [
    { sceneId: "scene-0001", startMs: 0, endMs: 2000, text: "   \n  " },
    { sceneId: "scene-0002", startMs: 2600, endMs: 5000, text: "정상 문장입니다." }
  ];
  const cues = buildCaptionCues(timeline);
  assert.equal(cues.length, 1);
  assert.equal(cues[0].startMs, 2600);
});

test("generateSrtFromTimeline emits the re-cued captions with no blank lines inside a block", () => {
  const timeline = [{
    sceneId: "scene-0001",
    startMs: 0,
    endMs: 30_000,
    text: "제1장. 어떤 제목\n\n1872년, 필리어스 포그 씨는 벌링턴 가든스의 새빌 로 7번지에 살고 있었다. 그는 리폼 클럽 회원이었다."
  }];

  const srt = generateSrtFromTimeline(timeline);
  const blocks = srt.split(/\n\n/).filter(b => b.trim());

  // Every block must be exactly: index / timestamp / one text line.
  // (The file ends with a trailing newline by SRT convention, hence the trim.)
  for (const b of blocks) {
    const lines = b.trim().split("\n");
    assert.equal(lines.length, 3, `malformed SRT block:\n${b}`);
    assert.match(lines[0], /^\d+$/);
    assert.match(lines[1], /^\d\d:\d\d:\d\d,\d\d\d --> \d\d:\d\d:\d\d,\d\d\d$/);
    assert.ok(lines[2].trim().length > 0);
  }
  assert.ok(blocks.length > 1);
});

// ---- CapCut handoff honesty (N3) ----
// Assembly wrote a 573-byte JSON into the export directory and told the operator
// "CapCut PC에서 편집 가능한 프로젝트 드래프트가 생성되었습니다. CapCut을 실행하여 프로젝트
// 목록에서 선택하세요" — but a CapCut project is draft_content.json + draft_meta_info.json
// inside CapCut's own drafts folder, so there was never anything to find.

test("buildCapCutHandoff reports a real draft when the pieces for one exist", () => {
  const handoff = buildCapCutHandoff({
    narrationWavPath: "/job/full_narration.wav",
    narrationDurationSec: 5909,
    srtPath: "/job/captions.srt",
    videoSegments: [
      { imagePath: "/job/images/a.png", durationSec: 150 },
      { imagePath: "/job/images/b.png", durationSec: 150 }
    ],
    draftsDirExists: true
  });

  assert.equal(handoff.canBuildDraft, true, "the pieces for a draft exist");
  assert.equal(handoff.draftBuilt, false, "but nothing built one");
});

test("buildCapCutHandoff refuses to claim a draft when there is no picture track", () => {
  const handoff = buildCapCutHandoff({
    narrationWavPath: "/job/full_narration.wav",
    narrationDurationSec: 5909,
    srtPath: "/job/captions.srt",
    videoSegments: [],
    draftsDirExists: true
  });

  assert.equal(handoff.mode, "manual-import");
  assert.equal(handoff.canBuildDraft, false);
  assert.match(handoff.note, /수동/, "the note must tell the operator to import manually");
  assert.ok(!/프로젝트 목록에서 선택/.test(handoff.note), "must not send them looking for a project that does not exist");
});

test("buildCapCutHandoff refuses to claim a draft when CapCut is not installed", () => {
  const handoff = buildCapCutHandoff({
    narrationWavPath: "/job/full_narration.wav",
    narrationDurationSec: 5909,
    srtPath: "/job/captions.srt",
    videoSegments: [{ imagePath: "/job/images/a.png", durationSec: 150 }],
    draftsDirExists: false
  });

  assert.equal(handoff.mode, "manual-import");
  assert.equal(handoff.canBuildDraft, false);
});

test("buildCapCutHandoff always lists the files the operator actually needs", () => {
  for (const segs of [[], [{ imagePath: "/job/images/a.png", durationSec: 150 }]]) {
    const handoff = buildCapCutHandoff({
      narrationWavPath: "/job/full_narration.wav",
      narrationDurationSec: 5909,
      srtPath: "/job/captions.srt",
      videoSegments: segs,
      draftsDirExists: true
    });
    assert.equal(handoff.files.narration, "/job/full_narration.wav");
    assert.equal(handoff.files.captions, "/job/captions.srt");
    assert.ok(handoff.note.length > 0);
  }
});

// Regression: buildCapCutHandoff reported mode "capcut-draft" with the note "CapCut
// 드래프트를 생성합니다. CapCut을 실행하면 프로젝트 목록에 나타납니다" whenever the
// preconditions were met — but assembly never builds one, so the CapCut drafts folder
// stayed empty and the operator was sent looking for a project again. Reporting that a
// draft COULD be built is not the same as reporting that one WAS.
test("buildCapCutHandoff never claims a draft it did not build", () => {
  const handoff = buildCapCutHandoff({
    narrationWavPath: "/job/full_narration.wav",
    narrationDurationSec: 5909,
    srtPath: "/job/captions.srt",
    videoSegments: [{ imagePath: "/job/images/a.png", durationSec: 150 }],
    draftsDirExists: true
  });

  assert.equal(handoff.draftBuilt, false, "nothing built a draft");
  assert.ok(!/생성합니다|나타납니다/.test(handoff.note), `note claims creation: ${handoff.note}`);
  assert.match(handoff.note, /수동|직접/, "must tell the operator to import the files themselves");
});

test("buildCapCutHandoff still reports whether a draft is possible", () => {
  const ready = buildCapCutHandoff({
    narrationWavPath: "/a.wav", narrationDurationSec: 10, srtPath: "/a.srt",
    videoSegments: [{ imagePath: "/i.png", durationSec: 10 }], draftsDirExists: true
  });
  assert.equal(ready.canBuildDraft, true, "the pieces for a draft exist");

  const notReady = buildCapCutHandoff({
    narrationWavPath: "/a.wav", narrationDurationSec: 10, srtPath: "/a.srt",
    videoSegments: [], draftsDirExists: true
  });
  assert.equal(notReady.canBuildDraft, false);
});
