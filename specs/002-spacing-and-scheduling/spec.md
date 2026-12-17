# 002 Scheduling

When each idea comes back, how an outcome moves its schedule, the longest gap, how firmly a workspace is held, backlogs, exam dates and how ideas are mixed in a sitting. The card, grading and error-loop content are 001; delivery times, sitting size and channels are 003; diagnosis is 006.

## Rules

### The schedule
1. The unit of scheduling is the idea (a key idea, term, problem type or arbitrary pair), not a question's wording. Each review asks one question of that idea, in a form chosen for that review.
2. Two schedules exist: "Adaptive" (a per-idea memory model, the default) and "Fixed" (four boxes (book L1826-1840) at 1, 3, 7 and 30 days, the last repeating; a miss moves an idea one box toward more practice; stored as `book`). Learners who already have a schedule stay on it until they choose. Imprint never switches schedule or memory-model version silently.
3. Due days are computed only from the attempt history and the learner's settings. Any override, setting change or schedule switch takes effect by replaying the history, and replaying gives the same result every time. The agent writes questions, grades and diagnoses; it never writes a due day.
4. Nothing the learner keeps retires. Every active idea always has a next due day (book L1838-1840, L5668-5674).
5. After grading, the learner sees when the idea comes back in plain words ("Back in 3 days", "Again tomorrow"). No algorithm name, box, interval table or recall percentage appears anywhere.

### Outcome to schedule
6. Right with Sure or Unsure → Good. Right with Guess → Hard. Only a minor detail missing → Hard; the missing detail aims the next question. Wrong, "Don't know", core missing, or any answer after a clue, aid or reveal → Again. There is no grade above Good. Under Fixed, Good moves up a box, Hard keeps the box (two Hards in a row drop one), Again drops one box.
7. Only Again opens a stuck point. Hard never does.
8. An easy right answer counts as right; effort is not scored.
9. Only the first scored attempt per idea per local day changes the schedule. Later same-day attempts are kept for correction and feedback.
10. Scheduled gaps are at least one local day. The only shorter returns are the same-sitting retry after a miss (book L5651-5653) and, for arbitrary pairs such as names and faces, a recheck a few minutes later in the sitting (book L5660-5662). Neither changes the schedule. Adaptive never schedules a return under one day of its own; any randomisation is reproducible from recorded inputs.
11. These attempts never change the schedule: tries before reading, say-backs, same-sitting retries, unreadable or irrelevant work, goal-only tries with no source (004), and work handed in after the answer was revealed.
12. An item left before committing is "not answered": nothing is recorded against the idea and it stays due.
13. Attempts before an idea's due day (quizzes the learner starts, tag quizzes, the weekly quiz, a prerequisite asked during a diagnosis) count as early reviews: a right answer never moves the idea later than its existing due day; a miss counts as a miss.

### Forms and abilities
14. Each idea's reference form is the hardest form it has passed, or the form it was first asked in. A miss at a harder form keeps the due day, opens no stuck point, and is not counted as forgetting; the next question steps back one form. A miss at the reference form or easier is Again.
15. Question forms follow memory strength: weak → recall, fill in the blank; stronger → explain, compare; strong → apply, a new example. The learner's "Remember more details" / "Rebuild from key ideas" choice shifts the mix but never removes either kind (007).
16. Harder forms unlock from evidence of memory (later-day right answers), not from gap length, so a short longest gap never blocks them.
17. Evidence is kept per ability (recognising vs producing, reading vs writing), each with its own due day inside the one idea; which abilities are practised follows the goal (009). A right or wrong answer in one never counts for the other, and rule 9 applies per ability.
18. An ability never passed is practised on its own: asked the day after the other direction is first passed, then at least every 3 days until its first checked pass, then on its own schedule.

### After a miss
19. Again opens a stuck point on the idea. The idea is retried once in the same sitting (001 R38). That retry is not scored.
20. The idea is due again the next local day and returns in a later sitting each day until it closes (001). It is not re-asked in further sittings the same day (book L194-199).
21. On close, the idea continues from its post-miss state: one box down under Fixed, the post-miss memory estimate under Adaptive (book L1836-1838).
22. When 006 R4 triggers, the daily re-ask stops and diagnosis takes over. The idea stays scheduled.
23. A stuck point recorded as a new idea, or the parts of a split question, are admitted at once and due the next day; they take the day's room for new material, never the other way round. Reverting a split restores the original's schedule. Every rewrite or split is a revision the learner can see and revert; a split original is kept, marked split, with its history.

### Longest gap
24. The learner can set "Longest time before a question comes back" for everything and per workspace; the workspace value wins for its ideas. The minimum is 1 day.
25. The default is the schedule's own maximum: 30 days under Fixed, the model's maximum under Adaptive, shown as "No limit".
26. Under Fixed, a lower value shortens the last box and clamps the others; a higher value stretches only the last box.
27. A new limit applies from each idea's next scheduling. On lowering, ideas due beyond the new limit are brought inside it, and any that become overdue are spread over the following days by priority, all due within the smaller of the new limit and 14 days.

### How much is asked
28. There is no daily cap and no quiet hours. A usual time picks the hour (003), never the due day.
29. Imprint proposes how firmly each workspace is held from its goal (keep firmly / keep / keep lightly), with a one-line reason. It applies only once the learner confirms, the learner can change it any time, and it never goes below "keep lightly". Until confirmed it is "keep". Under Adaptive it sets how firmly ideas are held; under Fixed it changes only how much new material starts and the form mix (book L1653-1658).
30. Ideas made at an "I got here" mark that are asked at the mark are due the next day (book L5663-5666). The rest wait and start over the following days, first in line for new material.
31. New ideas from passages the learner asked about or annotated start first. An idea built from parts (a prerequisite definition, radicals before a character) starts after its parts (007, 009).
32. When due reviews exceed the learner's usual sitting time, new material slows until they are caught up. There is no fixed daily number. Nothing tells the learner they are behind.

### Breaks and backlog
33. After a break nothing resets. Due ideas are ordered by importance to the goal, then by how likely they are forgotten (Adaptive) or how overdue relative to their gap (Fixed).
34. The first sitting after a break holds only the highest-priority ideas; its size is 003's.
35. An overdue right answer is credited for the gap it actually survived. An overdue miss is Again (book L1817-1822).
36. No banner, overdue count or guilt copy appears about a backlog or slowed new material.

### Exam date
37. The learner can set and clear an exam date on a workspace. The learner can mark an exam as essays.
38. Until the exam, the ideas it depends on are held at "keep firmly" and get at least one scored review before the exam day.
39. The day before the exam, a mixed review quiz of that workspace's due and weakest exam ideas replaces its other due items; answers count as early reviews (book L1028-1029, L1146-1150).
40. No cramming: rules 9 and 10 hold until the exam (book L194-199, L1361-1386).
41. When the exam can't be fully covered, the exam wins over the longest gap and normal priority: most important and weakest first, and Imprint says once, plainly, what won't get a check. New material for that workspace waits until after the exam.
42. After the exam date the exam weighting lifts. Nothing is dropped.

### Mixing in a sitting
43. An idea is mixed with other types only after the learner has a first grasp of it (book L5723-5727): its first right or partly right answer.
44. When an alternative exists, no two items of the same type or idea sit back to back, and related ideas in a workspace sit near each other; ideas from other workspaces add spacing only (book L1854-1859, L5747-5754). No blocked drills (book L5728-5731).
45. Two ideas recorded as confused with each other are eligible for the same sitting, for a contrast question; their due days are unchanged (book L1854-1859).
46. While answering, only the area or workspace name shows, never the section, chapter or tag (book L5741-5746).
47. Sittings the learner starts can mix workspaces (everything due, or a tag).

### Record
48. Every schedule records its scheduler, model version, weights, settings (target recall, longest gap, randomisation), day boundary, time zone and randomisation inputs, so replaying gives the same result. An upgrade is a recorded change the learner can see.
49. Personal tuning of Adaptive waits for about 400 scored reviews, uses only attempts in the record, and each tuning is a recorded change.

### Review list
50. Review lists every idea, grouped by area and workspace, with when it is due in plain words ("Due now", "Tomorrow", "Fri, 18 Dec"). A due idea shows only its source and pages, never its title. Choosing an idea or a group starts a quiz on it; answers before the due day are early reviews (rule 13).

## Edge cases
- Unreadable or irrelevant work: no grade, no schedule change (001).
- A grade that arrives later binds to its original attempt and day; the history replays in order.
- A changed grade or a disagreement upheld replays the history.
- A new grading model never re-grades old attempts.
- Days are the learner's local days with a 04:00 rollover; travel never makes an idea due twice on one day or skips one.
- Paused workspace: schedules are kept; on resume its ideas compete by priority.
- Deleted resource: the learner chooses whether its ideas keep coming back; attempts are kept.
- Deleted workspace or area: its resources move to Unsorted with their ideas, attempts and schedules; the workspace's own settings are dropped and its ideas follow the general ones.
- Two target languages in one sitting are not placed back to back when an alternative exists.
- Exam set for today: one short mixed quiz now as early reviews, nothing else changes. An idea reviewed today or yesterday counts as covered for an exam tomorrow.

## Done when
- Replaying any history twice, or through Fixed → Adaptive → Fixed, gives identical schedules for every idea.
- In 365-day simulations with longest gaps of 30, 90 and 365 days, every scheduling stays within the limit in force, every active idea always has a due day, and after a lowering every idea is due within the smaller of the new limit and 14 days.
- No idea's schedule changes more than once per ability per local day (rule 9, rule 17), including the week before an exam; no agent output writes a due day.
- Every Again is due the next local day; no harder-form miss changes a due day or opens a stuck point; no stuck point closes on a same-day or assisted answer.
- After a simulated 21-day break with 400 due, nothing resets and the first sitting holds only the highest-priority ideas.
- With an exam 20 days out, every exam idea that fits is offered a scored review before the exam, and any shortfall is stated once.
- A text audit finds no algorithm name, box number, interval table or recall percentage in the product.

## Not doing
- A grade above Good ("Easy").
- A daily cap, quiet hours or a fixed daily number of new ideas.
- A fixed ceiling on Adaptive's longest gap beyond what the learner sets.
- Retiring ideas, or Imprint pausing, lightening or dropping anything on its own.
- A separate exam algorithm or cramming mode.
- Backlog counts, "behind" messages or streaks.
