import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const cssPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
  'renderer',
  'styles.css'
);
const css = readFileSync(cssPath, 'utf8');

test('sidebar chat list has themed webkit scrollbar rules', () => {
  assert.match(css, /\.conv-list::-webkit-scrollbar\b/);
  assert.match(css, /\.conv-list::-webkit-scrollbar-thumb\b/);
  assert.match(css, /\.conv-list::-webkit-scrollbar-thumb:hover\b/);
  assert.match(css, /\.conv-list::-webkit-scrollbar-track\b/);
});

test('scrollbar thumbs are rounded and use themed tokens', () => {
  const block = css.match(/\.conv-list::-webkit-scrollbar-thumb\s*\{[^}]*\}/);
  assert.ok(block, 'thumb rule exists');
  assert.match(block[0], /border-radius/);
  assert.match(block[0], /var\(--/);
});

test('scrollbar is thin (overlay feel), not chunky', () => {
  const rule = css.match(/\.conv-list::-webkit-scrollbar\s*\{[^}]*\}/);
  assert.ok(rule, 'base scrollbar rule exists');
  const width = rule[0].match(/width:\s*(\d+)px/);
  assert.ok(width, 'width declared in px');
  const n = Number(width[1]);
  assert.ok(n >= 6 && n <= 10, `width ${n}px within 6-10px`);
});

test('main chat transcript area matches sidebar scrollbar styling', () => {
  assert.match(css, /\.messages::-webkit-scrollbar\b/);
  assert.match(css, /\.messages::-webkit-scrollbar-thumb\b/);
});

test('light theme gets a visible thumb color (not only dark-tuned literal)', () => {
  // Thumb color must come from a CSS variable so both themes adapt.
  const block = css.match(/\.conv-list::-webkit-scrollbar-thumb\s*\{[^}]*\}/);
  assert.match(block[0], /var\(--(?:border|muted|faint|thumb)/);
});

test('Analytics tab sits in the sidebar tab strip, not the bottom stack', () => {
  const tsx = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'renderer', 'App.tsx'),
    'utf8'
  );
  // v0.4.0: Analytics moved from a link under the search field into the
  // sidebar tab strip (commit 1e269ed). It must live in the sidebar-tabs
  // nav between the header and the conv list.
  const tabsStart = tsx.indexOf('className="sidebar-tabs"');
  const convListStart = tsx.indexOf('className="conv-list"');
  const analytics = tsx.indexOf('data-testid="sidebar-analytics"');
  const bottomStack = tsx.indexOf('sidebar-bottom');
  assert.ok(tabsStart > -1 && convListStart > -1 && analytics > -1 && bottomStack > -1);
  // Analytics must be inside the tab strip, before the conv list…
  assert.ok(analytics > tabsStart && analytics < convListStart, 'inside tab strip, above list');
  // …and must NOT appear inside the bottom stack.
  const bottomBlock = tsx.slice(bottomStack, tsx.indexOf('</aside>'));
  assert.ok(!bottomBlock.includes('Analytics'), 'removed from bottom stack');
  // Settings stays in the bottom stack.
  assert.match(bottomBlock, /openSettings/);
});

test('header row: logo+search left, New chat+collapse right, tab strip below the row', () => {
  const tsx = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'renderer', 'App.tsx'),
    'utf8'
  );
  const headStart = tsx.indexOf('className="sidebar-head"');
  const headClose = tsx.indexOf('className="conv-list"');
  const head = tsx.slice(headStart, headClose);
  // Collapse toggle and New chat both inside the single header row…
  assert.ok(head.includes('sidebar-head-left'), 'left cluster exists');
  assert.ok(head.includes('sidebar-collapse-toggle'), 'collapse toggle in header');
  assert.ok(head.includes('new-chat'), 'New chat in header');
  // …the tab strip renders between the head and the conv list (sibling, not
  // inside the header row), directly under the search field visually.
  const tabs = tsx.indexOf('className="sidebar-tabs"');
  const headEnd = tsx.lastIndexOf('</div>', headClose);
  assert.ok(tabs > headEnd, 'Tab strip after the header row');
  assert.ok(tabs < headClose, 'Tab strip before the conv list');
});

test('header row order: New chat first, then collapse toggle (live-review swap)', () => {
  const tsx = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'renderer', 'App.tsx'),
    'utf8'
  );
  const head = tsx.slice(tsx.indexOf('className="sidebar-head"'), tsx.indexOf('className="conv-list"'));
  const newChat = head.indexOf('className="new-chat');
  const collapse = head.indexOf('sidebar-collapse-toggle');
  assert.ok(newChat > -1 && collapse > -1);
  assert.ok(newChat < collapse, 'New chat sits left of the collapse toggle');
});

test('Analytics dashboard has a Chat history section listing conversations', () => {
  const tsx = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'renderer', 'App.tsx'),
    'utf8'
  );
  const dlg = tsx.indexOf('analytics-modal');
  const section = tsx.indexOf('analytics-chat-history');
  assert.ok(dlg > -1 && section > dlg, 'Chat history section inside the Analytics modal');
  assert.match(tsx, /analytics-section-title">Chat history/);
  assert.match(tsx, /conversations\.map/, 'renders conversation list');
});

test('hover kebab on chat rows shares the right-click context menu actions', () => {
  const tsx = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'renderer', 'App.tsx'),
    'utf8'
  );
  assert.match(tsx, /conv-kebab/, 'kebab button exists');
  assert.match(tsx, /data-testid=\{`conv-kebab-/, 'kebab test id per chat');
  // Kebab reuses the same contextMenu state that drives Rename/Delete.
  const kebab = tsx.indexOf('conv-kebab');
  const kebabBlock = tsx.slice(kebab, kebab + 800);
  assert.match(kebabBlock, /setContextMenu/, 'kebab opens the shared context menu');
  const css2 = readFileSync(cssPath, 'utf8');
  assert.match(css2, /\.conv-item-wrap:hover \.conv-kebab/, 'kebab revealed on row hover');
  assert.match(css2, /opacity:\s*0/, 'kebab hidden by default');
});

test('Analytics tab is a first-class nav item (sized, visible label, focus outline)', () => {
  // v0.4.0: Analytics is now a sidebar-tab; assert the tab rule is styled
  // and the Analytics tab has a visible label and a focus-visible outline.
  const block = css.match(/\.sidebar-tab\s*\{[^}]*\}/);
  assert.ok(block, 'sidebar tab rule exists');
  const pad = block[0].match(/padding:\s*(\d+)px/);
  assert.ok(pad && Number(pad[1]) >= 6, `generous padding (${pad && pad[1]}px)`);
  assert.match(css, /\.sidebar-tab:focus-visible/, 'focus-visible outline for keyboard nav');
  const tsx = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'renderer', 'App.tsx'),
    'utf8'
  );
  const link = tsx.slice(tsx.indexOf('data-testid="sidebar-analytics"'), tsx.indexOf('data-testid="sidebar-analytics"') + 500);
  assert.match(link, /Analytics/, 'visible label');
});

test('empty state: logo above text, no "Jobly" in the headline, the CSS fade cycle', () => {
  const tsx = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'renderer', 'App.tsx'),
    'utf8'
  );
  const empty = tsx.slice(tsx.indexOf('"empty-state"'), tsx.indexOf('"empty-subline"'));
  assert.match(empty, /empty-logo/, 'logo image above the text');
  assert.doesNotMatch(empty, /Chat with Jobly/, 'word "Jobly" removed from headline');
  assert.match(tsx, /EMPTY_PHRASES/, 'phrase cycle list exists');
  assert.match(tsx, /HeroCycle/, 'the CSS fade cycle component renders the phrases');
  assert.match(tsx, /prefers-reduced-motion/, 'respects reduced motion');
  assert.ok(tsx.match(/EMPTY_PHRASES = \[[^\]]*\]/)[0].split(',').length >= 5, 'at least 5 phrases');
  const css2 = css;
  assert.match(css2, /hero-fade/, 'the CSS fade cycle styled');
  assert.match(css2, /@media \(prefers-reduced-motion: reduce\)/, 'reduced-motion CSS');
});

test('composer Send is an icon button inside the input container', () => {
  const tsx = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'renderer', 'App.tsx'),
    'utf8'
  );
  assert.match(tsx, /composer-send/, 'icon send button exists');
  assert.match(tsx, /SendHorizonal/, 'uses SendHorizonal icon');
  assert.match(tsx, /aria-label="Send message"/, 'accessible label');
  assert.doesNotMatch(tsx, /\{streaming \? '…' : 'Send'\}/, 'old oversized text button gone');
  const block = css.match(/\.composer \.composer-send\s*\{[^}]*\}/);
  assert.ok(block, 'send button styled');
  const w = block[0].match(/width:\s*(\d+)px/);
  assert.ok(w && Number(w[1]) <= 40, `compact (${w && w[1]}px wide)`);
});
