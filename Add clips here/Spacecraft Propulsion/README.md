# Spacecraft Propulsion: add clips here

Drop new short videos for **Spacecraft Propulsion** into this folder. Any of these work:

- the zip the clip maker gives you (e.g. `Shorts_T1-T2.zip`), no need to unzip
- an unzipped pack folder
- loose `.mp4` files, ideally with the pack's `manifest.json`

Then either ask Claude to "add the new clips", or run `npm run add-clips` in the project folder.
That copies them into the app, checks them and publishes the site. On your phone, open
Clip Scroller, switch to **Propulsion** and tap **Download clips**.

To replace a clip (e.g. one with the wrong audio), drop in the fixed video with the same clip
id at the start of its name (e.g. `T03_C03_...mp4`). Your progress on it is kept.

This module is completely separate from the others in the app: its own clips, progress,
settings and stats. File names follow `T<topic>_<C|R|E><nn>_<type>_<slug>_tier<A|B>_d<1-3>_<seconds>s.mp4`.

Once published, the files here can be deleted: the app's copy lives in `docs/clips/propulsion/`.
