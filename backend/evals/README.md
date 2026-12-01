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
