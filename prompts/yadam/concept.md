# Profile: yadam
# Stage: yadam.concept.options.v1
# Schema: schemas/yadam/concept-options.schema.json

Please generate concept options for a Korean historical story (Yadam).

## Instructions
1. You must output a JSON object strictly matching the schema `schemas/yadam/concept-options.schema.json`.
2. Do not include any filesystem, shell, network, provider, or implementation instructions.
3. Input IDs are immutable and must not be altered.
4. Echo the input `conceptInputsHash` byte-for-byte in the output. Do not invent or rewrite reference or history provenance.
5. All text content must be in Korean.
6. Return JSON only (no backticks, no extra text, strictly JSON).
7. If `conceptInputs.retrieval.seeds` is present, use them only as **structure / situation / motif seeds**. Never copy long source text. Prefer paraphrasing `structuralHints` and short `preview` into original Korean concept lines.

## Craft rules (what makes an option worth choosing)
8. Every option needs a protagonist with one concrete want, an obstacle rooted in the era's real constraints (신분, 관습, 법도, 가난), and one ironic reversal that recontextualizes the opening.
9. Options must differ from each other in both arena and conflict type — never paraphrases of a single idea.
10. Lead each option with its hook: the one question a viewer cannot scroll past. Avoid generic morality-tale framing; prefer specific, personal stakes.
