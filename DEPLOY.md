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

## 1. One-time setup on your PC

You need a free GitHub account (https://github.com/signup). Git and the GitHub CLI (`gh`) are
already installed on this PC.

Open a terminal in this folder (`Clip Scroller`) and run:

```powershell
gh auth login                 # choose GitHub.com, HTTPS, "Login with a web browser"
git init -b main
git add .
git commit -m "Clip Scroller"
gh repo create clip-scroller --public --source . --push
```

## 2. Turn on GitHub Pages

Either in the browser:
1. Open your repo on github.com, then **Settings → Pages**.
2. Under **Build and deployment** pick **Source: Deploy from a branch**.
3. Choose **Branch: main**, folder **/docs**, and click **Save**.

Or with one command:

```powershell
gh api -X POST "repos/{owner}/clip-scroller/pages" -f "source[branch]=main" -f "source[path]=/docs"
```

After a minute or two the site is live at **`https://<your-github-username>.github.io/clip-scroller/`**.
(**Settings → Pages** shows the exact link.)

## 3. Install it on your Samsung (Android)

1. Open the link in **Chrome** on the phone.
2. Tap **Download clips** (about 47 MB, so Wi-Fi is best).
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

## 4. Adding more clips later

1. Put the new pack folder (with its `manifest.json` and `.mp4` files) inside this project folder,
   e.g. `Clip Scroller/Shorts_T3-T4/`.
2. Run:
   ```powershell
   npm run pack                       # copies every pack's clips into docs/clips and merges manifests
   git add docs
   git commit -m "Add topics 3-4"
   git push
   ```
3. On the phone, open **Library**: it shows **Download N new clips from this site**. Only the new
   clips are downloaded, and your progress is kept.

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
  *N*/3, then 2*N*/3, 4*N*/3, capped at 2*N* (at least 6 clips, and ±15% random). With 24 clips that's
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

Gestures: swipe **up/down** for next/previous, swipe **right = Got it**, swipe **left = Shaky**, tap to
pause. **Undo** appears for a few seconds after each rating. On a computer: arrow keys,
<kbd>Space</kbd>, <kbd>G</kbd>/<kbd>S</kbd>, <kbd>R</kbd> to replay.
