# CorvinTV — User Guide

*CorvinTV was called "Video Producer" until version 1.6.0; the console page is still at `/video-producer`.*

**Quick start:** Open `/video-producer` in CorvinOS Console, describe a video, click "Create", and wait for the MP4.

---

## What This Plugin Does

Turns a **text description** into a **professional narrated video** (1–3 minutes):

1. **Storyboard** — An AI reads your description and breaks it into scenes with narration
2. **Narration** — Each scene is read aloud by the CorvinOS voice chain, the same voice as chat (OpenAI, else edge-tts, else Piper offline)
3. **Slides** — Animated diagrams appear in the corvin-labs.com design (dark theme by default)
4. **Video** — Everything is assembled into an MP4 you can download and share

**Time to create:** ~2–3 minutes for a 2-minute video (rendering happens in the background)

---

## Example

**Your input:**
```
Create a 2-minute educational video explaining exponential growth.
Start with a simple definition, show a curve that grows over time,
then explain real-world examples like population and epidemiology.
End with why it matters.
```

**What happens:**
- ✅ AI writes 6 scenes with narration (~60 words each)
- ✅ Each scene gets a natural voice reading
- ✅ Scene 1: title + definition
- ✅ Scene 2–4: animated charts (line graph, exponential curve, comparison)
- ✅ Scene 5: real-world examples (text + callout boxes)
- ✅ Scene 6: summary and key takeaway
- ✅ **Result:** `exponential-growth-2min.mp4` (1920×1080, 30fps)

---

## Using the Console Panel

### Step 1: Open the Panel
Navigate to **CorvinTV** in the sidebar (or go to `/video-producer`)

### Step 2: Describe the Video in the Composer
Under the video stage, write what you want in the text box (or hold **Space** and speak; release to stop).
Use the paperclip to attach text, Markdown or PDF files as source material (up to 4 files, 2 MiB each).

**Best practices:**
- Be specific: "Educational video about..." vs. "Make a cool video"
- Mention the target audience: "Explain to college students"
- Say how long: "2-minute video" (videos of one to three minutes work best)
- Give structure hints: "Start with..., then explain..., end with..."

### Step 2b: Choose the Kind of Video (Template)

Next to *Style* the composer has a **Template** chip. It decides what kind of video is written: *Marketing* (problem,
benefit, proof, one next step), *Code debugging* (symptom, cause, fix, verification, with the code on screen), *Research*
(question, method, findings, limits, with sources named), *Understanding + didactic*, *Tutorial*, *Release notes*,
*Executive brief*, *Case study / postmortem*, *Questions and answers*, or *Standard* (as before). Your choice is
remembered for the next video. A cinematic film and a change request do not use a template.
*Short (9:16)* is listed but greyed out: it needs a vertical renderer that does not exist yet. Details: `docs/VIDEO-TEMPLATES.md`.

### Step 3: The Narration Voice (nothing to choose)

Since CorvinTV 1.8.0 every video is narrated by the **CorvinOS voice chain** - the same voice your chat replies are read with: OpenAI first (best quality, needs a key), the free edge-tts voices when OpenAI declines, and Piper (local, works offline) last. Whatever is configured for chat applies here too: the voice settings of your profile, an operator pin (`CORVIN_TTS_PROVIDER`) and the local-only switch (`CORVIN_TTS_LOCAL_ONLY`). The job report says which voice spoke each scene. If no voice can speak, the job fails with a named error instead of producing a silent video. The Settings panel shows the chain and which of its voices are ready on this host, and whether the slide renderer (Chromium) is available.

The storyboard is always written by **Claude Code** (the `claude` CLI signed in on the CorvinOS host). There is no other model and no fallback: without Claude Code the job is refused with a message saying so. Theme, frame rate and slide type are not user-selectable in the console.

### Step 4: Send

Press **Enter** (or the send button). The stage shows a progress bar while the video renders in the background,
then plays it at full width. **F** (or the fullscreen button) goes fullscreen.

### Step 5: Change a Finished Video

Select a produced video, or press **Revise** on its card, describe the change ("make scene 2 shorter") and send.
A new video is produced; the original stays and the new card carries a *revision* badge.

### Step 6: Use Your Own Look (PowerPoint or Penpot Style)

By default every video looks like CorvinOS. To make videos that look like *your* deck or *your* Penpot design (export a board as SVG; see [docs/PENPOT-IMPORT.md](docs/PENPOT-IMPORT.md) for what an SVG export keeps):

1. Open the **Style** chip next to the mode switch and choose **Import from PowerPoint or Penpot…**, or attach a `.pptx` / `.potx` / `.svg`
   file in the composer and choose **Use as style** (a different action from using it as source material).
2. The import dialog shows three sample slides rendered with the extracted look. Check or change:
   - **Name** and **Wordmark** (the wordmark is shown in the footer of every slide),
   - **Default theme** — a styled video uses this theme throughout,
   - **Decoration** (Corvin constellation, a soft minimal glow, or none),
   - the **colours** (each swatch has a colour picker; the hints under them show whether text stays readable),
   - the **fonts** — your deck's fonts are mapped to the three fonts CorvinTV bundles, and you can change the mapping,
   - the **logo** (remove it, or switch off showing it large at the start), and the optional "made with CorvinOS" credit (off by default).
3. **Save** (or **Save and set as default**). Pick the style in the chip before sending; a video you revise keeps
   its original style unless you pick another.

What is read from the deck: colours, fonts and a logo picture from the master/layouts. What is **never** read: slide
text, speaker notes, comments, author names, animations, embedded fonts, linked images, background pictures. The deck
itself is not stored — only the extracted style. Macro files (`.pptm`) are refused; the limit is 25 MB.

**Decks that use PowerPoint's default colours** (most do) carry no brand colour. You will see a note and a neutral
accent — pick your own accent in the dialog. If your logo is hard to see on the chosen theme, the dialog says so.

Limits: 20 saved styles per workspace; one look per video (a styled video does not mix light and dark slides); slide
masters' background artwork is not reproduced (only colours and the logo). Slides that cannot be rendered as web slides
fall back to a plain slide that uses your palette and wordmark. A style derived from a third-party template does not
transfer the template's rights. The style used is stored next to each video (`videos/<job>/style/`).

### Step 6b: Show a Website (Screenshot as an Image)

A video can show a screenshot of a website as a `still` scene with callouts. The screenshot is taken **once, when you
ask for it** — the storyboard never opens a website by itself.

1. **Turn it on (once per workspace).** In **Settings**, tick **Website capture**. It is off by default and every
   change is recorded in the audit log. It also needs an egress policy for the workspace (`spec.egress` in
   `tenant.corvin.yaml`); until one exists the panel says so and capture stays unavailable.
2. **Capture.** Either type the address into your task (*"Explain how https://acme.example/pricing works"*) — the
   composer then offers **Add a screenshot of acme.example?** before you send — or open **Quality, learning, code,
   canvas and images → Images → Add website screenshot**. Enter the address, pick **Desktop** (1920×1080) or
   **Phone** (412×915 at 2×, i.e. 824×1830 px) and write a **caption**. A capture takes up to about 15 seconds.
3. **Place hotspots.** The dialog then shows the stored picture: click it (or use **Add hotspot** and type the
   position in percent) to place a hotspot a callout can point at (at most 8), name the hotspots, adjust the caption
   and **Save** — or **Delete screenshot**. **Edit hotspots** on an image in the list does the same later.

What happens: the console opens the page in a headless browser whose every request goes through a proxy owned by
the console. The page may load images, fonts and scripts from other hosts only when **the page itself** asked for
them and the workspace's egress policy allows them; this host, private networks and cloud metadata addresses are
always refused, and so are the other machines on the console host's own network. Chrome's own background traffic
never leaves. A redirect, refresh or script that moves the page to an address that may not be opened, or to another
site (`acme.com` → `www.acme.com` is the same site), ends the capture **without** a picture.

What you see: an address that cannot be captured — refused, unreachable or too slow — always answers *"This address
cannot be captured"* after the same time, so the answer never tells you which of these it was. A host that the
workspace's own egress policy forbids is refused at once with that reason. The picture is never read back: no text
from the page reaches the storyboard, only your caption and hotspot names. Cookie banners and pop-ups are captured
as they appear. Limits: one capture per workspace at a time (two per host), 50 images per workspace, 4 MB per image
after re-encoding, viewport only (no full-page captures), Linux and macOS hosts with Chrome or Chromium (not
Windows; the panel says so when the host cannot capture).

### Step 6c: Reveal an Imported Design Step by Step (Board)

1. Import the board: **Images → Import Penpot board (SVG)** (export the board from Penpot as SVG first).
2. On the imported image press **Board steps**. Select a step, click the shapes that belong to it, add steps with
   **Add step** (at most 12), and give a step a short label if the narration should name it (at most 40 characters).
   **Preview steps** plays the order; **Save steps** stores it. Every shape must be in exactly one step.
3. Ask for it in the task (*"Walk through our brand board"*). The storyboard can place a board only for designs whose
   steps are saved; each step appears when the narration names its label.

If the board cannot be shown in a scene, that scene shows the image as a still picture instead and the job says so.
Very large or heavily scaled designs (more than 240 shapes, for example) can be used as pictures but not as boards;
the image says why. See `docs/PENPOT-IMPORT.md` for the limits.

### Step 7: Download

When the status shows ✅ **Complete**, click **Download** to get the MP4.

---

## Cinematic films

Besides slide videos CorvinTV makes **cinematic films**: a few long animated shots with a moving camera, narrated beat by
beat, in the look of the *From Spark to Foundation* series. Switch **Cinematic film** on above the text box, choose the
length (2 to 10 minutes) and describe what the film is about: who it is for, which two or three ideas must be understood,
and an example (said as an example; the film invents no numbers). Attach a **Penpot SVG** (Export as SVG) and the film
shows it as a design: it wipes in on the beat that talks about it and the camera moves onto it. How it works, what makes
the result beautiful and the limits: [docs/CINEMATIC.md](docs/CINEMATIC.md).

## Troubleshooting

### ❌ "No narration voice is available"

**Cause:** No voice of the CorvinOS voice chain could speak (no OpenAI key, edge-tts unreachable, no Piper voice installed). The message lists each voice's reason.

**Fix:** make chat voice work and CorvinTV works too - add an OpenAI TTS key in the console's Setup, check the network for edge-tts, or install a Piper voice for offline narration.

### ❌ "CorvinTV writes its storyboard with the native Claude Code engine ..."

**Cause:** The `claude` CLI is missing on the host, not signed in, or offline. CorvinTV uses no other model.

**Fix:** install Claude Code on the CorvinOS host and run `claude` once in a terminal to sign in, then start the video again.

### ❌ "Chromium (the web slide renderer) cannot start ..."

**Cause:** The browser that renders the animated slides is missing or does not match the installed Playwright. A
video job never downloads it: the console refuses the job up front and says so.

**Fix:** install the browser from CorvinTV's Settings in the console (one click, no admin rights needed), or run
`python scripts/corvintv_doctor.py` with the Python of your CorvinOS install - it installs what it can and prints the exact
command otherwise (`<python> -m playwright install chromium`; `--no-repair` or `CORVINTV_NO_AUTO_REPAIR=1` only checks). Only if
plain, simpler slides are acceptable, set `CORVINTV_ALLOW_PILLOW=1`; films and website tours always need the browser.

### ❌ "Job failed"

**Check the error message:**
- **"Storyboard generation failed"** → Your description might be too long or unclear. Try splitting it into 2 shorter videos.
- **"No narration voice is available"** → see above; the message names why each voice declined.
- **"FFmpeg error"** → Assembly failed. This is rare; try again or contact your operator.

### ❌ Video is jerky or low quality

**Cause:** the description asked for too many complex visuals in one video.

**Fix:**
- Split a very long description into two shorter videos
- Simplify your description: fewer scenes, fewer transitions
- Keep to one idea per scene

---

## Examples & Templates

### Example 1: Educational Explainer
```
Create a 2-minute educational video explaining how neural networks learn.
- Start with the biological brain analogy
- Show how artificial neurons work (simple diagram)
- Demonstrate training on a simple example (line chart showing error decreasing)
- End with a summary of real-world applications
Audience: high school students
```

**Result:** 5 scenes, animated diagrams, natural narration, ~90 seconds

### Example 2: Product Demo
```
Create a 1-minute video showing how to use the CorvinOS console.
- Show the main dashboard
- Click through to create a task
- Show the task completing
- End with the results
Keep it fast-paced and upbeat.
```

**Result:** about 4 animated slides, ~60 seconds. (The console never captures screenshots by itself or records the screen; the video is made of generated slides, plus any website screenshot you added as an image — see Step 6b.)

### Example 3: Data Story
```
Create a 3-minute video about climate change data.
- Global temperature trend (animated line chart, 1880–2024)
- Regional comparison (bar chart: which regions warmed most)
- Future projection (area chart showing scenarios)
- Call to action
Target: policy makers
```

**Result:** 5 scenes, multiple charts, ~180 seconds

---

## What the Video Includes

✅ **Professional design:** Slides match the corvin-labs.com brand  
✅ **Natural narration:** the CorvinOS voice (OpenAI, edge-tts or Piper - the same as chat)  
✅ **Animations:** Charts draw themselves, text fades in, shapes morph  
✅ **Proper timing:** Narration and visuals stay in sync  
✅ **High resolution:** 1920×1080 at 30fps (YouTube, presentations, etc.)

❌ **NOT included:** Subtitles or captions (by design)  
❌ **NOT included:** Background music or sound effects (narration only)  
❌ **NOT included:** Custom logos or watermarks (use ffmpeg to add after export)

---

## Output Files

When your video is ready, you get:

- `video_<jobid>.mp4` — The final video (download this)
- Metadata with job details (which AI model wrote the storyboard, which voice narrated, etc.)

---

## Limits & Constraints

- **Scenes:** at most 8 per video (6 when the storyboard is written by the local model); narration per scene is capped at 500 characters
- **Task description:** up to 4000 characters
- **Rendering time:** measured on the development host, roughly 1.5 times the video length plus narration time; it runs in the background
- **Template options:** 19 slide templates (you can't customize them, but AI picks the best one per scene), among them
  `bento` - a grid of two to six tiles (a number, a statement, an icon - one of 13: check, shield, bolt, chart, lock, users, cloud, chain, magnifier, document, warning, arrow, loop - or a small trend line), laid out from a fixed
  table, never placed by coordinates - and `board` for your own imported designs (Step 6c). What the narration names appears at that moment and is highlighted while it is explained.

---

## Tips for Best Results

1. **Be specific:** "Explain photosynthesis to 8th graders" beats "Make a science video"
2. **Use simple language:** The AI writes clearer narration if your description is clear
3. **Focus on one idea:** A video about "climate, renewable energy, and policy" is too much for 2 minutes
4. **Mention structure:** "Start with..., then show..., end with..." helps AI write better scenes
5. **Don't worry about visuals:** The AI and templates handle that. Just describe the content.

---

## Questions?

- **How long does rendering take?** Roughly 1.5 times the video length on the development host; slower on weaker machines
- **Can I edit the video after?** Yes, download the MP4 and edit in any video editor (Final Cut Pro, DaVinci Resolve, etc.)
- **Can I add music?** Yes, after downloading: use ffmpeg or any video editor to add an audio track
- **Why no subtitles?** Subtitles change the visual design; the plugin is optimized for narration-only videos
- **Can I customize the slide design?** Not in the current version, but you can remix the output in a video editor

---

## Related Documentation

- **[Technical Details](WEB-SLIDES.md)** — How the slides are rendered, template specifications
- **[Configuration Reference](../README.md)** — Environment variables, job settings
- **[Architecture](docs/README.md)** — How the plugin works internally (for developers)

---

**Happy video making!** 🎬

## Website tour: a video of a web page, and a page to put online

Pick the template **Website tour** in the composer. Write the page address and what the tour should say, for example
`https://example.com Explain the plans and what each one costs`, then choose the voice language and the length.
The page is filmed while a voice walks the viewer down it; its animations run in time with the words.

* A tour of an address needs the workspace's **website capture** switch on (Settings) and an egress policy that allows the host.
* When it is finished, play it on the stage. The globe button next to Download gives the **website bundle**: the videos and a
  page (`index.html` with chapters and a transcript). Upload the folder to any web host, or send the zip.
* The tour says only what the page says. Pages behind a login cannot be toured, and a demo that only moves through
  JavaScript timers stands still. Details: `docs/WEBSITE-TOUR.md`.
