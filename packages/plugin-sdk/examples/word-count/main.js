const { h, definePlugin } = require('imprint-plugin');

const words = text => (String(text).match(/\S+/g) || []).length;

async function countByWorkspace(imprint) {
  const [library, learnings] = await Promise.all([imprint.library.list(), imprint.learnings.list()]);
  return library.workspaces.map(workspace => {
    const own = learnings.filter(learning => learning.workspaceId === workspace.id);
    const total = own.reduce((sum, learning) => sum + words(learning.summary) + learning.points.reduce((n, point) => n + words(point.text), 0), 0);
    return { workspace, learnings: own.length, words: total };
  });
}
const noteFor = row => ({ workspaceId: row.workspace.id, title: 'Word count', body: `${row.learnings} learnings, ${row.words} words.` });

module.exports = definePlugin({
  activate(imprint) {
    imprint.views.add({
      id: 'counts',
      title: 'Word count',
      async render(view) {
        view.show(h('p', { class: 'muted' }, 'Counting…'));
        const rows = await countByWorkspace(imprint);
        const canWrite = imprint.permissions.includes('write:notes');
        let saved = '';
        const save = async workspace => {
          await imprint.notes.create(noteFor(rows.find(row => row.workspace.id === workspace.id)));
          saved = workspace.id;
          draw();
        };
        const draw = () => view.show(h('section', { class: 'word-count' },
          rows.length === 0 ? h('p', { class: 'muted' }, 'No workspaces yet.') : h('table', null,
            h('thead', null, h('tr', null, h('th', null, 'Workspace'), h('th', null, 'Learnings'), h('th', null, 'Words'), canWrite ? h('th', null) : null)),
            h('tbody', null, rows.map(row => h('tr', null,
              h('td', null, row.workspace.title), h('td', null, row.learnings), h('td', null, row.words),
              canWrite ? h('td', null, saved === row.workspace.id ? h('span', { class: 'muted' }, 'Saved') : h('button', { onClick: () => save(row.workspace) }, 'Save as note')) : null)))),
        ));
        draw();
      },
    });
    imprint.blocks.add('wordcount', (source, block) => block.show(h('p', { class: 'word-count-block' }, `${words(source)} words`)));
    imprint.commands.add({
      id: 'save',
      name: 'Save word counts as notes',
      async run() { for (const row of await countByWorkspace(imprint)) if (row.learnings > 0) await imprint.notes.create(noteFor(row)); },
    });
  },
});
