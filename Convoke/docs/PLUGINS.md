# Convoke plugins

A plugin adds one to four panels to the right side of a conversation, next to **Workspace**, **Git diff**, and the other built-in tabs. A panel is an HTML page that runs in a sandboxed frame. It reaches Convoke only through the `window.convoke` bridge, and only with the permissions you grant when you turn the plugin on.

The example plugins, **Kanban** and **Test runner**, are in [`plugins/`](../plugins). Install a copy from **Settings → Plugins** and use it as a starting point.

## Folder layout

Put each plugin in its own folder inside the plugins folder that **Settings → Plugins** shows. By default, this is `plugins` next to the desktop profile's `state.json`. Set `CONVOKE_PLUGINS_DIR` to use a different folder. Select **Rescan** after you add or change a plugin.

```
plugins/
  my-board/
    convoke-plugin.json
    panel.html
    panel.js
    panel.css
```

## Manifest

`convoke-plugin.json` describes the plugin:

```json
{
  "id": "my-board",
  "name": "My board",
  "version": "1.0.0",
  "description": "Cards for the conversation's project.",
  "panels": [{ "id": "board", "title": "Board", "entry": "panel.html" }],
  "permissions": ["conversation", "storage", "composer"],
  "events": ["context"],
  "network": ["https://api.example.com"],
  "background": false
}
```

| Field | Rules |
| --- | --- |
| `id` | Lowercase letters, numbers, and hyphens, 2 to 40 characters, starting with a letter. It must match the folder name. |
| `name`, `version`, `description`, `author` | Shown in Settings. `version` defaults to `0.0.0`. |
| `panels` | One to four panels. Each panel needs an `id`, a `title`, and an HTML `entry` inside the plugin folder. |
| `permissions` | What the panel may ask Convoke for. See [Permissions](#permissions). |
| `events` | Events the panel receives. `run-finished` needs the `attention` permission. |
| `network` | HTTPS origins the panel may call with `fetch`, such as a webhook. Without it, the panel cannot make network requests. |
| `background` | `true` loads the panel when a conversation opens, so it can react to events before its tab is shown. |

## Permissions

You approve the requested permissions when you turn a plugin on. If a later version of the plugin asks for more, Convoke turns it off until you review it again.

| Permission | Allows |
| --- | --- |
| `conversation` | Read the open conversation's ID, title, mode, and running state, plus its local project folder path and access level, and receive `context` events. |
| `messages` | Read recent visible messages in the open conversation. |
| `composer` | Insert text into the message box. The user still sends it. |
| `storage` | Keep up to 200 keys and 256 KB of JSON for the plugin. |
| `notify` | Show a short toast, at most once per second. |
| `attention` | Read Attention Inbox items and receive `run-finished` events. |
| `commands` | Run a shell command in the open conversation's local project folder. Convoke asks you to confirm each command once per session for each project. Commands do not run in remote folders. |

## Bridge API

Convoke adds `window.convoke` to each panel page before its own scripts run.

```js
const { conversation } = await convoke.getContext(); // conversation: null on the new-chat screen
const messages = await convoke.getMessages(20);      // messages
const inbox = await convoke.getAttention();          // attention
await convoke.insertDraft('Summarize the open cards'); // composer
await convoke.notify('Saved', { tone: 'error' });    // notify
await convoke.openConversation(conversation.id);     // conversation
const result = await convoke.runCommand('npm test'); // commands → { code, stdout, stderr, durationMs, timedOut }
await convoke.storage.set('cards', [{ title: 'Ship' }]); // storage
const cards = await convoke.storage.get('cards');
await convoke.storage.remove('cards');
const everything = await convoke.storage.all();

const stop = convoke.on('context', next => render(next));
convoke.on('run-finished', run => { /* { conversationId, mode, agentName, failed, snippet, finishedAt } */ });
convoke.on('theme', theme => { /* light or dark, with --convoke-* tokens */ });
```

A call without the matching permission is rejected. The bridge also applies the app's colors as CSS custom properties, such as `--convoke-bg`, `--convoke-text`, and `--convoke-accent`, so panels can follow light and dark themes.

## Sandbox

- Panels load in a sandboxed frame with an opaque origin. They cannot read Convoke's pages, cookies, local storage, or API.
- Scripts, styles, images, and fonts load only from the plugin's own folder. Inline scripts and styles are allowed.
- Network requests reach only the origins listed in `network`.
- Files are served only from inside the plugin folder, with a limited set of file types up to 5 MB each.
