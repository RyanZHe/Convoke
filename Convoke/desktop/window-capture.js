import { spawn } from 'node:child_process';

// Electron is loaded on first use, so the helpers below can be tested in plain Node.
const capturer = async () => (await import('electron')).desktopCapturer;

// Window capture for the composer: a screenshot of another app's window and, on Windows, the text its
// accessibility tree exposes (labels, values, visible text), so agents can read what the image shows.
const MAX_TEXT = 40000;
const SOURCE_ID = /^(window|screen):\d+:\d+$/;

export const validSourceId = id => typeof id === 'string' && id.length <= 64 && SOURCE_ID.test(id);
export const windowHandle = id => (validSourceId(id) && id.startsWith('window:') ? id.split(':')[1] : null);

// Walks the window's UI Automation tree breadth-first, with limits on depth, nodes and time.
export function accessibilityScript(hwnd) {
  if (!/^\d{1,20}$/.test(String(hwnd))) throw new Error('Invalid window.');
  return `$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new([Int64]${hwnd}))
if (-not $root) { exit 2 }
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$out = New-Object System.Text.StringBuilder
$queue = New-Object System.Collections.Queue
$queue.Enqueue(@($root, 0))
$seen = 0
$deadline = (Get-Date).AddSeconds(6)
while ($queue.Count -gt 0 -and $seen -lt 2500 -and $out.Length -lt ${MAX_TEXT} -and (Get-Date) -lt $deadline) {
  $item = $queue.Dequeue(); $el = $item[0]; $depth = $item[1]; $seen++
  try {
    $info = $el.Current
    if (-not $info.IsOffscreen) {
      $name = ($info.Name -replace '\\s+', ' ').Trim()
      $value = ''
      try { $value = ($el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value -replace '\\s+', ' ').Trim() } catch {}
      if ($name -or $value) {
        $type = $info.ControlType.ProgrammaticName -replace '^ControlType\\.', ''
        $line = ('  ' * [Math]::Min($depth, 10)) + $type + ': ' + $name
        if ($value -and $value -ne $name) { $line += ' = ' + $value }
        [void]$out.AppendLine($line)
      }
    }
  } catch {}
  if ($depth -lt 30) {
    $child = $walker.GetFirstChild($el)
    while ($child) { $queue.Enqueue(@($child, ($depth + 1))); $child = $walker.GetNextSibling($child) }
  }
}
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::Out.Write($out.ToString())`;
}

export function readWindowText(sourceId, { platform = process.platform, spawnImpl = spawn, timeoutMs = 10000 } = {}) {
  const hwnd = windowHandle(sourceId);
  if (platform !== 'win32' || !hwnd) return Promise.resolve('');
  return new Promise(resolve => {
    let output = '';
    const encoded = Buffer.from(accessibilityScript(hwnd), 'utf16le').toString('base64');
    const child = spawnImpl('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true });
    const timer = setTimeout(() => { try { child.kill(); } catch {} resolve(output.slice(0, MAX_TEXT)); }, timeoutMs);
    child.stdout.on('data', chunk => { if (output.length < MAX_TEXT * 2) output += chunk; });
    child.on('error', () => { clearTimeout(timer); resolve(''); });
    child.on('close', () => { clearTimeout(timer); resolve(output.trim().slice(0, MAX_TEXT)); });
  });
}

export async function listCaptureSources({ ownWindowIds = [] } = {}) {
  const sources = await (await capturer()).getSources({ types: ['window', 'screen'], thumbnailSize: { width: 320, height: 200 }, fetchWindowIcons: false });
  return sources
    .filter(source => validSourceId(source.id) && !ownWindowIds.includes(source.id) && !source.thumbnail.isEmpty())
    .slice(0, 40)
    .map(source => ({ id: source.id, name: String(source.name || 'Window').slice(0, 120), kind: source.id.startsWith('screen:') ? 'screen' : 'window', thumbnail: source.thumbnail.toDataURL() }));
}

export async function captureSource(sourceId, options = {}) {
  if (!validSourceId(sourceId)) throw new Error('Choose a window to capture.');
  const sources = await (await capturer()).getSources({ types: [sourceId.startsWith('screen:') ? 'screen' : 'window'], thumbnailSize: { width: 2560, height: 1600 }, fetchWindowIcons: false });
  const source = sources.find(item => item.id === sourceId);
  if (!source || source.thumbnail.isEmpty()) throw new Error('That window is no longer available.');
  const text = await readWindowText(sourceId, options);
  return { name: String(source.name || 'Window').slice(0, 120), image: source.thumbnail.toDataURL(), text };
}
