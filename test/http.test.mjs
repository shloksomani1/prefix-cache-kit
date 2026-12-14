import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createApiClient, createPrefixSession } from '../index.mjs';

const fixture = {
  status: 'completed',
  model: 'gpt-6.2-sol',
  service_tier: 'default',
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'blue' }] }],
  usage: { input_tokens: 2400, input_tokens_details: { cached_tokens: 2000, cache_write_tokens: 0 }, output_tokens: 5 },
};

async function loopback(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  const address = server.address();
  return (url, options) => fetch(`http://127.0.0.1:${address.port}${new URL(url).pathname}`, options);
}

test('native fetch sends UTF-8 content and authorization to the intended HTTP path', async t => {
  const observed = {};
  const fetchImpl = await loopback(t, async (request, response) => {
    observed.path = request.url;
    observed.auth = request.headers.authorization;
    let body = '';
    request.setEncoding('utf8');
    for await (const chunk of request) body += chunk;
    observed.body = JSON.parse(body);
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(fixture));
  });
  const client = createApiClient('openai', { apiKey: 'fixture-token', fetchImpl });
  const result = await client.run('Préfixe 東京', 'Task текст');
  assert.equal(observed.path, '/v1/responses');
  assert.equal(observed.auth, 'Bearer fixture-token');
  assert.equal(observed.body.input[0].content[0].text, 'Préfixe 東京');
  assert.equal(observed.body.input[0].content[1].text, 'Task текст');
  assert.equal(result.usage.cachedInputTokens, 2000);
});

test('redirects are rejected before forwarding the request', async t => {
  const paths = [];
  const fetchImpl = await loopback(t, (request, response) => {
    paths.push(request.url);
    response.writeHead(307, { location: '/unexpected-destination' }).end();
  });
  await assert.rejects(createApiClient('openai', { apiKey: 'fixture-token', fetchImpl }).run('prefix', 'task'));
  assert.deepEqual(paths, ['/v1/responses']);
});

test('an aborted request is not retried', { timeout: 8000 }, async t => {
  let requests = 0;
  let arrived;
  const seen = new Promise(resolve => { arrived = resolve; });
  const fetchImpl = await loopback(t, () => {
    requests++;
    arrived();
  });
  const controller = new AbortController();
  const client = createApiClient('openai', { apiKey: 'fixture-token', fetchImpl });
  const result = client.run('prefix', 'task', { signal: controller.signal });
  try {
    await Promise.race([seen, result]);
    controller.abort();
    await assert.rejects(result, { name: 'AbortError' });
    assert.equal(requests, 1);
  } finally {
    controller.abort();
  }
});

test('pacing waits between requests and can be cancelled before a second call', async () => {
  const times = [];
  const fetchImpl = async () => {
    times.push(performance.now());
    return new Response(JSON.stringify(fixture));
  };
  const session = await createPrefixSession({ provider: 'openai', prefix: 'fixed', apiKey: 'fixture', fetchImpl, paceMs: 50 });
  await session.run('first');
  const controller = new AbortController();
  const cancelled = session.run('cancelled task', { signal: controller.signal });
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  assert.equal(times.length, 1);
  await session.run('second');
  assert.ok(times[1] - times[0] >= 35);
  await session.close();
});

test('a fixed-prefix session processes independent requests and closes without forwarding future tasks', async () => {
  let finishFirst;
  const fetchCalls = [];
  const fetchImpl = async (_url, { body }) => {
    fetchCalls.push(JSON.parse(body));
    if (fetchCalls.length === 1) await new Promise(resolve => { finishFirst = resolve; });
    return new Response(JSON.stringify(fixture));
  };
  const session = await createPrefixSession({ provider: 'openai', prefix: 'fixed', apiKey: 'fixture', fetchImpl });
  const first = session.run('first');
  await assert.rejects(session.run('too soon'), /one task at a time/);
  await assert.rejects(session.close(), /current task/);
  finishFirst();
  assert.equal((await first).task, 1);
  assert.equal((await session.run('second')).task, 2);
  await session.close();
  await assert.rejects(session.run('closed'), /one task at a time/);
  assert.deepEqual(fetchCalls.map(request => request.input[0].content.map(block => block.text)),
    [['fixed', 'first'], ['fixed', 'second']]);
});
