---
name: slides-studio
description: Build and edit real PowerPoint (.pptx) files together with the user, with Paint drawings, MP4 video and local narration. Use when the user wants slides, a deck, a presentation or a .pptx built or changed.
---

# Slides Studio in chat

Tool: `~/.local/share/corvin-slides/slides` (if missing, run `scripts/install.sh` of the `slides` plugin).
Keep `<name>.deck.json` in the current directory and reuse it, so follow-ups are edits, not rebuilds.

- `slides new talk.deck.json --title "..."`, `slides apply talk.deck.json ops.json`,
  `slides show talk.deck.json`, `slides export talk.deck.json talk.pptx`
- Ops: `add_slide {slide_id,title,notes}`, `update_slide`, `remove_slide`, `move_slide`,
  `add_element {slide_id,element}`, `update_element {element_id,fields}`, `remove_element`,
  `set_narration {slide_id,file}`. The slide is 960x540.
- Elements (`type,x,y,w,h`): `text` (text, bullets, size), `shape` (shape, text, fill), `image`,
  `audio` (file: MP3), `video` (file: MP4, poster), `drawing` (file: a Paint canvas `scene.json`).
- Narration, local: `echo "text" | piper -m ~/.local/share/corvin-slides/voices/de_DE-thorsten-medium.onnx -f a.wav && ffmpeg -y -i a.wav a.mp3`.
- Changing what the user edited needs `--base-version` from a fresh `show`.
- Ask before starting a CorvinTV job. Report export warnings.
- No import of existing `.pptx`. Playback in Microsoft PowerPoint is unverified.
