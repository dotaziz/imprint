# 003 Delivery and workspace timing

When due questions reach the learner, through which channels, in what size of sitting, and what a notification shows. Which ideas are due and in what order is 002; the card, commit and grading are 001; message wording is 008.

## Rules

### Usual times
1. The learner sets a general usual time: one or more times of day, each with the days it applies (every day by default) (book L5594-5596).
2. Each workspace either follows the general usual time or has its own times and days, set in one row from the workspace.
3. The first time a workspace without its own time has ideas due, Imprint asks once in the conversation when that workspace's questions should come, with a suggested time. Until it is answered, the workspace follows the general usual time.
4. Until the learner has set any usual time, Imprint pushes nothing. Due questions show as cards when the learner is in Imprint.
5. Each workspace has a send rule: "At my times" (default) or "Only when I'm in Imprint". Pausing a workspace stops everything for it.
6. Usual times are local clock times in the learner's current time zone.
7. A usual time only picks the hour on the due day. It never changes when an idea is due (002 owns due days).

### Pushes
8. At a usual time Imprint delivers every idea due by then in the workspaces using that time, in 002's order, as one batch with one notification.
9. Deliveries due within 30 minutes of each other merge into one batch and one notification, sent at the earliest of the merged times.
10. Imprint pushes nothing outside usual times, except one catch-up (rule 11). At other times due questions appear as cards at natural breaks in Imprint: opening a workspace, after "I got here", at the end of a sitting, when a file finishes.
11. If a usual time passes while Imprint could not deliver (computer asleep or off, Imprint not running), Imprint sends at most one combined catch-up push, and only if delivery becomes possible within 3 hours of the latest missed time and before the next usual time. Otherwise the questions wait as cards and join the next usual time.
12. While the learner is reading, in study mode or answering, Imprint pushes nothing and shows no new batch. A batch due then appears as a card at the next natural break, and that counts as its delivery.
13. An unanswered batch is never notified again. Its questions join the next batch. Ignoring a batch is "not answered" (001), never a miss.
14. There are no quiet hours and no daily cap. The device's Do Not Disturb covers nights; how much is asked comes from 002.

### Sittings
15. A batch opens on its first question. No count, progress figure or "behind" message comes before it.
16. A batch holds everything due for its slot, split into sittings of about 5 minutes of estimated effort, not a fixed number of questions. After each sitting there is a natural stop; if the learner stops, the rest stay due with nothing recorded against them and no extra notification.
17. After 7 or more days away, the first sitting, pushed or started by the learner, is about half size (2-3 minutes) and does not mention the absence. Later sittings return to normal size.
18. Long problem work, the 10-minute free recall and the weekly paragraph are never pushed inside a sitting. Imprint offers them for the learner to start.
19. The weekly step is offered at a usual time on a weekday the learner chooses, Friday by default (book L5608-5609).
20. A missed idea comes back on the day 002 schedules, at that day's usual time. Delivery creates no extra slots for it. Sitting boundaries leave room for 001's same-sitting retry.

### Notifications
21. Questions arrive as cards in the conversation (always on) and as desktop notifications (on by default), and by email or WhatsApp when the learner opts in (rule 33).
22. A notification's title is "Questions ready" and its body "About 5 minutes."; the badge and tray show no more than that. A newer notification replaces the one before it. The workspace name ("About 5 minutes in Biology.") appears only if the learner turns on that switch. No question, answer, clue, memory aid, grade, source text or other learner content ever appears; the workspace name is the only exception, and only with that switch on.
23. A notification has no reveal or answer action. Opening it goes to the first question.
24. Notification text is plain and fixed: no streaks, guilt, "you missed", or wording varied to raise opens.
25. If a device's notification permission is denied or withdrawn, Imprint says so once in the conversation, keeps delivering as cards, and does not ask again unless the learner opens the setting.
26. Every delivery is recorded: when, which channel, which ideas, whether it was opened and answered. The record does not affect the schedule.

### Answering from a notes-app page
27. From a batch, the learner can choose to answer on a notes-app page. Imprint writes a page into the synced folder with numbered questions, a confidence row per question (Sure, Unsure, Guess, Don't know) and a "Done" box, with no answers or clues. Before the first page, Imprint says the questions will be written to the learner's synced folder and its cloud service.
28. When the page returns with "Done" ticked, each numbered answer with a circled confidence, or a circled "Don't know", is committed and matched to its question. If a match is unclear, Imprint asks instead of guessing. Ticking Done is the hand-in for these answers (an exception to 001 R8).
29. Without "Done" ticked, nothing is graded; Imprint asks once whether the page is finished, and later syncs become the current draft; earlier captures are kept as revisions.
30. A question with no answer and no circle is not answered (001) and stays due. Unreadable or irrelevant answers are never graded as wrong; Imprint asks for them again.
31. Asking for a clue moves that question into Imprint; any page answer to it is kept as work, not scored.
32. If a question is answered both in Imprint and on a page, the earliest committed valid attempt is scored. The other is kept with its work, not scored, and the learner is told.

### Email and WhatsApp
33. Email and WhatsApp are opt-in channels for due batches. They carry the same batch as the notification, follow the workspace's usual time, and say plainly before the first send what leaves the device, where it goes and any cost.

## Edge cases
- A usual time skipped by a daylight-saving jump fires at the first valid minute after it; a time that occurs twice fires once.
- Crossing time zones never causes two deliveries for one slot or skips a day's slot.
- A synced page for a batch already answered elsewhere joins the history as extra work and changes no grade.
- A page photo with answers to several questions is split by the written numbers; if unclear, Imprint asks.
- Ten workspaces with spread-out times give one notification per time; that is the learner's choice.
- A large backlog: the batch is uncapped but comes in short sittings in 002's order; Imprint never says how far behind the learner is.
- All pushes turned off: questions still appear as cards in Imprint; nothing is lost.

## Done when
- With the computer awake and the learner not active in Imprint, every batch is pushed within 5 minutes of its usual time (earliest merged time for merged batches).
- An audit of every notification, badge and tray item finds no question, answer, clue, aid, grade or source text.
- Across days of ignored batches or computer downtime, the learner gets at most one notification per usual time and one catch-up on wake, and no idea records a miss.
- Two deliveries within 30 minutes always produce exactly one notification; across a daylight-saving or time-zone change each usual time delivers once per day.
- Every batch opens on a question, and a workspace's usual time can be set in 2 actions or fewer.
- Every returned notes page answer attaches to the right question or Imprint asks; none without a committed confidence or "Don't know" is scored.
- Every answer received by email or WhatsApp shows its submitted work with its attempt.
- No push arrives outside usual times except one catch-up, and none while the learner is reading, studying or answering.

## Not doing
- A phone app, phone notifications, or answering away from home (the phone paired on home Wi-Fi is only a camera for answers).
- Calendar events or slots.
- Messaging-app bots or text messages.
- Widgets, lock-screen cards or watch faces that show a question or answer.
- Listen-and-say practice away from the screen.
- Quiet hours or a daily cap.
- Wording or timing tuned to raise open rates.
