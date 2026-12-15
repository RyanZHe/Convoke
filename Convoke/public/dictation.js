// Composer dictation. Browsers with built-in speech recognition (such as Chrome on a phone) use it;
// the desktop app records audio and Convoke transcribes it on this computer with Windows speech
// recognition. Text lands in the draft for review; nothing is sent.
const TARGET_RATE = 16000;
const MAX_SECONDS = 300;

export function downsample(samples, fromRate, toRate = TARGET_RATE) {
  if (fromRate === toRate) return samples;
  const ratio = fromRate / toRate;
  const length = Math.floor(samples.length / ratio);
  const out = new Float32Array(length);
  for (let index = 0; index < length; index++) {
    const start = Math.floor(index * ratio);
    const end = Math.min(samples.length, Math.floor((index + 1) * ratio));
    let sum = 0;
    for (let at = start; at < end; at++) sum += samples[at];
    out[index] = end > start ? sum / (end - start) : 0;
  }
  return out;
}

export function encodeWav(samples, sampleRate = TARGET_RATE) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const text = (offset, value) => { for (let index = 0; index < value.length; index++) view.setUint8(offset + index, value.charCodeAt(index)); };
  text(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); text(8, 'WAVE');
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, samples.length * 2, true);
  for (let index = 0; index < samples.length; index++) {
    const value = Math.max(-1, Math.min(1, samples[index]));
    view.setInt16(44 + index * 2, value < 0 ? value * 0x8000 : value * 0x7fff, true);
  }
  return buffer;
}

export function installDictation({ button, request, toast, insert, desktop = false }) {
  const Recognition = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
  let mode = null;
  let session = null;

  function show(active, label) {
    button.classList.toggle('recording', active);
    button.setAttribute('aria-pressed', String(active));
    button.title = label;
    button.setAttribute('aria-label', label);
  }

  async function startRecording() {
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }); }
    catch { toast('Convoke could not use the microphone. Check that it is allowed in your system privacy settings.'); return; }
    const context = new AudioContext();
    const source = context.createMediaStreamSource(stream);
    const processor = context.createScriptProcessor(4096, 1, 1);
    const chunks = [];
    let length = 0;
    processor.onaudioprocess = event => {
      const data = event.inputBuffer.getChannelData(0);
      chunks.push(new Float32Array(data));
      length += data.length;
      if (length / context.sampleRate >= MAX_SECONDS) stop();
    };
    source.connect(processor);
    processor.connect(context.destination);
    const stop = async () => {
      if (session?.stopping) return;
      session.stopping = true;
      processor.disconnect(); source.disconnect();
      for (const track of stream.getTracks()) track.stop();
      const rate = context.sampleRate;
      await context.close().catch(() => {});
      const merged = new Float32Array(length);
      let offset = 0;
      for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.length; }
      session = null;
      if (length / rate < 0.4) { show(false, 'Dictate'); return; }
      show(false, 'Transcribing…');
      button.disabled = true;
      try {
        const response = await fetch('/api/dictation', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: encodeWav(downsample(merged, rate)) });
        const json = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(json.error || 'Dictation failed.');
        if (json.text) insert(json.text);
        else toast('No speech was recognized.');
      } catch (error) { toast(error.message); }
      finally { button.disabled = false; show(false, 'Dictate'); }
    };
    session = { stop, stopping: false };
    show(true, 'Stop dictating');
  }

  function startRecognition() {
    const recognition = new Recognition();
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.lang = navigator.language || 'en-US';
    recognition.onresult = event => {
      const text = [...event.results].slice(event.resultIndex).filter(result => result.isFinal).map(result => result[0].transcript).join(' ').trim();
      if (text) insert(text);
    };
    recognition.onerror = event => { if (event.error !== 'aborted' && event.error !== 'no-speech') toast('Dictation stopped: ' + event.error); };
    recognition.onend = () => { session = null; show(false, 'Dictate'); };
    recognition.start();
    session = { stop: () => recognition.stop() };
    show(true, 'Stop dictating');
  }

  button.addEventListener('click', () => {
    if (session) { session.stop(); return; }
    if (mode === 'speech') startRecognition();
    else if (mode === 'record') void startRecording();
  });

  // Checks once what this device supports; the button stays hidden when nothing does.
  const ready = (async () => {
    if (!desktop && Recognition) mode = 'speech';
    else if (globalThis.AudioContext && navigator.mediaDevices?.getUserMedia) {
      const status = await request('/api/dictation').catch(() => null);
      if (status?.available) mode = 'record';
    }
    button.hidden = !mode;
    show(false, 'Dictate');
    return mode;
  })();
  return { ready, toggle: () => button.click(), get active() { return Boolean(session); } };
}
