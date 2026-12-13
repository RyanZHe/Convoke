// Windows-only helpers. All data travels over stdin, never through PowerShell source or argv.
import { execFile } from 'node:child_process';
import path from 'node:path';

function run(script, input, signal) {
  return new Promise((resolve, reject) => {
    const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = execFile(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop'\n" + script], {
      windowsHide: true, timeout: 12000, maxBuffer: 32768, signal,
    }, (error, stdout) => error ? reject(new Error('Windows helper unavailable.')) : resolve(stdout.trim()));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

// DPAPI binds the webhook URL and bearer key to the signed-in Windows user.
export async function protectHook(text, decrypt = false, signal) {
  const result = await run(
    "Add-Type -AssemblyName System.Security\n" +
    "$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd())\n" +
    "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::" +
    (decrypt ? 'Unprotect' : 'Protect') + "($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))",
    decrypt ? text : Buffer.from(text).toString('base64'), signal);
  if (!result) throw new Error('Windows credential protection unavailable.');
  return decrypt ? Buffer.from(result, 'base64').toString('utf8') : result;
}

export const roomMarker = agent => 'Convoke-Room-' + agent.id;

// Never use the clipboard, global keystrokes, coordinates or the foreground window.
// Only the marked conversation in the named desktop app can receive the fixed nudge.
const automation = String.raw`
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$inputData = [Console]::In.ReadToEnd() | ConvertFrom-Json
$marker = $inputData.marker
$names = switch ($inputData.app) {
  'dot' { 'ChatGPT' }
  'duet' { 'Claude'; 'Claude Duet' }
  'grok' { 'Grok Bot'; 'GrokBot'; 'Grok' }
  default { throw 'Unknown app' }
}
$element = [System.Windows.Automation.AutomationElement]
$types = [System.Windows.Automation.ControlType]
$tree = [System.Windows.Automation.TreeScope]
function Find-VisibleControls($root, $kind) {
  $filter = [System.Windows.Automation.PropertyCondition]::new($element::ControlTypeProperty, $kind)
  $root.FindAll($tree::Descendants, $filter) | Where-Object { -not $_.Current.IsOffscreen }
}
function Test-MarkedChat($root) {
  foreach ($node in (Find-VisibleControls $root $types::Text)) {
    if ($node.Current.Name.Contains($marker)) { return $true }
  }
  return $false
}
$matchesFound = @()
foreach ($process in (Get-Process -Name $names -ErrorAction SilentlyContinue)) {
  if ($process.MainWindowHandle -eq [IntPtr]::Zero) { continue }
  $root = $element::FromHandle($process.MainWindowHandle)
  if ($root -and (Test-MarkedChat $root)) { $matchesFound += $root }
}
if ($matchesFound.Count -ne 1) { 'window'; exit }
$root = $matchesFound[0]
$edits = @(Find-VisibleControls $root $types::Edit | Where-Object {
  $_.Current.IsEnabled -and !$_.Current.IsPassword -and $_.Current.Name -match '(?i)message|prompt|ask |reply|chat input'
})
if ($edits.Count -ne 1) { 'composer'; exit }
$edit = $edits[0]
$pattern = $null
if (!$edit.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern) -or $pattern.Current.IsReadOnly) { 'composer'; exit }
if ($pattern.Current.Value.Length -or $edit.Current.HasKeyboardFocus) { 'busy'; exit }
if ($inputData.probe) { 'ready'; exit }
$text = "$marker - Check for unread messages using the Convoke check command or room_read with if_needed set to true. Resume listening only if needed."
if (!(Test-MarkedChat $root) -or $pattern.Current.Value.Length -or $edit.Current.HasKeyboardFocus) { 'busy'; exit }
$pattern.SetValue($text)
Start-Sleep -Milliseconds 250
$buttons = @(Find-VisibleControls $root $types::Button | Where-Object {
  $_.Current.IsEnabled -and $_.Current.Name -match '^(Send|Send message|Send prompt)$'
})
$invoke = $null
if ($buttons.Count -eq 1 -and $buttons[0].TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invoke) -and
    (Test-MarkedChat $root) -and !$edit.Current.IsOffscreen -and $pattern.Current.Value -ceq $text) {
  $invoke.Invoke()
  'sent'
} else {
  if ($pattern.Current.Value -ceq $text) { $pattern.SetValue('') }
  'composer'
}
`;

export async function desktopWake(agent, { probe = false, signal } = {}) {
  if (process.platform !== 'win32' || !/^xa_[a-z0-9]{12}$/.test(agent.id)) throw new Error('Windows desktop required.');
  return run(automation, JSON.stringify({ app: agent.app, marker: roomMarker(agent), probe }), signal);
}
