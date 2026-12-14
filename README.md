# Stretch It

A spectral time stretch for the browser. It plays a built-in tone, a dropped audio file, or the microphone, and smears that sound by walking a Hann window through it.

Stretch is how slowly the next analysis window is taken. It is not a pitch shift. Every hop draws a new phase, so attacks dissolve into a cloud. Freeze is the control that stops the walk. The dry signal is delayed by the window you picked, and Mix compares that dry sound with the stretch.

This is separate from the Spectral Stretch Audio Units. Nothing here installs a plugin.

## Run it

```bash
git clone https://github.com/dreamvine/stretch-it.git
cd stretch-it
python3 -m http.server 8080
```

Open http://127.0.0.1:8080/ and press **Start audio**. A chord starts playing through the stretch. Move Stretch. Press `F` to freeze. Drop a WAV, AIFF, FLAC, Ogg, or MP3 on the panel.

`file://` will not load the AudioWorklet. Use the local server, or the GitHub Pages copy at https://dreamvine.github.io/stretch-it/ once Pages is enabled.

```bash
npm test
```

## What you can do

| Control | Range | What it does |
| --- | --- | --- |
| Stretch | 1×–1000×, log | Window advance per hop is `hop / stretch`. 1× still randomizes phase. The midpoint of the slider is about 32×. |
| Window | 4096, 8192, 16384, 32768 | Latency is that many samples. At 48 kHz that is 85, 171, 341, or 683 ms. |
| Mix | 0–100% | Equal-power blend. Dry waits the same latency as the wet path. |
| Pitch | ±24 st | Resamples the magnitudes. Independent of Shift. |
| Shift | ±2000 Hz | Slides every bin by a fixed frequency. Bins that leave the spectrum are dropped. |
| Tilt | ±6 dB/oct | Around 1 kHz, clamped at ±18 dB. |
| Harmonics | −100–+100% | Raises or lowers bins within about 42 cents of a detected harmonic series. |
| Tonal | −100–+100% | Negative keeps the spectral floor. Positive keeps the peaks above it. |
| Spread | 0–100% | 0 is mono, one shared phase. 100 keeps independent phases. A mono source stays in tune. |
| Feedback | 0–85% | One-pole memory on the magnitudes. It decays. It does not run away. |
| Gain | −24–+12 dB | Output trim, then a soft knee above 0.98. |
| Freeze | on / off | Holds the spectrum and the stretch playhead. New phases keep it moving. |

Tone, Live, and Sample are the three sources.

- **Tone** is a low G major chord plus a little hiss, so the page makes sound before you load anything. Mix at 0% is that chord, delayed.
- **Live** is the microphone. History is 12 seconds. The read head falls behind real time, and when it would read overwritten audio it jumps forward with a short spectral crossfade. The readout calls that a seam.
- **Sample** keeps the first 120 seconds. Loop, Restart, and the head slider seek the stretch. Mix at 0% plays the file at normal speed from the same seek point. A seek during Freeze waits until Freeze is released. The session does not store the file, only the open page does, in memory.

Presets: Cloud, Shimmer, Hold, Grit.

32k windows are the long cloud. They cost more CPU. 8k is the default.

## How the delay works

The analysis hop is one eighth of the window. Eight periodic Hann windows sum to exactly 4, so a kept-phase resynthesis of a steady tone comes back at the same level one window later. The running instrument uses random phases. A fixed trim puts broadband noise back near its own loudness. A pure tone can sit a little louder or quieter, depending on whether it lands on a bin. The test suite locks both measurements.

Reported latency is the active window. It is not zero, and it does not stay parked on the longest FFT while you use a short one.

## Tests

`npm test` checks the FFT, the flat Hann sum, the dry delay, kept-phase reconstruction, random-phase loudness, stretch versus freeze, file playback, seek, loop, live seams, gain, spread, the spectral edits, and that the AudioWorklet boots the built-in tone.

## Layout

```text
index.html
src/main.js                 page
src/stretch-processor.js    AudioWorklet
src/dsp/stretch.js          engine, no Web Audio types
test/stretch.test.mjs
```
