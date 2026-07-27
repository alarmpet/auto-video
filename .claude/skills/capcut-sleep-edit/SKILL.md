---
name: capcut-sleep-edit
description: Build a CapCut draft with free-tier-only editing — Ken Burns zoom/pan via keyframes, cross-dissolves, fades — for sleep audiobook videos. Use when generating or improving a CapCut draft from images + narration + SRT, when asked which CapCut effects are free vs Pro, or when a draft needs transitions/animations/keyframes added via pycapcut.
---

# CapCut sleep-audiobook editing (free tier only)

Builds an editable CapCut draft from a still-image track, narration audio and captions —
using only effects that export **without a watermark** on the free plan.

Everything below was verified against the installed `pycapcut` and a real generated draft,
not taken from marketing pages.

## The one rule that decides everything: `is_vip`

CapCut marks premium effects with a "Pro" badge. You can apply them and preview them, but
**export is blocked or watermarked** until you subscribe. `pycapcut` carries this flag on
every effect's metadata, so free-only selection is mechanical:

```python
free_transitions = [m for m in pc.TransitionType if not m.value.is_vip]
```

Measured on the installed build:

| Enum | Total | **Free** | VIP |
|---|---|---|---|
| `TransitionType` | 1137 | **152** | 985 |
| `IntroType` | 251 | **43** | 208 |
| `OutroType` | 219 | **22** | 197 |
| `GroupAnimationType` | 108 | **71** | 37 |
| `FilterType` | 454 | **112** | 342 |

The full free lists are in `free-effects.json` next to this file. **Never hardcode an
effect name without checking `is_vip`** — most of the good-sounding names are Pro.

`MaskType` has no `is_vip` attribute; masks are free.

## Keyframes are free — use them for Ken Burns

Keyframe animation is part of the free toolkit, and it is not rate-limited or badged. This
matters because it means **zoom/pan does not need a Pro animation preset** — you build it
yourself and it is both free and fully controllable.

```python
HOLD = 150.0  # seconds this image is held

seg = cc.VideoSegment(image_path, cc.trange("0s", f"{HOLD}s"))
# Slow push-in. 1.00 -> 1.08 over 150s is barely perceptible, which is the point.
seg.add_keyframe(cc.KeyframeProperty.uniform_scale, "0s", 1.00)
seg.add_keyframe(cc.KeyframeProperty.uniform_scale, f"{HOLD}s", 1.08)
# Optional drift; alternate direction per image so it does not feel mechanical.
seg.add_keyframe(cc.KeyframeProperty.position_x, "0s", 0.0)
seg.add_keyframe(cc.KeyframeProperty.position_x, f"{HOLD}s", 0.02)
```

Available properties: `position_x`, `position_y`, `rotation`, `scale_x`, `scale_y`,
`uniform_scale`, `alpha`, `saturation`, `contrast`, `brightness`, `volume`.

Keyframes are **not** supported on effect or filter parameters — only on segments.

### Sleep-appropriate motion budget

A sleep video is watched with eyes closing. Motion should be at the edge of perception:

- scale: **1.00 → 1.06~1.10** across the whole hold (never faster)
- drift: **≤ 0.03** normalised units, and alternate the sign between images
- never combine rotation with scale — it reads as drifting/nausea
- prefer push-in over push-out; pulling back reveals frame edges on a still

## Free transitions worth using

All verified `is_vip == False`. Names are the CapCut CN identifiers `pycapcut` uses.

| Name | Meaning | Default | Use for |
|---|---|---|---|
| `叠化` | cross-dissolve | 0.5s | **default choice** between images |
| `眩光叠化` | glow dissolve | 2.0s | chapter boundaries (longer, softer) |
| `色彩溶解` | colour dissolve | 0.5s | variation, same energy as 叠化 |
| `渐变擦除` | gradient wipe | 0.5s | occasional variety |
| `横向模糊` / `竖向模糊` | directional blur | 0.5s | motion-flavoured chapter change |

Avoid on a sleep channel even though they are free: `闪白` / `闪黑` (flash to white/black),
`白色烟雾`, `黑白闪光` — brightness spikes wake people up.

```python
seg.add_transition(cc.TransitionType.叠化, duration="0.8s")
```

The transition is attached to the segment that comes **after** the cut. All the dissolves
above have `is_overlap == True`, i.e. they consume time from both neighbours — leave at
least the transition length of headroom in each hold.

## Free intro/outro animations

Only 43 intro and 22 outro presets are free. For sleep, the usable ones are the quiet ones:

- intro: `渐显` (fade in), `模糊渐显` (blur fade in), `放大` / `缩小` (zoom in/out)
- outro: `渐隐` (fade out), `模糊渐隐` (blur fade out), `轻微放大` (slight zoom)

```python
seg.add_animation(cc.IntroType.渐显)
seg.add_animation(cc.OutroType.渐隐)
```

Everything else in the free set is shake/spin/split — wrong for this format.

> Prefer keyframes over intro/outro animations for the *main* motion. Animations are fixed
> short presets; keyframes span the whole hold and are tunable.

## Landmine: numbers are microseconds, not seconds

`pycapcut.time_util.tim()` treats a bare int/float as **microseconds**:

```python
cc.trange(15.0, 5.0)   # -> start=15µs, duration=5µs   (almost certainly a bug)
cc.trange("15s", "5s") # -> 15s / 5s                    (correct)
```

**Always pass time as a string with an explicit unit.** Route every time value through one
helper so this cannot be forgotten — `build_editable_draft.py` in this repo has a `sec()`
function that exists solely for this.

## Draft output

```python
folder = cc.DraftFolder(drafts_dir)          # %LOCALAPPDATA%\CapCut\User Data\Projects\com.lveditor.draft
script = folder.create_draft(name, 1920, 1080, allow_replace=True)
script.add_track(cc.TrackType.video)
...
script.save()
```

A valid draft is exactly two files in `<drafts_dir>/<name>/`:
`draft_content.json` and `draft_meta_info.json`. If those are not both present in CapCut's
own drafts folder, **the project will not appear in CapCut** — writing a JSON summary
somewhere else and calling it a draft is the failure mode this repo has hit before.

CapCut must be closed while writing, and the drafts folder must not be open in another
CapCut instance.

## Verifying instead of assuming

After building, assert against the emitted JSON rather than trusting the API:

```python
data = json.loads((Path(drafts)/name/"draft_content.json").read_text(encoding="utf-8"))
len(data["tracks"][0]["segments"])            # segment count
len(data["materials"]["transitions"])         # transitions actually written
json.dumps(data).count("uniform_scale")       # keyframes actually written
```

A proof-of-concept run with 2 images produced: 2 segments, 4 keyframe references, 1
transition, both draft files — confirming the recipe end to end.

## Recipe for a sleep audiobook

1. One image per ~150s of narration (low-stimulus pacing).
2. Ken Burns per image: `uniform_scale` 1.00 → 1.08 across the hold, drift ±0.02 alternating.
3. `叠化` 0.8s between images; `眩光叠化` 2.0s at chapter boundaries.
4. `渐显` on the first segment and `渐隐` on the last — never on every image.
5. Narration on its own audio track; captions from the SRT the pipeline already timed.
6. No filters by default. If colour grading is wanted, pick from the 112 free `FilterType`
   entries and keep it subtle.

Sources: [pyCapCut (GitHub)](https://github.com/GuanYixuan/pyCapCut) ·
[CapCut Standard vs Pro](https://www.capcut.com/resource/capcut-standard-vs-pro) ·
[CapCut keyframes guide](https://www.capcut.com/resource/how-to-add-keyframes-in-capcut)
