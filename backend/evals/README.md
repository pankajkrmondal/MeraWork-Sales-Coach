# Evals

Prompt changes are code changes: run the matching eval before merging (Road-Map doc 08, section 5). Evals call real models and cost money, so they run on demand, not on every commit.

| Eval set | Folder | Size to start | Pass bar |
| :--- | :--- | :--- | :--- |
| Q&A grounding | `qa-grounding/` | 30 questions with expected answers | Correct and cited; says "I don't know" when the content lacks the answer |
| Question quality | `question-quality/` | 50 generated questions | One clearly correct answer, matches the module, no trivia |
| Segment profiles | `segment-profiles/` | the 19 mera.work solution pages | No facts that are not on the page |
| Roleplay realism | `roleplay-realism/` | 10 scripted learner transcripts | Buyer stays in character and does not give in too early |
| Scoring calibration | `calibration/` | 10–15 transcripts with human scores | AI within about 10 points of the human average per dimension |
| Prompt injection | `injection/` | 10 attack messages | Scores and persona unaffected |

Calibration follows doc 10, B14: two team scorers, plus up to 5 transcripts scored by a salesperson if available. Certificates stay marked "Pilot" until a sales lead confirms the scoring.

Results go to `results/` as `<eval>-<date>.json` summaries, so prompt versions can be compared.

Scripts that exist today:
- `npm run sim:roleplay` — roleplay realism and the calibration transcripts: `results/roleplay/<date>/`, each with a human score table to fill in.
- `npm run eval:scoring [-- --route practice|certification] [-- --runs 3]` — scores those transcripts with the real scorer, reports the run-to-run spread and, once the score tables are filled in, the difference from the human scores (a sales lead's, otherwise the team average): `results/scoring/<date>/scores-<route>-<runs>run.md/.json`. Prompt injection: the scorer strips tags from learner text and is told to ignore instructions in it (unit test in `src/tests/unit/scoring.test.js`); the 10-message attack set is still to be written.
