import {
  DEFAULTS,
  DEFAULT_WINDOW,
  MAX_FILE_SECONDS,
  stretchFromUnit,
  unitFromStretch,
} from "./dsp/stretch.js";

const $ = (id) => document.getElementById(id);

const PRESETS = {
  cloud: { stretch: 32, window: 16384, mix: 100, pitch: 0, shift: 0, tilt: -1.5, harmonics: 0, tonal: 15, spread: 100, feedback: 35, gain: 0, freeze: false },
  shimmer: { stretch: 12, window: 8192, mix: 100, pitch: 0, shift: 0, tilt: 1.2, harmonics: 55, tonal: 20, spread: 100, feedback: 20, gain: 0, freeze: false },
  hold: { stretch: 20, window: 8192, mix: 100, pitch: 0, shift: 0, tilt: -0.5, harmonics: 20, tonal: 0, spread: 70, feedback: 15, gain: 0, freeze: true },
  grit: { stretch: 6, window: 4096, mix: 85, pitch: -12, shift: 40, tilt: -2, harmonics: -20, tonal: -55, spread: 0, feedback: 8, gain: 0, freeze: false },
};

const state = {
  ctx: null,
  node: null,
  mic: null,
  mode: "tone",
  windowSize: DEFAULT_WINDOW,
  freeze: false,
  loop: false,
  seeking: false,
  sampleRate: 48000,
  latency: DEFAULT_WINDOW,
  lag: 0,
  seams: 0,
  seamUntil: 0,
  fileFrames: 0,
  ended: false,
  bars: new Float32Array(96),
};

const stretch = $("stretch");
stretch.value = String(Math.round(unitFromStretch(DEFAULTS.stretch) * 1000));

function formatStretch(value) {
  if (value >= 100) return `${Math.round(value)}×`;
  return `${value.toFixed(1)}×`;
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  const whole = Math.floor(seconds);
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function collect() {
  return {
    type: "params",
    stretch: stretchFromUnit(Number(stretch.value) / 1000),
    mix: Number($("mix").value) / 100,
    pitch: Number($("pitch").value),
    shift: Number($("shift").value),
    tilt: Number($("tilt").value),
    harmonics: Number($("harmonics").value) / 100,
    tonal: Number($("tonal").value) / 100,
    spread: Number($("spread").value) / 100,
    feedback: Number($("feedback").value) / 100,
    gainDb: Number($("gain").value),
    freeze: state.freeze,
  };
}

function paintLabels() {
  const params = collect();
  $("stretchValue").textContent = formatStretch(params.stretch);
  $("mixValue").textContent = `${Math.round(params.mix * 100)}%`;
  $("pitchValue").textContent = `${params.pitch.toFixed(1)} st`;
  $("shiftValue").textContent = `${Math.round(params.shift)} Hz`;
  $("tiltValue").textContent = `${params.tilt.toFixed(1)} dB/oct`;
  $("harmonicsValue").textContent = `${Math.round(params.harmonics * 100)}%`;
  $("tonalValue").textContent = `${Math.round(params.tonal * 100)}%`;
  $("spreadValue").textContent = `${Math.round(params.spread * 100)}%`;
  $("feedbackValue").textContent = `${Math.round(params.feedback * 100)}%`;
  $("gainValue").textContent = `${params.gainDb.toFixed(1)} dB`;
  stretch.setAttribute("aria-valuenow", params.stretch.toFixed(1));
  stretch.setAttribute("aria-valuetext", formatStretch(params.stretch));
}

function publish() {
  paintLabels();
  if (!state.node) return;
  state.node.port.postMessage(collect());
}

function setWindow(size) {
  state.windowSize = size;
  state.latency = size;
  for (const button of document.querySelectorAll("[data-window]")) {
    button.setAttribute("aria-pressed", button.dataset.window === String(size) ? "true" : "false");
  }
  paintReadout();
  if (state.node) state.node.port.postMessage({ type: "window", size });
}

function setMode(mode) {
  state.mode = mode;
  $("modeTone").setAttribute("aria-pressed", mode === "tone" ? "true" : "false");
  $("modeLive").setAttribute("aria-pressed", mode === "live" ? "true" : "false");
  $("modeFile").setAttribute("aria-pressed", mode === "file" ? "true" : "false");
  if (mode !== "live") stopMic();
  if (state.node) state.node.port.postMessage({ type: "mode", mode });
}

function stopMic() {
  if (!state.mic) return;
  const stream = state.mic.mediaStream;
  state.mic.disconnect();
  if (stream) stream.getTracks().forEach((track) => track.stop());
  state.mic = null;
}

function paintReadout() {
  const rate = state.sampleRate || 48000;
  const ms = Math.round((state.latency / rate) * 1000);
  const seam = performance.now() < state.seamUntil ? " · seam" : "";
  const lag = state.mode === "file" ? "sample head" : `head lag ${state.lag.toFixed(1)} s`;
  const ended = state.ended ? " · ended" : "";
  const level = Number.isFinite(state.level) ? ` · out ${state.level.toFixed(0)} dB` : "";
  $("readout").textContent = `latency ${ms} ms · ${lag}${level}${ended}${seam}`;
}

function labelWindows() {
  for (const button of document.querySelectorAll("[data-window]")) {
    const ms = Math.round(Number(button.dataset.window) / state.sampleRate * 1000);
    const small = button.querySelector("small");
    if (small) small.textContent = `${ms} ms`;
  }
}

async function start() {
  if (state.node) {
    await state.ctx.resume();
    publish();
    $("start").textContent = "Running";
    return;
  }
  if (!state.ctx) state.ctx = new AudioContext();
  const ctx = state.ctx;
  state.sampleRate = ctx.sampleRate;
  labelWindows();
  $("status").textContent = "Loading the stretch…";
  try {
    await ctx.audioWorklet.addModule("src/stretch-processor.js");
    const node = new AudioWorkletNode(ctx, "stretch-it", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: "explicit",
    });
    node.port.onmessage = (event) => onVis(event.data);
    node.connect(ctx.destination);
    state.node = node;
    await ctx.resume();
    setWindow(state.windowSize);
    setMode(state.mode);
    if (state.loop) node.port.postMessage({ type: "loop", value: true });
    publish();
    $("start").textContent = "Running";
    $("status").textContent = "The tone is playing. Drop a file, or switch to Live.";
  } catch (error) {
    $("status").textContent = `Could not start audio. ${error.message || error}`;
  }
}

function onVis(message) {
  if (!message || message.type !== "vis") return;
  state.bars = message.bars;
  state.lag = message.lag || 0;
  state.latency = message.latency || state.latency;
  state.ended = Boolean(message.ended);
  state.level = 20 * Math.log10(Math.max(message.rms || 0, 1e-5));
  if (message.seams > state.seams) state.seamUntil = performance.now() + 1200;
  state.seams = message.seams || 0;
  if (!state.seeking && state.fileFrames > 0) {
    $("position").value = String(Math.round((message.position || 0) * 1000));
    const seconds = (message.position || 0) * (state.fileFrames / state.sampleRate);
    const total = state.fileFrames / state.sampleRate;
    $("seekLabel").textContent = `${formatTime(seconds)} / ${formatTime(total)}`;
  }
  paintReadout();
}

function draw() {
  requestAnimationFrame(draw);
  const canvas = $("spectrum");
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const width = Math.max(1, Math.round(rect.width * dpr));
  const height = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const g = canvas.getContext("2d");
  g.clearRect(0, 0, width, height);
  const bars = state.bars;
  let max = 0;
  for (let i = 0; i < bars.length; i++) if (bars[i] > max) max = bars[i];
  g.beginPath();
  const left = 8 * dpr;
  const right = width - 8 * dpr;
  const bottom = height - 10 * dpr;
  const top = 12 * dpr;
  for (let i = 0; i < bars.length; i++) {
    const x = left + (i / (bars.length - 1)) * (right - left);
    const amount = max > 0 ? bars[i] / max : 0;
    const y = bottom - amount * (bottom - top);
    if (i === 0) g.moveTo(x, y);
    else g.lineTo(x, y);
  }
  g.lineTo(right, bottom);
  g.lineTo(left, bottom);
  g.closePath();
  const fill = g.createLinearGradient(0, top, 0, bottom);
  fill.addColorStop(0, "rgba(228, 161, 92, 0.85)");
  fill.addColorStop(1, "rgba(143, 191, 178, 0.05)");
  g.fillStyle = fill;
  g.fill();
  g.beginPath();
  for (let i = 0; i < bars.length; i++) {
    const x = left + (i / (bars.length - 1)) * (right - left);
    const amount = max > 0 ? bars[i] / max : 0;
    const y = bottom - amount * (bottom - top);
    if (i === 0) g.moveTo(x, y);
    else g.lineTo(x, y);
  }
  g.strokeStyle = "#f4efe6";
  g.lineWidth = Math.max(1, dpr);
  g.stroke();
}

async function openFile(file) {
  if (!file) return;
  if (!state.node) await start();
  if (!state.node) return;
  $("status").textContent = `Reading ${file.name}…`;
  try {
    const audio = await state.ctx.decodeAudioData(await file.arrayBuffer());
    const left = resample(audio.getChannelData(0), audio.sampleRate, state.ctx.sampleRate);
    const right = audio.numberOfChannels > 1
      ? resample(audio.getChannelData(1), audio.sampleRate, state.ctx.sampleRate)
      : left.slice();
    const maxFrames = Math.floor(state.ctx.sampleRate * MAX_FILE_SECONDS);
    const trimmed = left.length > maxFrames;
    const cutL = trimmed ? left.slice(0, maxFrames) : left;
    const cutR = trimmed ? right.slice(0, maxFrames) : right;
    state.fileFrames = cutL.length;
    state.node.port.postMessage({ type: "file", left: cutL, right: cutR }, [cutL.buffer, cutR.buffer]);
    state.node.port.postMessage({ type: "loop", value: state.loop });
    setMode("file");
    $("position").disabled = false;
    $("loop").disabled = false;
    $("restart").disabled = false;
    $("position").value = "0";
    $("seekLabel").textContent = `0:00 / ${formatTime(cutL.length / state.ctx.sampleRate)}`;
    $("fileName").textContent = trimmed ? `${file.name} · first ${MAX_FILE_SECONDS} seconds` : file.name;
    $("status").textContent = "Sample is the wet path. Mix back for the file at normal speed.";
  } catch (error) {
    $("status").textContent = `Could not read that file. ${error.message || error}`;
  }
}

function resample(channel, fromRate, toRate) {
  if (Math.abs(fromRate - toRate) < 1) return Float32Array.from(channel);
  const length = Math.max(1, Math.round(channel.length * toRate / fromRate));
  const out = new Float32Array(length);
  const step = fromRate / toRate;
  for (let i = 0; i < length; i++) {
    const pos = i * step;
    const i0 = Math.min(channel.length - 1, Math.floor(pos));
    const i1 = Math.min(channel.length - 1, i0 + 1);
    const frac = pos - i0;
    out[i] = channel[i0] * (1 - frac) + channel[i1] * frac;
  }
  return out;
}

function applyPreset(name) {
  const preset = PRESETS[name];
  if (!preset) return;
  stretch.value = String(Math.round(unitFromStretch(preset.stretch) * 1000));
  $("mix").value = String(preset.mix);
  $("pitch").value = String(preset.pitch);
  $("shift").value = String(preset.shift);
  $("tilt").value = String(preset.tilt);
  $("harmonics").value = String(preset.harmonics);
  $("tonal").value = String(preset.tonal);
  $("spread").value = String(preset.spread);
  $("feedback").value = String(preset.feedback);
  $("gain").value = String(preset.gain);
  state.freeze = preset.freeze;
  $("freeze").setAttribute("aria-pressed", preset.freeze ? "true" : "false");
  setWindow(preset.window);
  publish();
}

async function useLive() {
  if (!state.node) await start();
  if (!state.node) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    stopMic();
    state.mic = state.ctx.createMediaStreamSource(stream);
    state.mic.connect(state.node);
    setMode("live");
    $("status").textContent = "Live input. The read head falls behind, then takes a seam when the 12 second history runs out.";
  } catch (error) {
    setMode("tone");
    $("status").textContent = `Microphone unavailable. ${error.message || error}`;
  }
}

stretch.addEventListener("input", publish);
for (const id of ["mix", "pitch", "shift", "tilt", "harmonics", "tonal", "spread", "feedback", "gain"]) {
  $(id).addEventListener("input", publish);
}

for (const button of document.querySelectorAll("[data-window]")) {
  button.addEventListener("click", () => setWindow(Number(button.dataset.window)));
}
for (const button of document.querySelectorAll("[data-preset]")) {
  button.addEventListener("click", () => applyPreset(button.dataset.preset));
}

$("start").addEventListener("click", start);
$("modeTone").addEventListener("click", () => {
  setMode("tone");
  $("status").textContent = "Tone. Mix back to hear the chord before the stretch.";
});
$("modeLive").addEventListener("click", useLive);
$("modeFile").addEventListener("click", () => {
  setMode("file");
  if (state.fileFrames === 0) $("file").click();
});
$("open").addEventListener("click", () => $("file").click());
$("file").addEventListener("change", () => {
  const [file] = $("file").files || [];
  openFile(file);
  $("file").value = "";
});
$("loop").addEventListener("click", () => {
  state.loop = !state.loop;
  $("loop").setAttribute("aria-pressed", state.loop ? "true" : "false");
  if (state.node) state.node.port.postMessage({ type: "loop", value: state.loop });
});
$("restart").addEventListener("click", () => {
  if (state.node) state.node.port.postMessage({ type: "restart" });
  $("position").value = "0";
});
$("freeze").addEventListener("click", () => {
  state.freeze = !state.freeze;
  $("freeze").setAttribute("aria-pressed", state.freeze ? "true" : "false");
  publish();
});

const position = $("position");
position.addEventListener("pointerdown", () => { state.seeking = true; });
position.addEventListener("pointerup", () => { state.seeking = false; });
position.addEventListener("input", () => {
  const value = Number(position.value) / 1000;
  if (state.fileFrames > 0) {
    $("seekLabel").textContent = `${formatTime(value * state.fileFrames / state.sampleRate)} / ${formatTime(state.fileFrames / state.sampleRate)}`;
  }
  if (state.node) state.node.port.postMessage({ type: "seek", position: value });
});

const screen = $("screen");
screen.addEventListener("dragover", (event) => {
  event.preventDefault();
  screen.classList.add("over");
});
screen.addEventListener("dragleave", () => screen.classList.remove("over"));
screen.addEventListener("drop", (event) => {
  event.preventDefault();
  event.stopPropagation();
  screen.classList.remove("over");
  const file = event.dataTransfer?.files?.[0];
  openFile(file);
});
$("unit").addEventListener("dragover", (event) => event.preventDefault());
$("unit").addEventListener("drop", (event) => {
  event.preventDefault();
  const file = event.dataTransfer?.files?.[0];
  if (file) openFile(file);
});

window.addEventListener("keydown", (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.target instanceof HTMLInputElement && event.target.type !== "range") return;
  if (event.key === "f" || event.key === "F") {
    event.preventDefault();
    $("freeze").click();
  } else if (event.key === " " && state.fileFrames > 0 && !(event.target instanceof HTMLButtonElement)) {
    event.preventDefault();
    $("restart").click();
  }
});

paintLabels();
labelWindows();
paintReadout();
draw();
