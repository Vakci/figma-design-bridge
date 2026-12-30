import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' });
try {
  const { Button, DesignPreview } = await server.ssrLoadModule('/src/DesignPreview.jsx');
  const primary = renderToStaticMarkup(React.createElement(Button, { variant: 'primary' }, '<Save>'));
  const secondary = renderToStaticMarkup(React.createElement(Button, { variant: 'secondary', disabled: true }, 'Save'));
  assert.match(primary, /bg-accent/);
  assert.match(primary, /&lt;Save&gt;/);
  assert.match(secondary, /bg-white/);
  assert.match(secondary, /disabled=""/);
  assert.match(secondary, /type="button"/);
  const design = renderToStaticMarkup(React.createElement(DesignPreview, { primaryLabel: 'Novi tekst', primaryVariant: 'secondary' }));
  assert.match(design, /Novi tekst/);
  assert.match(design, /<h1 /);
  assert.equal((design.match(/<button /g) || []).length, 2);
  console.log('React variants, editable label, semantic controls and HTML escaping: passed.');
} finally { await server.close(); }
