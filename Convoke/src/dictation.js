import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Dictation without a cloud service: on Windows, the built-in speech recognizer (System.Speech)
// transcribes the WAV the composer records. Audio stays on this computer and is deleted afterwards.
export const MAX_DICTATION_BYTES = 12 * 1024 * 1024;

export const dictationAvailable = (platform = process.platform) => platform === 'win32';

// A 16-bit PCM WAV, as the composer records it; other audio is refused before any process starts.
export function checkWav(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 44 || buffer.length > MAX_DICTATION_BYTES) throw new Error('Record between a moment and about six minutes of audio.');
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Dictation needs WAV audio.');
  const format = buffer.indexOf('fmt ', 12, 'ascii');
  if (format < 0 || buffer.readUInt16LE(format + 8) !== 1 || buffer.readUInt16LE(format + 22) !== 16) throw new Error('Dictation needs 16-bit PCM audio.');
  return true;
}

export function speechScript(file) {
  const quoted = "'" + String(file).replace(/'/g, "''") + "'";
  return `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine
try {
  $engine.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
  $engine.SetInputToWaveFile(${quoted})
  $parts = New-Object System.Collections.Generic.List[string]
  while ($true) {
    $result = $engine.Recognize()
    if ($null -eq $result) { break }
    if ($result.Text) { $parts.Add($result.Text) }
  }
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  [Console]::Out.Write(($parts -join ' '))
} finally { $engine.Dispose() }`;
}

function runPowerShell(script, { spawnImpl = spawn, timeoutMs = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const child = spawnImpl('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true });
    const timer = setTimeout(() => { try { child.kill(); } catch {} reject(new Error('Dictation took too long.')); }, timeoutMs);
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { if (stderr.length < 8000) stderr += chunk; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(/recognizer|No recognizer/i.test(stderr) ? 'Windows has no speech recognizer for your language. Add one in Settings → Time & language → Speech.' : 'Windows speech recognition could not transcribe the recording.'));
    });
  });
}

export async function transcribeWav(buffer, { platform = process.platform, spawnImpl } = {}) {
  if (!dictationAvailable(platform)) throw new Error('Dictation in Convoke uses Windows speech recognition. Use your system’s dictation instead.');
  checkWav(buffer);
  const folder = await mkdtemp(path.join(os.tmpdir(), 'convoke-dictation-'));
  try {
    const file = path.join(folder, 'audio.wav');
    await writeFile(file, buffer);
    const text = await runPowerShell(speechScript(file), spawnImpl ? { spawnImpl } : {});
    return text.replace(/\s+/g, ' ').trim().slice(0, 20000);
  } finally { await rm(folder, { recursive: true, force: true }); }
}
