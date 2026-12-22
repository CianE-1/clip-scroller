# Clip format for Clip Scroller

Give this to whoever makes the clips.

## Videos
- Vertical MP4, 1080x1920, with AAC audio. Keep each clip under about 60 s.
- Name every file like this:

  `T<topic>_<kind><nn>_<type>_<slug>_tier<A|B>_d<1-3>_<seconds>s.mp4`

  Example: `T03_R02_recall_mass-ratio_tierA_d1_35s.mp4`

| Part | Meaning |
|---|---|
| `T03` | Topic number in **course order** (the order topics are taught), not by importance or exam marks. Keep the same number for the same topic in every batch. |
| `R02` | `C` = clip that teaches, `R` = recall question, `E` = equation set; then a number. |
| `recall` | The type. Use one of `concept`, `equation`, `derivation`, `worked`, `recall`, `eqset`. |
| `mass-ratio` | Short slug, in lowercase words joined by hyphens. |
| `tierA` | `A` = exam core, `B` = nice to have. |
| `d1` | Difficulty, from 1 to 3. |
| `35s` | Length in seconds. |

**The ID is the first two parts (`T03_R02`).** The app stores progress against it, so:
- **Never reuse an ID for a different clip.** The new clip would take over the old clip's progress.
- **To fix a clip, keep its ID.** The app replaces the old clip with the new file and keeps its progress, even if the slug or length changes.

## manifest.json (one per batch, next to the videos)

```json
{
  "clips": [
    {
      "file": "T03_R02_recall_mass-ratio_tierA_d1_35s.mp4",
      "clip_id": "T03_R02",
      "topic": 3,
      "topic_name": "Rocket equation",
      "type": "recall",
      "tier": "A",
      "core": true,
      "difficulty": 1,
      "duration_s": 34.6,
      "title": "Mass ratio from delta-v",
      "summary": "One or two sentences on what the clip covers.",
      "takeaway": "MR = exp(dv / (g0 Isp))",
      "recall_question": "Optional: question shown in the info sheet",
      "recall_answer": "Optional: answer behind a Show answer button"
    }
  ]
}
```

- `file` is required. It must match the video's name exactly.
- `topic` may be written as `3` or `"T03"`. Use the same `topic_name` every time, because it labels the topic chips.
- Set `core: true` for clips that cover exam essentials. Core only mode shows core clips only.
- **Write the text fields for reading.** `title`, `summary`, `takeaway` and the recall fields appear on screen. Don't paste narrator wording such as "two bee" or "why" for y.
- **The app ignores any other fields.** Extra fields (sources, IDs and so on) and other files (`manifest.csv`, `README`, `src/`) do no harm.
- **If there's no manifest,** the app works from the file name alone, but the title is just the slug.

## Topic numbers already in use
Aerodynamics 3: T01 Potential flow, T05 Lifting-line theory.
Structures 3: T01 Plate buckling by energy method (B4).
Propulsion: T01–T07, as in its README.

If a batch comes with the wrong numbers, tell Claude which topic should become which (e.g. 8 → 1). Claude can renumber the topics without losing progress.

## Adding them
Drop the zip, the folder or loose MP4s into the module's folder here, then ask Claude to "add the new clips" or run `npm run add-clips`.
