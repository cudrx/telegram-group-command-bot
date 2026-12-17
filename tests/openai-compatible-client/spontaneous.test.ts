import { expect, test, vi } from 'vitest';

import { OpenAiCompatibleLlmClient } from '../../src/llm/openai-compatible-client/index.js';
import { createClientConfig, createReplyInput } from './support.js';

function setup(content: string) {
  const create = vi
    .fn()
    .mockResolvedValue({ choices: [{ message: { content } }] });
  const llm = new OpenAiCompatibleLlmClient(createClientConfig(), {
    chat: { completions: { create } }
  } as never);
  const trigger = createReplyInput().replyContext.triggerMessage;
  if (!trigger) throw new Error('Missing trigger fixture');

  const input = {
    assistantInstructions: 'Assistant instructions',
    draft: 'сервер ушёл за пельменями',
    currentDateTime: 'now',
    messages: [trigger]
  };

  return { llm, create, input };
}

test('adapts draft and real context in exactly one JSON request', async () => {
  const { llm, create, input } = setup('{"text":" сервер опять варит прод "}');
  const result = await llm.generateSpontaneous(input);
  expect(result.text).toBe('сервер опять варит прод');
  expect(result.attemptCount).toBe(1);
  expect(create).toHaveBeenCalledTimes(1);
  const request = create.mock.calls[0]?.[0];
  const contract = request.messages[0].content.split('OUTPUT_CONTRACT:\n')[1];
  expect(JSON.parse(contract).required).toEqual(['text']);
  expect(request.messages[1].content).toContain(input.draft);
  expect(request.messages[1].content).toContain('/decide кто прав');
  expect(
    request.messages.map((message: { role: string }) => message.role)
  ).toEqual(['system', 'user']);
  expect(request.response_format).toEqual({ type: 'json_object' });
});

test.each([
  '{"action":"skip"}',
  '{"action":"send","text":"старый формат"}',
  'plain unvalidated output',
  '{"text":" "}',
  JSON.stringify({ text: 'a'.repeat(401) }),
  '{"text":"hello","extra":true}',
  ''
])('rejects invalid output without repair calls: %s', async (content) => {
  const { llm, create, input } = setup(content);
  expect((await llm.generateSpontaneous(input)).text).toBeNull();
  expect(create).toHaveBeenCalledTimes(1);
});

test('does not retry provider errors even when normal replies allow retries', async () => {
  const { llm, create, input } = setup('');
  create.mockRejectedValue(
    Object.assign(new Error('rate limited'), { status: 429 })
  );
  await expect(llm.generateSpontaneous(input)).rejects.toThrow('rate limited');
  expect(create).toHaveBeenCalledTimes(1);
});
