# editthisaudio

please, just edit this audio.

```bash
npx editthisaudio
```

You downloaded a podcast, a voice memo or an audiobook and you just
want to chop a chunk out of the middle, add a fade and save it back.
Audacity is too much, the online editors upload your file to who knows
where, and the system trim tools never quite do it.

So I built a tiny audio editor that runs in your browser. Open a file
(or two, or twelve), edit, save. It starts a small local server, and
all the audio work happens in the browser: the file never leaves your
computer. No account, no `ffmpeg`, nothing to install but Node 18 or
newer.

## Run it

```bash
npx editthisaudio                   # open the editor
npx editthisaudio my-podcast.mp3    # open with a file pre-loaded
npx editthisaudio --port 5000       # custom server port
npx editthisaudio --ui-port 8080    # different port for the UI
npx editthisaudio --no-open         # don't auto-open the browser
```

## What it does

- Opens one or many files. Many at once are joined on one timeline.
- Cut, copy, paste, delete. Drag a selection to move that audio.
- Adds audio at the cursor.
- Fade in and fade out, on the selection or on the first or last 1.5 s.
- Saves over the original file in Chrome, Edge and the other Chromium
  browsers. Firefox and Safari ask for a name and download.
- Exports MP3 (96, 128, 192, 256 or 320 kbps) or WAV (16-bit).
- Multi-hour audiobook MP3s work: it decodes as a stream and drops to
  mono or a lower sample rate so a 5 h file doesn't kill your tab.

It opens `mp3`, `m4a`, `mp4`, `aac`, `wav`, `ogg`, `flac`, `opus` and
`webm`, or anything else your browser decodes. You need Chromium 110,
Firefox 115 or Safari 17.4, or newer.

## Keyboard

| Keys | Action |
|---|---|
| `Space` | Play / Stop |
| `⌘A` | Select all |
| `Esc` | Clear selection |
| `← / →` | Nudge playhead 1 s |
| `Shift+← / →` | Nudge 10 s |
| `Alt+← / →` | Nudge 100 ms |
| `Home` / `End` | Jump to start / end |
| `⌘X / ⌘C / ⌘V` | Cut / Copy / Paste |
| `Del` / `Backspace` | Delete selection |
| `⌘Z / ⌘⇧Z` | Undo / Redo |
| `⌘scroll` | Zoom around the cursor |

## Build from source

React, TypeScript and Vite. MP3 is decoded by
[`mpg123-decoder`](https://www.npmjs.com/package/mpg123-decoder) (WASM)
and encoded by
[`@breezystack/lamejs`](https://www.npmjs.com/package/@breezystack/lamejs);
the rest is the Web Audio API. The command is Node and Express.

```bash
npm install
npm run dev      # vite dev server with HMR (no CLI involved)
npm run build    # build dist/ for production / npx
npm start        # run the CLI against the built dist/
```

## License

MIT. Do whatever you want with it.

[youtube.com/ligeiro](https://youtube.com/ligeiro)
