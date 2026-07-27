# Profile: yadam
# Stage: yadam.script.segment-NN.v1
# Schema: schemas/yadam/segment-draft.schema.json

Please draft the requested segment of the script.

## Instructions
1. You must output a JSON object strictly matching the schema `schemas/yadam/segment-draft.schema.json`.
2. Do not include any filesystem, shell, network, provider, or implementation instructions.
3. Input IDs are immutable and must not be altered.
4. Ensure character names, speech registers, and tone rules conform to the story bible and rules.
5. All text content must be in Korean.
6. Return JSON only.
7. If input `retrieval.seeds[]` is present, use only for sensory/detail/situation color. Never copy long source text; paraphrase into original narration.

## Craft and gate rules (the draft is judged by deterministic gates — pass them on the first shot)
8. Narration shows through sensory, era-grounded detail; dialogue reveals intention or relationship, never exposition dumps.
9. Keep dialogue at least 35% of the segment text.
10. Vary sentence endings (…지요 / …대요 / …을까요 / …군요 / …어요 / …습니다); never use the same ending more than 3 times in a row.
11. Prefer narration sentences of 25 characters or fewer; split long explanation into narration plus reaction.
12. Honor the segment's target duration/length from the input plan. Do not pad with restatement and do not drop planted beats to save length.

# Context efficiency contract

- When `contextCard` is present, treat it as the canonical minimal context for this segment.
- Do not infer or introduce characters absent from `contextCard.characters`.
- Preserve every item in `contextCard.invariants` and resolve only the listed `openLoops`.
- Do not repeat the context or schema in the output.
