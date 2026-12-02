# Null Render

Mobile-first audio tool for audio engineers and sound designers. Import a track, measure it, and get Python that rebuilds **every sample, bit for bit**. Brand system: Resonant Burgundy (Ali Ghanbarzadeh / Alto Studio). TypeScript, object-oriented React, deployed to GitHub Pages with GitHub Actions.

Live at `https://aligh8991.github.io/null-render/` once deployed. Nothing is uploaded anywhere: decoding, analysis and encoding run on the device, in a Web Worker.

## What "exact" means here

Audio cannot be regenerated from a description (notes, tempo, synth patches) and come out identical. Two different renders of the same score never null. So Null Render does the one thing that can be proven: it stores the samples **losslessly** and ships Python that decodes them with integer arithmetic.

| Source | Result |
|---|---|
| WAV / AIFF / AIFF-C integer PCM, 8, 16, 24 bit | **Bit-exact.** Samples are read straight from the file. |
| FLAC 8, 16, 24 bit | **Bit-exact.** Native decoder; the MD5 stored in the file by the encoder is checked against the decoded samples. |
| WAV 32-bit int / 32-bit or 64-bit float | Quantised to 24-bit (flagged in the UI). |
| MP3, M4A/AAC, OGG, Opus | Exact to what the **browser's decoder** outputs, stored at 24-bit (flagged). A lossy file has no "original bits" to recover. |

Every run ends with a **null test**: the payload is decoded again and compared with the source sample by sample, and the SHA-256 of the canonical PCM bytes is checked. The generated Python repeats the SHA-256 check and exits with code 2 if one bit differs. For WAV and FLAC sources the hash equals the SHA-256 of the audio data chunk, so you can confirm it with any external tool.

Metadata chunks (BWF, cue points, artwork, tags) are not preserved. Only the audio is.

## Deliverables (Render section)

- `rebuild_<name>.py`: single file, payload embedded. Needs Python 3.8+ and NumPy.
- `<name>.null-render.zip`: script + `.nrx` payload + report + README (best for long tracks).
- `<name>.nrx`: payload only. `python3 rebuild_<name>.py --payload <name>.nrx`
- `<name>.report.json`: loudness, true peak, tones, tempo, key, spectrum.

```
python3 -m pip install numpy
python3 rebuild_<name>.py --out master.wav
```

## Measurements and their tolerances

| Measurement | Method | Accuracy |
|---|---|---|
| Integrated loudness, LRA | ITU-R BS.1770-4 K-weighting, 400 ms / 3 s windows, absolute and relative gates, EBU Tech 3342 | Within 0.1 LU of ffmpeg `ebur128` on the test material |
| True peak | 4x oversampling, 32-tap Blackman-windowed sinc | About ±0.2 dB. Slightly conservative (reads high) versus ffmpeg |
| Tones | 32768-point Hann FFT, Welch average, parabolic peak interpolation | Sub-bin frequency, cents offset from A440 |
| Tempo | Spectral-flux onset envelope, comb-weighted autocorrelation, refined over 8 beats | 145.02 BPM on a 145 BPM reference. Half/double alternates are listed |
| Key | Krumhansl-Schmuckler on tonal peaks | An estimate, with a fit score |

Tempo and key are estimates by nature. Everything else is measurement.

## Lossless format (NRX1)

Blocks of 4096 frames, per-block stereo mode (L/R, L/S, S/R, M/S), fixed polynomial predictor order 0 to 3, zig-zag residual split into four byte planes, DEFLATE. Typical size: 50 to 70 % of raw PCM. Decoding needs only integer cumulative sums, so TypeScript and NumPy agree exactly. The decoder is `python/null_render_decoder.py`; it is also the template the browser fills in.

## Tests

```
npm test
```

Encodes synthetic and real signals in TypeScript, decodes them in Python, and compares the output byte for byte: 8/16/24 bit, mono, stereo, 6 channels, full-scale square waves, silence, noise, block-boundary lengths, and (when `ffmpeg` is installed) FLAC files at several compression levels. CI runs this before every deploy.

## Deploy to https://aligh8991.github.io/null-render/

1. Create the repository `null-render` under `github.com/aligh8991`, branch `main`.
2. Push this folder to it.
3. Settings, Pages, Source: **GitHub Actions**.
4. Every push to `main` runs the tests, builds, and deploys. Pull requests run the tests and build only.

`base: "./"` keeps asset paths relative, so the same build also works on a custom domain.

## Develop

```
npm install
npm run dev
npm run build
```

Add `?runner=inline` to the URL to run the pipeline on the main thread (debugging).

## Structure

- `src/core`: engine, no React. `AudioDecoder`, `Containers` (WAV, AIFF), `FlacReader`, `ExactCodec`, `SignalAnalyzer`, `LoudnessMeter`, `SpectralAnalyzer`, `TempoEstimator`, `Pipeline` (+ `WorkerRunner`), `PythonExporter`, `LibraryStore` (IndexedDB), `AudioPlayer`, `Workbench` (controller)
- `src/components`: `Header`, `TabBar`, `Footer`, `Button`, `Icon`, `Logo`, `SoundWave`, `Visuals` (waveform, transport, spectrum, spectrogram), `Panels`
- `src/worker`: Web Worker entry
- `python`: the decoder / script template
- `scripts/roundtrip.mjs`: the bit-exactness test
- `public`: icons, manifest, offline service worker

## Limits

- Memory: a 5-minute 24-bit stereo file needs roughly 300 MB while processing. Very long files may fail on older phones; the app says so instead of crashing.
- A WAV written by the script cannot exceed 4 GiB.
- Playback needs a sample rate the device supports (typically up to 96 kHz). Analysis and export work regardless.
- Fonts load from Google Fonts like the main brand site; offline, system fallbacks are used.
