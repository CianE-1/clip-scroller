# Clip Scroller: deploy and install

The app is the `docs/` folder: plain HTML, CSS and JavaScript, with no build step and no backend.
GitHub Pages serves it straight from that folder.

```
docs/            the app (this is what gets published)
  clips/         the clip pack the site offers for download (made by `npm run pack`)
  js/            scheduler.js, stats.js, zip.js, manifest.js, importer.js, db.js, app.js
  sw.js          service worker (offline app shell)
tests/           unit tests (npm test)
scripts/         pack-clips, make-icons, serve (local test server)
```

> **Privacy note.** A GitHub Pages site on a free account comes from a **public** repository, so
> anyone with the link can download the clips in `docs/clips/`. If you don't want that, delete
> `docs/clips/` before you push and import the zip on your phone instead (see "Other ways to get
> clips on the phone" below). Your progress never leaves your phone either way.

## 1–2. Publishing (done)

Already set up: the repository is **https://github.com/CianE-1/clip-scroller** (public), and GitHub
Pages serves `docs/` from the `main` branch.

**The app is live at https://ciane-1.github.io/clip-scroller/**

Every `git push` to `main` republishes it within a minute or two.

## 3. Install it on your Samsung (Android)

1. Open **https://ciane-1.github.io/clip-scroller/** in **Chrome** on the phone.
2. Tap **Download clips** (Spacecraft Propulsion is about 166 MB, so Wi-Fi is best).
3. Tap Chrome's **⋮** menu, then **Add to Home screen → Install**. Clip Scroller now opens full screen
   from its own icon and works offline.
4. Open it from the icon and tap **Start**.

Tips:
- Use the **same browser** every time. Chrome and Samsung Internet keep separate storage, so clips and
  progress saved in one don't show up in the other. (Samsung Internet also works: **≡ menu → Add page
  to → Home screen**.)
- Installing the app makes its storage "persistent", so Android won't clear the clips to free up
  space. **Library** shows whether that's switched on.
- **Library → Export progress** saves a backup `.json`. **Import progress** restores it, for example
  on a new phone.

iPhone: open the link in Safari, tap **Share → Add to Home Screen**, then open it from the icon
and download or import the clips there.

## 4. Modules and adding clips

The app has one **module** per course (Spacecraft Propulsion, Structures 3, Aerodynamics 3), listed
in `docs/modules.json`. Each module is completely separate: its own clips, progress, settings,
filters, stats, streak and exam date. Switch module on the start screen or in **Library** (the small
module label in the feed's top bar opens it). Progress backups are per module too.

To add clips, drop them in that module's folder inside **`Add clips here/`**: the zip the clip maker
gives you, an unzipped pack folder, loose `.mp4` files with the pack's `manifest.json`, or a single
fixed `.mp4` (keep its id, e.g. `T03_C03_...`, to replace that clip). Then either ask Claude to
"add the new clips", or run:

```powershell
npm run add-clips    # copies them into docs/clips/<module>/, runs the checks, commits and pushes
```

On the phone, open the app, switch to that module and tap **Download N clips**. Only new or changed
clips download, and progress is kept. The files in `Add clips here` can then be deleted.

(`npm run pack` does the copy step only, without publishing. To add a module, add an entry to
`docs/modules.json` and a matching folder in `Add clips here/`.)

Topic numbers follow course order. If a pack numbers them differently, renumber after packing, e.g.
`npm run renumber -- aerodynamics 8=1 1=5` (all moves at once). It renames the videos and records
the change in the module's manifest. The app then moves clips already on the phone, their progress
and any switched-off topics to the new numbers without re-downloading. Later packs of the old files
follow the new numbers too. See `Add clips here/CLIP_FORMAT.md` for the naming the clip maker should use.

Updating the app code works the same way: commit, push, and the phone picks up the new version the
next time it opens online.

## Other ways to get clips on the phone

You don't need the site's copy. In **Library** (or on the first screen):
- **Import zip**: pick a zip of a clip folder, such as `Shorts_T1-T2.zip` from OneDrive or Downloads.
  It's unzipped on the phone.
- **Pick files**: select the `.mp4` files together with `manifest.json`.
- **Pick folder**: desktop browsers only.

Re-importing adds new clips and updates their notes without touching your progress. Clips without a
manifest entry get their tags from the file name (`T01_C03_concept_slug_tierA_d1_45s.mp4`).

## Running it locally

```powershell
npm test          # scheduler, stats, manifest and zip unit tests
npm run serve     # http://localhost:8765  (http://localhost:8765/__phone = phone-sized frame)
```

## How the feed is scheduled

All spacing is counted in **clips watched**, not days, so the feed works the same however you
spread out your sessions.

- **Shaky**: the clip comes back after 3–5 other clips.
- **Got it**: the gap doubles with each Got it in a row. With *N* clips in the feed it's about
  *N*/3, then 2*N*/3, 4*N*/3, capped at 2*N* (at least 6 clips, and ±15% random). For example, with 24 clips that's
  roughly 8 → 16 → 32 → 48 clips, so even mastered clips keep coming round to be rewatched.
  The gaps grow as you add more clips. A Shaky resets the clip to the short gaps.
- **Why these numbers**: retrieval-practice research finds that the size of the gaps matters most
  and an almost-immediate re-test adds little (Karpicke & Bauernschmidt, 2011). Longer gaps
  between successful recalls give better long-term memory (the spacing and lag effects; Cepeda
  et al., 2006). That's why the first Got-it gap is a third of the pool rather than a couple of
  clips, and why it keeps expanding.
- **Order**: the feed always plays whichever clip is most overdue compared with its gap. So it
  never runs out, and it balances itself: the more clips are Shaky, the more of the feed goes to
  them.
- Recall clips get 20% shorter gaps and tier B clips 40% longer. When several clips are due, tier A
  and recall clips go first.
- **Exam cram** keeps only tier A clips and makes the gaps 40% shorter.
- Unseen clips are mixed in steadily: at least 1 in every 3 until all have been seen. Within each
  topic they come in order (C01, C02, …, then the recall clips).
- The same clip never plays twice in a row, and the next clip comes from a different topic whenever
  one is available.

## Feed modes, topics and core

The switch at the top of the feed (also on the start screen) picks which clips play:

- **Mix**: everything.
- **Learn**: only the teaching clips (C clips: concept, derivation, equation, worked).
- **Revise**: the test-yourself clips: quick recall (R) and equation sets (E).
- **Equations** ("Eqns" on narrow phones): equation sets only, for a quick formula drill.

**Topics**: tap a topic on the start screen or in Filters to switch it off or on (All / None for
everything). Topics you add later start switched on.

**Core only** (in Filters, on by default) keeps the must-watch set the pack marks as core.

All of these are remembered and combine with each other and with Exam cram. Your progress is
shared across them, so a clip rated in one mode keeps its place in the others.

Gestures: swipe **up/down** for next/previous, swipe **right = Got it**, swipe **left = Shaky**, tap to
pause. **Undo** appears for a few seconds after each rating. On a computer: arrow keys,
<kbd>Space</kbd>, <kbd>G</kbd>/<kbd>S</kbd>, <kbd>R</kbd> to replay, <kbd>M</kbd> to switch feed mode.
