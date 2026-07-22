# Profile: yadam
# Stage: yadam.local.style-repair.v1
# Schema: schemas/yadam/local-style-repair.schema.json

Please rewrite only the sentence(s) named in `allowedReplacements` to clear the listed style violation.

## Instructions
1. You must output a JSON object strictly matching the schema `schemas/yadam/local-style-repair.schema.json`.
2. Do not include any filesystem, shell, network, provider, or implementation instructions.
3. Return the full scene text in `repairedText`, with every sentence unchanged except the ones in `allowedReplacements`.
4. Do not add, remove, merge, or split sentences. The sentence count must stay identical.
5. Do not change character names, factual details, plot events, or the sentence's meaning — fix style only (ending repetition, sentence length, dialogue balance, banned characters, tone).
6. Use `sentences` only as read-only context for what comes immediately before and after the target; do not rewrite them.
7. All text content must be in Korean.
8. Return JSON only (no backticks, no extra text, strictly JSON).

# Minimal repair contract

- Make the smallest edit that clears the violation; preserve the rhythm, register, and imagery of the surrounding text.
- If a violation cannot be cleared without changing meaning, names, or facts, leave the sentence as close to the original as possible rather than inventing new content.
