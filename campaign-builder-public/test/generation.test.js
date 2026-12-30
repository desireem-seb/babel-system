import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import express from 'express';
import fs from 'fs-extra';

test('generation uses the selected theme and persists the selected quarter', async t => {
  // server.js stores data next to itself. Never touch the developer's campaigns.
  const dir = await fs.mkdtemp(new URL('./fixture-', import.meta.url));
  t.after(() => fs.remove(dir));
  await fs.copyFile(new URL('../server.js', import.meta.url), join(dir, 'server.js'));
  const quarterlyThemes = { 'Q2-2026': 'Fill workshop seats', 'Q3-2026': 'Match booth scans to deals' };
  await fs.outputJson(join(dir, 'data/campaign-frameworks.json'), {
    events: { quarterlyThemes, campaignBrief: { content: 'Invite event planners.\nQuarter Theme: Last year' } }
  });

  // Serve the app and a local stand-in for the Messages API on one ephemeral port.
  const server = createServer();
  let prompt;
  t.mock.method(express.application, 'listen', function () {
    this.post('/v1/messages', (req, res) => {
      prompt = JSON.stringify([req.body.system, req.body.messages]);
      const email = { subject: 'Demo', body_html: '<p>Join us</p>' };
      res.json({ content: [{ type: 'text', text: JSON.stringify(email) }] });
    });
    return server.on('request', this);
  });
  await import(pathToFileURL(join(dir, 'server.js')));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.ANTHROPIC_BASE_URL = base;
  process.env.ANTHROPIC_API_KEY = 'test-only';
  const generate = quarter => fetch(base + '/api/generate-content', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ product: 'events', contentType: 'EMAIL', stage: 'CONSIDERATION', audience: 'Event Planner', quarter })
  });

  // Repeat Q2, then try a quarter with no theme and the All Quarters view.
  const quarters = ['Q2-2026', 'Q3-2026', 'Q2-2026', 'Q4-2026', null];
  for (const quarter of quarters) {
    prompt = undefined;
    const response = await generate(quarter);
    assert.equal(response.status, 200);
    assert.match(prompt, /Invite event planners/);
    if (quarter) assert.ok(prompt.includes(quarter), `Missing ${quarter} in prompt`);
    assert.doesNotMatch(prompt, /Last year/);
    for (const [period, theme] of Object.entries(quarterlyThemes)) {
      assert.equal(prompt.includes(theme), period === quarter, `${quarter}: ${theme}`);
    }
    assert.deepEqual((await response.json()).asset.quarters, quarter ? [quarter] : []);
  }
  assert.equal((await generate('Q5-2026')).status, 400);
  const saved = await (await fetch(base + '/api/campaigns/events')).json();
  assert.deepEqual(saved.assets.map(a => a.quarters), quarters.map(q => q ? [q] : []));
  assert.deepEqual(saved.activeQuarters.sort(), ['Q2-2026', 'Q3-2026', 'Q4-2026']);
});
