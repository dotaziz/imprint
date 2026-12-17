import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const failures = [];
const token = /var\(--(?:imprint-)?radius(?:-[\w-]+)?\)/g;
const allowed = value => value.replace(token, '').replace(/!important\s*$/, '').trim()
  .split(/\s+/).every(part => ['', '0', 'inherit'].includes(part));

// Colour literals belong in src/theme.css; plot.css carries the data-visualisation series palette.
const colourOwners = new Set(['src/theme.css', 'src/components/plot/plot.css']);
const generated = new Set(['src/components/ui/imprint-mark.component.ts']);
const colourLiteral = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/i;
const namedColour = /(?:^|[\s,(])(?:white|black)(?=$|[\s,)])/i;
const colourProperty = /^(?:--[\w-]+|color|background(?:-color)?|border(?:-[a-z]+)*(?:-color)?|outline(?:-color)?|fill|stroke|box-shadow|text-shadow|text-decoration-color|caret-color|accent-color)$/;
// Course tints reach components only through [data-tint] and the generic --tint-soft/--tint-border/--tint-ink.
const rawTint = /--imprint-tint-/;
const inlineColourProperty = /^(?:color|background(?:Color)?|border(?:[A-Z][a-z]+)*Color|outlineColor|fill|stroke|boxShadow)$/;

// Shared components and the new feature screens use the type, motion and layer tokens directly.
const strict = file => file === 'src/components/ui.css' || /^src\/(?:library|practice)\.css$/.test(file) || /^src\/features\/.+\.css$/.test(file);
const fontSizeOk = value => /^(?:inherit|[\d.]+em|var\(--imprint-text-[\w-]+\))$/.test(value);
const durationLiteral = /(?<![\w-])(?!0m?s\b)\d*\.?\d+m?s\b/;
const zIndexOk = value => /^(?:auto|-1|0|1|var\(--imprint-z-[\w-]+\)|calc\(var\(--imprint-z-[\w-]+\)\s*[+-]\s*\d\))$/.test(value);

async function check(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) { await check(path); continue; }
    if (!/\.(css|tsx?|html)$/.test(entry.name)) continue;
    const file = relative(root, path).split('\\').join('/'), source = await readFile(path, 'utf8');
    const report = (offset, message) => failures.push(`${file}:${source.slice(0, offset).split('\n').length}: ${message}`);
    if (entry.name.endsWith('.css')) {
      const css = source.replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, ' '));
      for (const match of css.matchAll(/([\w-]+|--[\w*-]+)\s*:\s*([^;{}]+)[;}]/g)) {
        const [, property, raw] = match, value = raw.replace(/!important\s*$/, '').trim();
        if (/^(?:--(?:imprint-)?radius(?:-[\w*-]+)?|border(?:-[a-z]+)*-radius)$/.test(property)) {
          const themeToken = file === 'src/theme.css' && property.startsWith('--');
          if (!themeToken && !(property === '--radius-*' && value === 'initial') && !allowed(value))
            report(match.index, `${property}: use a shared radius token, inherit, or intentional 0.`);
        }
        if (!colourOwners.has(file) && (colourLiteral.test(value) || (colourProperty.test(property) && namedColour.test(value))))
          report(match.index, `${property}: use a colour token from src/theme.css.`);
        if (file !== 'src/theme.css' && rawTint.test(value)) report(match.index, `${property}: set data-tint and use --tint-soft, --tint-border or --tint-ink.`);
        if (!strict(file)) continue;
        if (property === 'font-size' && !fontSizeOk(value)) report(match.index, 'font-size: use a --imprint-text-* token.');
        if (/^(?:transition|transition-duration|animation|animation-duration)$/.test(property) && durationLiteral.test(value))
          report(match.index, `${property}: use a --imprint-duration-* token.`);
        if (property === 'z-index' && !zIndexOk(value)) report(match.index, 'z-index: use a --imprint-z-* token.');
      }
    } else if (entry.name.endsWith('.html')) {
      // Angular templates: the same class and inline-style rules as TSX, read from attributes and bindings.
      for (const match of source.matchAll(/rounded(?:-[\w]+)*-\[/g)) report(match.index, 'Use the shared rounded utilities instead of an arbitrary radius.');
      for (const match of source.matchAll(/--imprint-tint-/g)) report(match.index, 'Set data-tint and use --tint-soft, --tint-border or --tint-ink.');
      for (const match of source.matchAll(/\[style\.((?:border-[\w-]*)?radius|[\w-]*color|background|fill|stroke|box-shadow)\]\s*=\s*"'([^']*)'"|style="([^"]*)"/g)) {
        const declarations = match[3] ? match[3].split(';').map(part => part.split(':').map(text => text.trim())) : [[match[1], match[2]]];
        for (const [property = '', value = ''] of declarations) {
          if (/radius$/.test(property) && !allowed(value)) report(match.index, 'Inline radius: use a shared radius token or a component class.');
          if (colourProperty.test(property) && (colourLiteral.test(value) || namedColour.test(value))) report(match.index, 'Inline colour: use a colour token from src/theme.css.');
        }
      }
    } else {
      const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
      const visit = node => {
        if (ts.isPropertyAssignment(node)) {
          const name = node.name.getText(tree).replace(/['"]/g, '');
          const value = ts.isStringLiteralLike(node.initializer) ? node.initializer.text : node.initializer.getText(tree);
          if (/^(border.*Radius|border(?:-[a-z]+)*-radius)$/.test(name) && !allowed(value))
            report(node.getStart(tree), 'Inline radius: use a shared radius token or a component class.');
          if (!generated.has(file) && inlineColourProperty.test(name) && ts.isStringLiteralLike(node.initializer) && (colourLiteral.test(value) || namedColour.test(value)))
            report(node.getStart(tree), 'Inline colour: use a colour token from src/theme.css.');
        }
        if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
          if (rawTint.test(node.text)) report(node.getStart(tree), 'Set data-tint and use --tint-soft, --tint-border or --tint-ink.');
          if (/\brounded(?:-[\w]+)*-\[/.test(node.text)) report(node.getStart(tree), 'Use the shared rounded utilities instead of an arbitrary radius.');
        }
        ts.forEachChild(node, visit);
      };
      visit(tree);
    }
  }
}

await check(join(root, 'src'));
if (failures.length) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
} else console.log('Design tokens: corners, colours, tints, type, motion and layers use the shared tokens.');
