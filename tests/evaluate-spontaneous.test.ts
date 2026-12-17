import { expect, test, vi } from 'vitest';

import { evaluateFixture } from '../scripts/evaluate-intents/runner.js';
import { getEvalStatus } from '../scripts/evaluate-intents/scoring.js';
import { createFixture } from '../scripts/intent-eval-fixtures/factory.js';
import { OpenAiCompatibleLlmClient } from '../src/llm/openai-compatible-client/index.js';
import { createClientConfig } from './openai-compatible-client/support.js';

test.each([
  ['{"text":"кот варит сервер"}', 'passed', 'кот варит сервер'],
  ['malformed', 'failed', ''],
  ['{"action":"skip"}', 'failed', '']
])('eval requires a valid edited line: %s', async (content, status, response) => {
  const fixture = {
    ...createFixture({
      id: 'test-adaptation',
      intent: 'answer',
      targetDisplayName: 'Алиса',
      rows: [],
      triggerText: 'серьёзный разговор',
      rubric: { mustIncludeAny: [], mustNotIncludeAny: [] }
    }),
    intent: 'spontaneous' as const,
    spontaneousDraft: 'кот варит сервер'
  };
  const create = vi
    .fn()
    .mockResolvedValue({ choices: [{ message: { content } }] });
  const llm = new OpenAiCompatibleLlmClient(createClientConfig(), {
    chat: { completions: { create } }
  } as never);
  const result = await evaluateFixture(llm, fixture);
  expect(getEvalStatus(result)).toBe(status);
  expect(result.response).toBe(response);
  expect(result.spontaneous?.llmCalls).toBe(1);
  expect(create).toHaveBeenCalledTimes(1);
});
