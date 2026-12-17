# imprint-plugin

Types, helpers and the sandbox for Imprint plugins.

A plugin is a folder with `manifest.json`, `main.js` and an optional `styles.css`. Put it in the `plugins` folder inside Imprint's local data, or add it as a `.zip` in Settings → Plugins. It stays off until the learner turns it on after seeing its permissions.

```json
{
  "id": "word-count",
  "name": "Word count",
  "version": "1.0.0",
  "minAppVersion": "0.1.0",
  "author": "You",
  "description": "Counts the words in your learnings.",
  "permissions": ["read:learnings", "read:library", "views", "blocks"]
}
```

`main.js` is a CommonJS module. Bundle TypeScript to CommonJS with `imprint-plugin` left external.

```js
const { h, definePlugin } = require('imprint-plugin');

module.exports = definePlugin({
  activate(imprint) {
    imprint.blocks.add('wordcount', (source, block) => block.show(h('p', null, `${source.split(/\s+/).length} words`)));
    imprint.views.add({ id: 'counts', title: 'Word count', async render(view) {
      const learnings = await imprint.learnings.list();
      view.show(h('p', null, `${learnings.length} learnings`));
    } });
  },
});
```

## Permissions

| Permission | Gives |
| --- | --- |
| `read:learnings` | `imprint.learnings.list()`: learnings, their key points and tags |
| `read:map` | `imprint.map.get()`: ideas and links, leaving out anything still due |
| `read:library` | `imprint.library.list()`: areas, workspaces, resource titles and page counts |
| `search` | `imprint.search(query)`: passages from the learner's materials |
| `commands` | `imprint.commands.add()`: entries in the command palette |
| `views` | `imprint.views.add()`, `imprint.views.open()`: a tab of its own (also listed in the palette) |
| `blocks` | `imprint.blocks.add(type, render)`: draws ```` ```type ```` fences in chat and questions |
| `ask:imprint` | `imprint.ask(prompt)`: a question to Imprint's tutor model, within the learner's daily limit |
| `write:notes` | `imprint.notes.create()`: a note in a workspace; the learner sees it and can undo it |

`imprint.data.load()` and `imprint.data.save(value)` keep up to 256 KB of the plugin's own data and need no permission. Nothing else is reachable: no network, credentials, camera, microphone, recordings, files, grades, schedule or other plugins. A plugin cannot answer, grade or change when an idea comes back, and a block inside a question only ever receives the question's own fence, never its answer.

## Drawing

`view.show(node)` and `block.show(node)` take nodes built with `h(tag, props, ...children)`. Call `show` again to redraw; inputs keep focus. Event props (`onClick`, `onInput`, `onChange`, `onKeyDown`) take functions; input events pass the value (or `checked`), key events the key.

Allowed tags: `div span p h1–h4 ul ol li strong em b i small code pre blockquote hr br table thead tbody tr th td button input textarea select option label section header footer progress img`, and `svg` with `g path rect circle ellipse line polyline polygon text title`. Attributes are limited to presentation and form state; `img` takes only `data:image/…;base64` sources. Links, scripts, frames and forms are dropped. Imprint's theme reaches the frame as `--imprint-*` CSS variables, so `color: var(--imprint-muted)` follows light and dark.

## The sandbox

Each plugin surface (its background, each view, each block) is an `<iframe sandbox="allow-scripts">` with an opaque origin, served with `default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:`. The frame's own script only relays messages and draws nodes; the plugin's code runs in a Worker inside it, with no DOM, no parent window and no way to navigate. The only channel out is a MessageChannel with a versioned, schema-checked protocol (`imprint-plugin/protocol`). Imprint checks every call against the granted permissions, rate-limits it, and the server checks again. A crash, a malformed message, or a start or command that takes longer than 5 seconds stops the plugin for the session and shows why in Settings.

## Examples

- `examples/word-count`: a view, a ```` ```wordcount ```` block and a command that saves notes.
- `examples/hostile`: tries every escape it can (network, parent, navigation, storage, due titles, ungranted calls, forged messages, unsafe markup) and reports each as blocked.

## Development

`npm run build` writes `dist/`. Tests run from the Imprint repository with `pnpm test`.

Apache-2.0 licence.
