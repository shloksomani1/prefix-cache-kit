const { createInterface } = require('node:readline');
const { appendFileSync } = require('node:fs');

const trace = process.env.TEST_CODEX_TRACE;
const outcome = process.env.TEST_CODEX_OUTCOME;
let currentTurn;
let count = 0;
const emit = data => process.stdout.write(JSON.stringify(data) + '\n');

createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  appendFileSync(trace, JSON.stringify({ method, params }) + '\n');
  const reply = result => emit({ id, result });
  const reject = message => emit({ id, error: { code: -32600, message } });
  switch (method) {
    case 'initialize':
      reply({});
      break;
    case 'initialized':
      break;
    case 'account/read':
      reply({ account: { type: outcome === 'api-key' ? 'apiKey' : 'chatgpt' } });
      break;
    case 'thread/start':
      if (!params.environments.length && params.historyMode === 'paginated' && params.sandbox === 'read-only') {
        reply({ model: params.model, thread: { id: 'tool-owned' } });
      } else reject('Incorrect thread settings');
      break;
    case 'turn/start': {
      if (currentTurn) {
        reject('Old conversation still present');
        break;
      }
      currentTurn = `turn-${++count}`;
      reply({ turn: { id: currentTurn } });
      if (outcome === 'wait-for-interrupt') break;
      const info = { threadId: 'tool-owned', turnId: currentTurn };
      const prompt = params.input[0].text;
      const benchmark = prompt.startsWith('Catalog revision ');
      const output = benchmark ? (prompt.includes('code for MANGO-28?') ? 'RED-FRUIT-17' : 'BLUE-CACHE-41') : `ANSWER ${count}`;
      const warm = outcome === 'miss-first-replay' ? count > 2 : count > 1;
      emit({ method: 'item/completed', params: {
        ...info, item: { type: 'agentMessage', phase: 'commentary', text: 'intermediate' },
      } });
      emit({ method: 'item/completed', params: {
        ...info, item: { type: 'agentMessage', phase: 'final_answer', text: output },
      } });
      emit({ method: 'thread/tokenUsage/updated', params: {
        ...info, tokenUsage: { total: { inputTokens: 12000, cachedInputTokens: warm ? 11000 : 0, outputTokens: 6 } },
      } });
      emit({ method: 'thread/tokenUsage/updated', params: {
        ...info, threadId: 'another-thread', tokenUsage: { total: { inputTokens: 1, cachedInputTokens: 1, outputTokens: 1 } },
      } });
      emit({ method: 'turn/completed', params: { threadId: 'tool-owned', turn: {
        id: currentTurn,
        status: outcome === 'fail-second' && count === 2 ? 'failed' : 'completed',
      } } });
      break;
    }
    case 'turn/interrupt':
      if (params.threadId !== 'tool-owned' || params.turnId !== currentTurn) reject('Incorrect interrupt');
      else {
        reply({});
        emit({ method: 'turn/completed', params: { threadId: 'tool-owned', turn: { id: currentTurn, status: 'interrupted' } } });
      }
      break;
    case 'thread/revert':
      if (params.threadId !== 'tool-owned' || params.beforeTurnId !== currentTurn) reject('Incorrect revert');
      else {
        currentTurn = undefined;
        reply({});
      }
      break;
    case 'thread/archive':
      if (params.threadId === 'tool-owned') reply({});
      else reject('Incorrect archive');
      break;
    default:
      reject('Unexpected method');
  }
});
