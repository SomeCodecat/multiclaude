# AI coding model ratings

What users say about the models multiclaude can route to, scored 0 to 100 by four AI judges (GPT, Claude, Gemini,
Mistral) that all read the same evidence. The routing starts from these numbers. They are opinions, not measurements.
Each run has its own dated folder and is never overwritten.

| Run | Page | Models |
|---|---|---|
| [2026-12-24](2026-12-24/) | [`2026-12-24/page/`](2026-12-24/page/) | 18 |

## Results of 2026-12-24

Mean of the judges. `*` = little evidence, `–` = none.

| Model | overall | features | hard | review | research | small | frontend | reliability | value |
|---|---|---|---|---|---|---|---|---|---|
| gemini-4-neon | 87 | 78 | 79 | 77 | 84 | 84 | 59 | 53 | 75 |
| gpt-6.3-astra | 79 | 76 | 68 | 88 | 64 | 76* | 89 | 41 | 65 |
| claude-opus-5.5 | 78 | 77 | 68 | 66 | 81 | 50 | 81 | 46 | 55 |
| mistral-flash-5 | 77 | 80 | 54 | 75 | 77 | 71 | 65* | 58 | 80 |
| claude-sonnet-5.6 | 74 | 71 | 47* | 40* | 35* | – | 85 | 40 | 60 |
| deepseek-v4.1-flash | 73 | 75 | 53 | 53 | 52 | 71 | 71 | 46 | 93 |
| gemini-4-carbon | 72 | 67 | 75 | 78 | 82 | 75 | 56* | 47 | 37 |
| gemini-4-hydrogen | 71 | 72 | 42 | 62 | 61 | 86 | 79 | 51 | 78 |
| claude-fable-5.2 | 69 | 61 | 65 | 72 | 79 | – | 80* | 41 | 21 |
| claude-haiku-5.5 | 68 | 77 | 50 | 71* | – | 87 | 39* | 60 | 86 |
| claude-sonnet-5.5 | 68 | 76 | 54 | 65* | 62* | 62 | 68* | 53 | 60 |
| glm-5.3 | 66 | 73 | 58 | 67 | 57 | 70* | 65 | 51 | 55 |
| gpt-6-luna | 65 | 72 | 38 | 78* | 45 | 81 | 56* | 43 | 88 |
| claude-opus-5.6 | 64 | 56 | 54 | 79* | 28 | 54 | 78 | 29 | 65 |
| mistral-large-4 | 54 | 59 | 46 | 81 | 72 | 59* | 35* | 47 | 34 |
| gpt-6.2-sol | 52 | 64 | 36 | 52 | 56 | 56* | 60 | 37 | 66 |
| gpt-6.1-terra | 50 | 56 | 25 | 80* | 53* | 73 | 49* | 35 | 59 |
| gpt-6.2-astra | 42 | 49 | 39 | 75 | 73 | 40* | 36 | 28 | 40 |

- Evidence: 2,484 Hacker News comments (1,706 people), of which at most 26 people per model were used, plus 311 Reddit
  excerpts seen through a search engine (exact wording not checked) and research notes.
- 29 of 1,815 cited references were not in the evidence and were dropped. A score without a real reference does not count.
- Median spread between judges: 11 points. Largest lean towards the own vendor: Claude, +1.7.
- Opus 5.6 and Sonnet 5.6 were three days old.

## In a run folder

`matrix.json` (all scores with judge, reference ids, spread), `judges/` (the four raw answers), `judge-prompt.md` (the exact
text every judge got), `page/` (the page and its data; open it through a local web server).

Raw comments and research notes are **not** in this public repository, because they contain usernames. They are kept only on
the machine that did the run, in `.claude/research/`.

## Doing it again

Work in a new folder under `.claude/research/` and run the scripts in `tools/` from inside it, in this order:

1. Update the model names: `collect.mjs` (`Q`, `SINCE`), `pack.mjs` and `verify.mjs` (`RE`), `pagedata.mjs` (`NAME`), `judge-prompt.md`.
2. `mkdir corpus && node collect.mjs corpus` gets the public comments, then `node pack.mjs` writes `evidence/`, one file per model.
3. Reddit and research notes: agents of several vendors get the same prompt. `notes.mjs` turns their answers into evidence.
   Its input paths name the jobs of the first run, so change them.
4. Give `judge-prompt.md` unchanged to one strong model per vendor, each in a folder that holds only `evidence/`. Save the answers as
   `judges/{gpt,claude,gemini,mistral}.json`.
5. `node combine.mjs`, `node verify.mjs`, `node pagedata.mjs`.
6. Copy the results to `docs/ratings/<date>/`, check them for usernames, add a line to the table above, and see what moved:
   `node docs/ratings/tools/compare.mjs docs/ratings/<old> docs/ratings/<new>`.
