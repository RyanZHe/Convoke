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
// Agent Network chats carry their own marker, so a Space chat and a network chat never collide.
export const networkMarker = agentId => 'Convoke-Network-' + agentId;
const MARKER_RE = /^Convoke-(?:Room-xa_[a-z0-9]{12}|Network-ag_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
export const DESKTOP_APPS = Object.freeze(['dot', 'duet', 'grok']);

// Never use the clipboard, global keystrokes, coordinates or the foreground window.
// Wake/resume only targets the marked conversation; explicit join targets the single open app window.
const automation = String.raw`
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$inputData = [Console]::In.ReadToEnd() | ConvertFrom-Json
$marker = $inputData.marker
$selfPid = [int]($inputData.selfPid)
$manual = [bool]($inputData.manual)
$mode = if ($inputData.mode) { $inputData.mode } else { 'wake' }
$names = switch ($inputData.app) {
  'dot' { 'ChatGPT' }
  'duet' { 'Claude'; 'Claude Duet' }
  'grok' { 'Grok Bot'; 'GrokBot'; 'Grok' }
  default { throw 'Unknown app' }
}
$titlePattern = switch ($inputData.app) {
  'dot' { '(?i)\b(ChatGPT|OpenAI Dot)\b' }
  'duet' { '(?i)\b(Claude|Claude Duet)\b' }
  'grok' { '(?i)\b(Grok Bot|GrokBot|Grok)\b' }
}
$element = [System.Windows.Automation.AutomationElement]
$types = [System.Windows.Automation.ControlType]
$tree = [System.Windows.Automation.TreeScope]
function Find-VisibleControls($root, $kind) {
  $filter = [System.Windows.Automation.PropertyCondition]::new($element::ControlTypeProperty, $kind)
  $root.FindAll($tree::Descendants, $filter) | Where-Object { -not $_.Current.IsOffscreen }
}
function Test-MarkedChat($root) {
  if ($root.Current.Name -and $root.Current.Name.Contains($marker)) { return $true }
  $filter = [System.Windows.Automation.PropertyCondition]::new($element::ControlTypeProperty, $types::Text)
  foreach ($node in $root.FindAll($tree::Descendants, $filter)) {
    if ($node.Current.Name -and $node.Current.Name.Contains($marker)) { return $true }
  }
  return $false
}
$windows = @()
$marked = @()
foreach ($process in (Get-Process -Name $names -ErrorAction SilentlyContinue)) {
  if ($process.Id -eq $selfPid -or $process.MainWindowHandle -eq [IntPtr]::Zero) { continue }
  $root = $element::FromHandle($process.MainWindowHandle)
  if (-not $root) { continue }
  $windows += $root
  if (Test-MarkedChat $root) { $marked += $root }
}
if ($marked.Count -eq 0 -and $windows.Count -eq 0) {
  $pwaHosts = @('msedge', 'chrome', 'brave', 'ApplicationFrameHost', 'WebViewHost')
  $pwaPids = @(Get-Process -Name $pwaHosts -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne $selfPid } | Select-Object -ExpandProperty Id)
  if ($pwaPids.Count -gt 0) {
    $winFilter = [System.Windows.Automation.PropertyCondition]::new($element::ControlTypeProperty, $types::Window)
    foreach ($win in $element::RootElement.FindAll($tree::Children, $winFilter)) {
      if ($win.Current.IsOffscreen -or ($pwaPids -notcontains $win.Current.ProcessId)) { continue }
      $winTitle = [string]$win.Current.Name
      if ($winTitle -match $titlePattern -or ($winTitle -and $winTitle.Contains($marker))) {
        $windows += $win
        if (Test-MarkedChat $win) { $marked += $win }
      }
    }
  }
}
$requireMarker = $mode -ne 'join'
$matchesFound = if ($marked.Count -gt 0) { $marked } elseif (-not $requireMarker) { $windows } else { @() }
if ($matchesFound.Count -ne 1) { 'window'; exit }
$root = $matchesFound[0]
$composerPattern = '(?i)message|prompt|ask |reply|chat input|type a|write a|\u6d88\u606f|\u56de\u590d|\u63d0\u95ee|\u63d0\u793a|\u8be2\u95ee|\u8f93\u5165'
$nonComposerPattern = '(?i)search|filter|find|url|address|omnibox|\u641c\u7d22|\u67e5\u627e|\u5730\u5740|\u7f51\u5740'
$sendPattern = '(?i)^(send( message| prompt)?|submit( message| prompt)?|\u53d1\u9001(\u6d88\u606f|\u63d0\u793a|\u63d0\u793a\u8bcd)?|\u63d0\u4ea4)$'
$voicePattern = '(?i)voice|\u8bed\u97f3'
$stopPattern = '(?i)^(stop( generating| streaming| response)?|\u505c\u6b62(\u751f\u6210|\u56de\u7b54|\u8f93\u51fa)?)$'
$docs = @(Find-VisibleControls $root $types::Document)
function Get-ScopedControls($scopes, $fallbackRoot, $kind) {
  $found = @()
  foreach ($scope in $scopes) { $found += @(Find-VisibleControls $scope $kind) }
  if ($found.Count -gt 0) { return $found }
  return @(Find-VisibleControls $fallbackRoot $kind)
}
function Test-BrowserChromeEdit($node) {
  if ($node.Current.ClassName -match '(?i)omnibox|textfield') { return $true }
  if ($node.Current.AutomationId -match '(?i)address|omnibox|search|url') { return $true }
  if ($node.Current.Name -match $nonComposerPattern) { return $true }
  return $false
}
function Find-SendButtons($winRoot, $docScopes) {
  $btns = @(Get-ScopedControls $docScopes $winRoot $types::Button | Where-Object {
    -not ($_.Current.Name -match $voicePattern) -and (
      $_.Current.AutomationId -eq 'send-button' -or
      $_.Current.AutomationId -match '(?i)^composer-submit' -or
      $_.Current.Name -match $sendPattern
    )
  })
  if ($btns.Count -gt 0) { return $btns }
  return @(Find-VisibleControls $winRoot $types::Button | Where-Object {
    -not ($_.Current.Name -match $voicePattern) -and (
      $_.Current.AutomationId -eq 'send-button' -or
      $_.Current.AutomationId -match '(?i)^composer-submit' -or
      $_.Current.Name -match $sendPattern
    )
  })
}
$rawEdits = @(Get-ScopedControls $docs $root $types::Edit | Where-Object {
  $_.Current.IsEnabled -and !$_.Current.IsPassword -and !(Test-BrowserChromeEdit $_)
})
if ($rawEdits.Count -eq 0 -and $docs.Count -gt 0) {
  $rawEdits = @(Find-VisibleControls $root $types::Edit | Where-Object {
    $_.Current.IsEnabled -and !$_.Current.IsPassword -and !(Test-BrowserChromeEdit $_)
  })
}
$edits = @($rawEdits | Where-Object { $_.Current.AutomationId -eq 'prompt-textarea' })
if ($edits.Count -ne 1) {
  $edits = @($rawEdits | Where-Object { $_.Current.Name -match $composerPattern })
}
if ($edits.Count -eq 0) {
  $edits = $rawEdits
}
if ($edits.Count -ne 1) { 'composer'; exit }
function Get-CleanText($val) {
  if ($null -eq $val) { return '' }
  return ([string]$val -replace '[\s\u00A0\u200B\u200C\u200D\uFEFF]+', ' ').Trim()
}
function Get-AriaPlaceholder($node) {
  $aria = try { [string]$node.GetCurrentPropertyValue($element::AriaPropertiesProperty) } catch { '' }
  if ($aria -match '(?:^|;)placeholder=([^;]+)') { return Get-CleanText $Matches[1] }
  return ''
}
function Test-PlaceholderText($text, $editNode) {
  if ($text.Length -eq 0) { return $true }
  if ($text.StartsWith($marker) -or $text.StartsWith('Convoke-Room-xa_') -or $text.StartsWith('Convoke-Network-ag_')) { return $true }
  $candidates = @(
    (Get-CleanText $editNode.Current.Name),
    (Get-CleanText $editNode.Current.HelpText),
    (Get-AriaPlaceholder $editNode)
  )
  foreach ($cand in $candidates) {
    if ($cand.Length -gt 0 -and $text -ieq $cand) { return $true }
  }
  if ($text -match '(?i)^(ask anything|message\b.*|reply\b.*|ask\b.*|how can i help.*|what can i help.*|what do you want to know.*|type a message.*|write a message.*|\u8be2\u95ee\u4efb\u4f55\u95ee\u9898.*|\u6709\u4ec0\u4e48\u53ef\u4ee5\u5e2e.*|.*(\u53d1\u9001\u6d88\u606f|\u8f93\u5165\u6d88\u606f|\u968f\u65f6\u63d0\u95ee).*)$') {
    return $true
  }
  return $false
}
function Test-ComposerBusy($editNode, $valPattern, $winRoot, $docScopes, $isManual) {
  $cleanVal = Get-CleanText $valPattern.Current.Value
  if (-not (Test-PlaceholderText $cleanVal $editNode)) {
    $enabledSend = @(Find-SendButtons $winRoot $docScopes | Where-Object { $_.Current.IsEnabled })
    $stopping = @(Get-ScopedControls $docScopes $winRoot $types::Button | Where-Object { $_.Current.IsEnabled -and $_.Current.Name -match $stopPattern })
    if ($enabledSend.Count -gt 0 -or $stopping.Count -gt 0) { return $true }
  }
  if ($isManual) { return $false }
  if (-not $editNode.Current.HasKeyboardFocus) { return $false }
  $focused = try { $element::FocusedElement } catch { $null }
  return [bool]($focused -and ($focused.Current.ProcessId -eq $winRoot.Current.ProcessId))
}
$edit = $edits[0]
$pattern = $null
if (!$edit.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern) -or $pattern.Current.IsReadOnly) { 'composer'; exit }
if (Test-ComposerBusy $edit $pattern $root $docs $manual) { 'busy'; exit }
if ($inputData.probe) { 'ready'; exit }
$text = if ($inputData.text) {
  [string]$inputData.text
} elseif ($mode -eq 'resume') {
  "$marker - Convoke restarted. Read any unread messages with room_read and resume listening with room_wait (or the launcher listen command)."
} else {
  "$marker - Check for unread messages using the Convoke check command or room_read with if_needed set to true. Resume listening only if needed."
}
if (($requireMarker -and !(Test-MarkedChat $root)) -or (Test-ComposerBusy $edit $pattern $root $docs $manual)) { 'busy'; exit }
$pattern.SetValue($text)
$sent = $false
for ($attempt = 0; $attempt -lt 6; $attempt++) {
  Start-Sleep -Milliseconds 200
  $buttons = @(Find-SendButtons $root $docs | Where-Object { $_.Current.IsEnabled })
  $invoke = $null
  if ($buttons.Count -eq 1 -and $buttons[0].TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invoke) -and
      (!$requireMarker -or (Test-MarkedChat $root)) -and !$edit.Current.IsOffscreen -and ((Get-CleanText $pattern.Current.Value).Contains($marker))) {
    $invoke.Invoke()
    $sent = $true
    break
  }
}
if ($sent) {
  'sent'
} else {
  if ((Get-CleanText $pattern.Current.Value).Contains($marker)) { $pattern.SetValue('') }
  'composer'
}
`;

// Results: sent, ready (probe), window (no single marked chat), busy (draft, focus or a reply in
// progress), composer (no accessible composer or Send button).
export async function desktopNudge({ app, marker, probe = false, mode = 'wake', manual = false, text = '', signal } = {}) {
  if (process.platform !== 'win32' || !DESKTOP_APPS.includes(app) || !MARKER_RE.test(String(marker || ''))) {
    throw new Error('Windows desktop required.');
  }
  if (!['wake', 'join', 'resume'].includes(mode)) throw new Error('Unknown desktop wake mode.');
  const payload = { app, marker, selfPid: process.pid, probe: Boolean(probe), mode, manual: Boolean(manual) };
  // Custom text must carry the marker: Send is only pressed once the composer holds it.
  if (typeof text === 'string' && text) {
    if (!text.includes(marker) || text.length > 8000) throw new Error('Desktop wake text must include the chat marker.');
    payload.text = text;
  }
  return run(automation, JSON.stringify(payload), signal);
}

export async function desktopWake(agent, { probe = false, mode = 'wake', manual = false, text = '', signal } = {}) {
  if (process.platform !== 'win32' || !/^xa_[a-z0-9]{12}$/.test(agent.id)) throw new Error('Windows desktop required.');
  return desktopNudge({ app: agent.app, marker: roomMarker(agent), probe, mode, manual, text: mode === 'join' ? text : '', signal });
}
