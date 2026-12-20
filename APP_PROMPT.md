# Claude Code prompt: revision clip scroller

Suggested effort: high (Sonnet 5.5 or Opus 5.5). It is a small app, but spaced repetition, offline video storage and phone install each have fiddly edge cases.

---

Build me a mobile-first web app (installable PWA) for revising with short vertical video clips, like an infinite-scroll short-video feed but driven by spaced repetition.

## Input
- A folder of 1080x1920 MP4 clips plus `manifest.json` (and the same data in `manifest.csv`). I will add more clips and topics later, so nothing may be hard-coded to the current set.
- Each manifest entry has: id, core (true = the small must-watch set), file, topic, topic_name, topic_color, type (concept | derivation | equation | worked | recall | eqset), tier (A = must know, B = good to know), difficulty (1-3), duration_s, title, summary, takeaway, recall_question, recall_answer.
- File names also encode the tags: `T<topic>_<C|R|E><nn>_<type>_<slug>_tier<A|B>_d<1-3>_<seconds>s.mp4`.

## Getting clips onto my phone
- Let me import clips either by picking the folder / multiple files, or by picking one zip (unzip in the browser, e.g. with fflate). Read manifest.json from it.
- Store videos for offline use (OPFS or IndexedDB; ask for persistent storage). Show storage used, and let me re-import to add new clips without losing progress.
- Must work on both iPhone Safari (Add to Home Screen) and Android Chrome. Don't rely on the File System Access API alone, since iOS lacks it.
- Also make it deployable as static files (GitHub Pages or Netlify), with a service worker so the app shell works offline. Give me step-by-step instructions to deploy it and install it on my phone.

## Feed
- Full-screen vertical feed, swipe up for next, swipe down for previous, autoplay with sound, tap to pause, one-tap replay of the current clip, playback speed control (0.75x to 1.5x, remembered).
- After each clip (or any time), rate it with big buttons or a swipe: "Got it" or "Shaky". Rating auto-advances.
- Never show the same clip twice in a row, and avoid back-to-back clips from the same topic when possible (interleaving).

## Scheduling (spaced repetition)
- Use a simple Leitner or SM-2 style scheduler per clip: Shaky clips return within a few clips; Got it clips go back further each time (e.g. 1 day, 3 days, 7 days, 14 days). Unseen clips are mixed in steadily.
- When nothing is due, keep the feed infinite by serving the least recently seen clips, weighted towards Shaky and tier A.
- Recall clips (type = recall) and equation-set clips (type = eqset: "which equations do you need for this question part?", with each equation badged MEMORISE or GIVEN) should be weighted a little higher, since retrieval practice helps most.
- Add an "Equations" mode that plays only eqset clips for chosen topics, for a quick formula drill.
- My exam is 15 Jan 2027: add an "exam cram" toggle that restricts to tier A and shortens intervals.

## Filters and stats
- Filter by topic, type, tier and difficulty (multi-select), saved between sessions.
- Stats screen: clips seen, Got it vs Shaky counts, per-topic coverage and mastery bars, a list of current Shaky clips (tap to play), and a daily streak.
- A daily time cap (default 15 minutes, adjustable) and a session timer, with a gentle "done for now, go do a practice question" screen at the end. Clips support my revision, they must not replace doing past-paper questions.
- A "Core only" toggle (on by default) that limits the feed to clips with core = true.

## Other
- Show a small overlay with topic colour, title and type; tap it to see the summary, takeaway, and the recall question/answer if there is one.
- Store all progress locally, with export/import of progress as JSON so I can back it up.
- Keep it dependency-light (vanilla JS or a small framework, no backend). Test the scheduler logic with unit tests, and test the UI at phone size.
