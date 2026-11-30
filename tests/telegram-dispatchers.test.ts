import { describe, expect, test, vi } from 'vitest';

import { createTelegramDispatchers } from '../src/app/telegram-dispatchers.js';

describe('createTelegramDispatchers', () => {
  test.each([
    false,
    true
  ])('keeps the album result when soundtrack upload fails: %s', async (audioFails) => {
    const sendMediaGroup = vi
      .fn()
      .mockResolvedValue([{ message_id: 55, date: 1_747_000_000 }]);
    const sendAudio = vi.fn().mockResolvedValue({
      message_id: 57,
      date: 1_747_000_001
    });
    const uploadError = new Error('Telegram audio upload interrupted');
    if (audioFails) sendAudio.mockRejectedValueOnce(uploadError);

    const api = {
      sendMessage: vi.fn(),
      editMessageText: vi.fn(),
      sendVoice: vi.fn(),
      sendPhoto: vi.fn(),
      sendVideo: vi.fn(),
      sendAnimation: vi.fn(),
      sendMediaGroup,
      sendAudio,
      deleteMessage: vi.fn(),
      sendChatAction: vi.fn()
    };
    const dispatchers = createTelegramDispatchers(api);

    const result = await dispatchers.memeDispatcher({
      chatId: 1,
      caption: 'album caption',
      media: {
        kind: 'gallery',
        items: [{ filePath: '/tmp/1.jpg' }, { filePath: '/tmp/2.jpg' }],
        audioFilePath: '/tmp/soundtrack.m4a'
      }
    });

    expect(sendMediaGroup).toHaveBeenCalledBefore(sendAudio);
    expect(sendMediaGroup.mock.calls[0]?.[1]).toEqual([
      expect.objectContaining({ type: 'photo' }),
      expect.objectContaining({ type: 'photo' })
    ]);
    expect(sendAudio).toHaveBeenCalledWith(1, expect.anything(), {
      reply_parameters: { message_id: 55 }
    });
    expect(result.messageId).toBe(55);
    if (audioFails)
      expect(result).toHaveProperty('soundtrackUploadError', uploadError);
  });

  test('sends GIF files as animations with caption, spoiler and reply', async () => {
    const sendAnimation = vi.fn().mockResolvedValue({
      message_id: 55,
      date: 1_747_000_000,
      animation: {
        file_id: 'animation-file',
        mime_type: 'video/mp4',
        duration: 3
      }
    });
    const sendPhoto = vi.fn();
    const dispatchers = createTelegramDispatchers({
      sendMessage: vi.fn(),
      editMessageText: vi.fn(),
      sendVoice: vi.fn(),
      sendPhoto,
      sendAudio: vi.fn(),
      sendVideo: vi.fn(),
      sendAnimation,
      sendMediaGroup: vi.fn(),
      deleteMessage: vi.fn(),
      sendChatAction: vi.fn()
    });
    const sent = await dispatchers.memeDispatcher({
      chatId: 1,
      replyToMessageId: 10,
      caption: 'GIF caption',
      hasSpoiler: true,
      media: { kind: 'animation', filePath: '/tmp/original.gif' }
    });
    expect(sendAnimation).toHaveBeenCalledWith(
      1,
      expect.anything(),
      expect.objectContaining({
        caption: 'GIF caption',
        parse_mode: 'HTML',
        has_spoiler: true,
        reply_parameters: { message_id: 10 }
      })
    );
    expect(sendPhoto).not.toHaveBeenCalled();
    expect(sent).toMatchObject({
      messageId: 55,
      mediaSnapshot: { fileId: 'animation-file', durationSeconds: 3 }
    });
  });

  test('splits large galleries into Telegram-sized albums', async () => {
    const sendMediaGroup = vi
      .fn()
      .mockResolvedValueOnce(
        Array.from({ length: 9 }, (_, index) => ({
          message_id: index + 100,
          date: 1_747_000_000,
          photo: [
            { file_id: `photo-${index}`, file_unique_id: `unique-${index}` }
          ]
        }))
      )
      .mockResolvedValueOnce([
        {
          message_id: 199,
          date: 1_747_000_001,
          photo: [{ file_id: 'photo-9', file_unique_id: 'unique-9' }]
        },
        {
          message_id: 200,
          date: 1_747_000_001,
          photo: [{ file_id: 'photo-10', file_unique_id: 'unique-10' }]
        }
      ]);
    const dispatchers = createTelegramDispatchers({
      sendMessage: vi.fn(),
      editMessageText: vi.fn(),
      sendVoice: vi.fn(),
      sendPhoto: vi.fn(),
      sendVideo: vi.fn(),
      sendAnimation: vi.fn(),
      sendMediaGroup,
      sendAudio: vi.fn(),
      deleteMessage: vi.fn(),
      sendChatAction: vi.fn()
    });

    const result = await dispatchers.memeDispatcher({
      chatId: 1,
      replyToMessageId: 10,
      reply: true,
      caption: 'album caption',
      media: {
        kind: 'gallery',
        items: Array.from({ length: 11 }, (_, index) => ({
          filePath: `/tmp/${index}.jpg`,
          hasSpoiler: true
        }))
      }
    });

    expect(sendMediaGroup).toHaveBeenCalledTimes(2);
    expect(sendMediaGroup).toHaveBeenNthCalledWith(
      1,
      1,
      expect.arrayContaining([
        expect.objectContaining({
          caption: 'album caption',
          parse_mode: 'HTML',
          has_spoiler: true
        })
      ]),
      {
        reply_parameters: {
          message_id: 10
        }
      }
    );
    expect(sendMediaGroup.mock.calls[0]?.[1]).toHaveLength(9);
    expect(sendMediaGroup.mock.calls[1]?.[1]).toHaveLength(2);
    expect(sendMediaGroup.mock.calls[1]?.[1]?.[0]).toEqual(
      expect.objectContaining({
        type: 'photo',
        has_spoiler: true
      })
    );
    expect(sendMediaGroup.mock.calls[1]?.[1]?.[0]).not.toHaveProperty(
      'caption'
    );
    expect(result).toMatchObject({
      messageId: 100
    });
  });
});
