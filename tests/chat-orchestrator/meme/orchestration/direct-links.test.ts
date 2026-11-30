import { existsSync } from 'node:fs';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import type {
  VideoJob,
  VideoJobQueue
} from '../../../../src/app/video-job-queue.js';
import { createVideoJobQueue } from '../../../../src/app/video-job-queue.js';
import { text } from '../../../../src/locales/locale.js';
import { createIncomingMessage } from '../../../database/support.js';
import { FakeDatabaseClient } from '../../support/fake-database.js';
import { createOrchestrator } from '../../support/orchestrator.js';
import {
  createDeferred,
  videoProbeResult,
  writeNormalizedVideo
} from './support.js';

describe('ChatOrchestrator /meme command — direct links', () => {
  test.each([
    { photos: 1, expectedKind: 'video', audioFails: false },
    { photos: 2, expectedKind: 'gallery', audioFails: false },
    { photos: 2, expectedKind: 'gallery', audioFails: true }
  ])('sends $photos Instagram photos as $expectedKind (audio upload fails: $audioFails)', async ({
    photos,
    expectedKind,
    audioFails
  }) => {
    const audioUrl = 'https://cdn.example/soundtrack.mp4';
    const execFile = vi.fn(async (file: string, args: string[]) => {
      if (file === 'ffprobe') return videoProbeResult();
      if (file === 'nice') {
        if (photos === 1) {
          expect(args).toContain('1:a:0');
          return writeNormalizedVideo(args);
        }

        expect(args).toContain('0:a:0');
        expect(args).toContain('-vn');
        await writeFile(args.at(-1) ?? '', new Uint8Array([1, 2, 3]));
        return { stdout: '', stderr: '' };
      }

      expect(file).toBe('gallery-dl');
      expect(args).toContain('extractor.instagram.audio=merged');

      return {
        stdout: JSON.stringify([
          ...Array.from({ length: photos }, (_, index) => [
            3,
            `https://cdn.example/photo-${index}.heic?stp=dst-jpg_e35`,
            { extension: 'heic', num: index + 1, username: 'creator' }
          ]),
          [
            3,
            audioUrl,
            { extension: 'mp4', num: photos + 1, audio_url: audioUrl }
          ]
        ]),
        stderr: ''
      };
    });
    const fetch = vi.fn(async () => new Response(new Uint8Array([1, 2, 3])));
    const memeDispatcher = vi.fn().mockImplementation(async ({ media }) => {
      expect(media.kind).toBe(expectedKind);
      const deliveredPath =
        media.kind === 'video' ? media.filePath : media.audioFilePath;
      expect(existsSync(deliveredPath)).toBe(true);
      if (media.kind === 'gallery') {
        expect(media.items).toHaveLength(photos);
        expect(
          media.items.every((item: { filePath: string }) =>
            item.filePath.endsWith('.jpg')
          )
        ).toBe(true);
      }

      return {
        messageId: 608,
        createdAt: '2026-05-21T10:00:00.000Z',
        ...(audioFails
          ? { soundtrackUploadError: new Error('Upload failed') }
          : {})
      };
    });
    const db = new FakeDatabaseClient();
    const replyDispatcher = vi.fn().mockResolvedValue({
      messageId: 607,
      createdAt: '2026-05-21T10:00:00.000Z'
    });
    const deleteMessageDispatcher = vi.fn();
    const orchestrator = createOrchestrator({
      db,
      execFile,
      fetch,
      qwen: { generateReply: vi.fn() },
      replyDispatcher,
      memeDispatcher,
      deleteMessageDispatcher
    });

    await orchestrator.handleIncomingMessage(
      createIncomingMessage({
        authorizedMode: 'private_link_sender',
        chatType: 'private',
        text: 'https://www.instagram.com/p/Df8imQtqRY9/?lqvp=abc',
        entities: [],
        messageId: 42
      })
    );

    expect(memeDispatcher).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(audioUrl, expect.any(Object));
    const media = memeDispatcher.mock.calls[0]?.[0].media;
    const deliveredPath =
      media.kind === 'video' ? media.filePath : media.audioFilePath;
    expect(existsSync(deliveredPath)).toBe(false);
    expect(db.getMessageByTelegramMessageId(1, 608)).toMatchObject({
      messageId: 608
    });
    expect(deleteMessageDispatcher).toHaveBeenCalledWith({
      chatId: 1,
      messageId: 42
    });
    if (audioFails) {
      expect(replyDispatcher).toHaveBeenCalledWith({
        chatId: 1,
        replyToMessageId: 608,
        text: 'Не удалось отправить аудио к альбому.'
      });
    }
  });

  test('replies when gallery-dl reports unauthorized in a successful process response', async () => {
    const db = new FakeDatabaseClient();
    const execFile = vi.fn().mockResolvedValue({
      stdout: JSON.stringify([
        [
          -1,
          { error: 'HttpError', message: "'401 Unauthorized' for Instagram" }
        ]
      ]),
      stderr: ''
    });
    const replyDispatcher = vi.fn().mockResolvedValue({
      messageId: 608,
      createdAt: '2026-05-21T10:00:00.000Z'
    });
    const orchestrator = createOrchestrator({
      db,
      execFile,
      qwen: { generateReply: vi.fn() },
      replyDispatcher
    });

    await orchestrator.handleIncomingMessage(
      createIncomingMessage({
        authorizedMode: 'private_link_sender',
        chatType: 'private',
        text: 'https://www.instagram.com/p/Df8imQtqRY9/',
        entities: [],
        messageId: 42
      })
    );

    expect(replyDispatcher).toHaveBeenCalledWith({
      chatId: 1,
      replyToMessageId: 42,
      text: text.meme.instagramUnavailableFallback
    });
    expect(db.getSourceState('instagram')?.state).toBe('blocked');
  });

  test('lets the next Instagram post use cookies updated during a failed request', async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), 'instagram-cookie-refresh-')
    );
    const cookiesPath = path.join(directory, 'instagram-cookies.txt');
    try {
      await writeFile(cookiesPath, 'old session');
      await utimes(cookiesPath, 100, 100);
      const execFile = vi
        .fn()
        .mockImplementationOnce(async () => {
          await writeFile(cookiesPath, 'refreshed session');
          await utimes(cookiesPath, 200, 200);
          return {
            stdout: JSON.stringify([
              [
                -1,
                {
                  error: 'HttpError',
                  message: "'401 Unauthorized' for Instagram"
                }
              ]
            ]),
            stderr: ''
          };
        })
        .mockResolvedValueOnce({
          stdout: JSON.stringify([
            [3, 'https://cdn.example/photo.jpg', { extension: 'jpg' }]
          ]),
          stderr: ''
        });
      const db = new FakeDatabaseClient();
      const memeDispatcher = vi.fn().mockResolvedValue({
        messageId: 609,
        createdAt: '2026-05-21T10:00:00.000Z'
      });
      const orchestrator = createOrchestrator({
        db,
        env: { instagramCookiesPath: cookiesPath },
        execFile,
        fetch: vi.fn(async () => new Response(new Uint8Array([1, 2, 3]))),
        qwen: { generateReply: vi.fn() },
        replyDispatcher: vi.fn().mockResolvedValue({
          messageId: 608,
          createdAt: '2026-05-21T10:00:00.000Z'
        }),
        memeDispatcher
      });

      for (const messageId of [42, 43]) {
        await orchestrator.handleIncomingMessage(
          createIncomingMessage({
            authorizedMode: 'private_link_sender',
            chatType: 'private',
            text: 'https://www.instagram.com/p/Df8imQtqRY9/',
            entities: [],
            messageId
          })
        );
      }

      expect(execFile).toHaveBeenCalledTimes(2);
      expect(memeDispatcher).toHaveBeenCalledTimes(1);
      expect(db.getSourceState('instagram')?.state).not.toBe('blocked');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('expands a direct Instagram photo carousel and cleans downloaded files', async () => {
    const sourceUrl = 'https://www.instagram.com/p/DaBUYYOjNgA/';
    const dataDirectory = await mkdtemp(
      path.join(os.tmpdir(), 'direct-instagram-gallery-test-')
    );
    const cookiesPath = path.join(dataDirectory, 'instagram-cookies.txt');
    await writeFile(
      cookiesPath,
      '.instagram.com\tTRUE\t/\tTRUE\t2147483647\tsessionid\tabc123'
    );
    const videoUrl = 'https://cdn.example/carousel-video.mp4';
    const execFile = vi
      .fn()
      .mockImplementation(async (file: string, args: string[]) => {
        if (file === 'gallery-dl') {
          return {
            stdout: JSON.stringify([
              [2, { category: 'instagram' }],
              [
                3,
                'https://cdn.example/one.webp',
                {
                  extension: 'webp',
                  num: 1,
                  username: 'creator',
                  likes: 99
                }
              ],
              [
                3,
                videoUrl,
                {
                  extension: 'mp4',
                  num: 2,
                  username: 'creator',
                  likes: 99
                }
              ],
              [
                3,
                'https://cdn.example/two.webp',
                {
                  extension: 'webp',
                  num: 3,
                  username: 'creator',
                  likes: 99
                }
              ]
            ]),
            stderr: ''
          };
        }

        if (file === 'ffprobe') return videoProbeResult(8);
        if (file === 'nice') return writeNormalizedVideo(args);

        expect(file).toBe('yt-dlp');
        expect(args).toContain(videoUrl);
        const outputTemplate = args[args.indexOf('-o') + 1] ?? '';
        await writeFile(
          path.join(path.dirname(outputTemplate), 'carousel-video.mp4'),
          new Uint8Array([1, 2, 3, 4])
        );
        return { stdout: '', stderr: '' };
      });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-length': '3' }
      })
    );
    let dispatchedPaths: string[] = [];
    const memeDispatcher = vi.fn().mockImplementation((input) => {
      dispatchedPaths = input.media.items.map(
        (item: { filePath: string }) => item.filePath
      );

      return Promise.resolve({
        messageId: 609,
        createdAt: '2026-05-21T10:00:00.000Z'
      });
    });
    const deleteMessageDispatcher = vi.fn().mockResolvedValue(undefined);
    const videoJobQueue: VideoJobQueue = {
      async enqueue<T>(job: VideoJob<T>): Promise<T> {
        return job.run();
      }
    };
    const enqueue = vi.spyOn(videoJobQueue, 'enqueue');
    const orchestrator = createOrchestrator({
      db: new FakeDatabaseClient(),
      execFile,
      fetch: fetchMock,
      env: { sqlitePath: path.join(dataDirectory, 'bot.sqlite') },
      qwen: { generateReply: vi.fn() },
      replyDispatcher: vi.fn(),
      memeDispatcher,
      deleteMessageDispatcher,
      videoJobQueue,
      now: () => '2026-05-21T10:00:00.000Z'
    });

    await orchestrator.handleIncomingMessage(
      createIncomingMessage({
        authorizedMode: 'private_link_sender',
        chatType: 'private',
        text: `${sourceUrl}?igsh=abc`,
        entities: [],
        messageId: 42
      })
    );

    expect(execFile).toHaveBeenCalledWith(
      'gallery-dl',
      expect.arrayContaining(['--cookies', cookiesPath, sourceUrl]),
      expect.any(Object)
    );
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: 1,
        source: 'instagram',
        triggerMessageId: 42
      })
    );
    expect(memeDispatcher).toHaveBeenCalledWith(
      expect.objectContaining({
        reply: false,
        caption: `inst: creator · likes: <a href="${sourceUrl}">99</a>`,
        media: {
          kind: 'gallery',
          items: [
            expect.objectContaining({
              filePath: expect.stringContaining('.webp')
            }),
            expect.objectContaining({
              kind: 'video',
              filePath: expect.stringContaining('normalized.mp4'),
              durationSeconds: 8,
              width: 720,
              height: 1280
            }),
            expect.objectContaining({
              filePath: expect.stringContaining('.webp')
            })
          ]
        }
      })
    );
    expect(deleteMessageDispatcher).toHaveBeenCalledWith({
      chatId: 1,
      messageId: 42
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(dispatchedPaths).toHaveLength(3);
    expect(dispatchedPaths.every((filePath) => !existsSync(filePath))).toBe(
      true
    );
  });

  test('expands a direct Instagram Reel link for private link-only users without saving meme history', async () => {
    let dispatchedFilePath = '';
    const dataDirectory = await mkdtemp(
      path.join(os.tmpdir(), 'direct-instagram-reel-test-')
    );
    await writeFile(
      path.join(dataDirectory, 'instagram-cookies.txt'),
      '.instagram.com\tTRUE\t/\tTRUE\t2147483647\tsessionid\tabc123'
    );
    const db = new FakeDatabaseClient();
    const execFile = vi
      .fn()
      .mockImplementation(
        async (
          file: string,
          args: string[],
          options?: { cwd?: string | undefined; maxBuffer?: number | undefined }
        ) => {
          if (file === 'yt-dlp' && args.includes('--dump-single-json')) {
            expect(args).toContain(
              'https://www.instagram.com/reel/DYKAmhRu8g-/'
            );

            return {
              stdout: JSON.stringify({
                id: 'DYKAmhRu8g-',
                title: 'Video by bookstasyaa',
                description: 'ОСТАЛОСЬ 3 ДНЯ',
                channel: 'bookstasyaa',
                like_count: 3478,
                duration: 6.8,
                webpage_url: 'https://www.instagram.com/reels/DYKAmhRu8g-/'
              }),
              stderr: ''
            };
          }

          if (file === 'ffprobe') return videoProbeResult();

          if (file === 'nice') return writeNormalizedVideo(args);

          expect(file).toBe('yt-dlp');
          const outputIndex = args.indexOf('-o');
          const outputTemplate = args[outputIndex + 1] ?? '';
          const tempDirectory = path.dirname(outputTemplate);
          await writeFile(
            path.join(tempDirectory, 'DYKAmhRu8g-.mp4'),
            new Uint8Array([1, 2, 3, 4])
          );

          expect(options?.cwd).toBe(tempDirectory);
          expect(args).toContain(
            'bestvideo[protocol=m3u8_native][ext=mp4]+bestaudio[ext=m4a]/bestvideo[protocol^=m3u8][ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4][vcodec^=avc1][acodec^=mp4a]/best[ext=mp4]/bestvideo[ext=mp4]+bestaudio[ext=m4a]/best'
          );
          expect(args).toContain('https://www.instagram.com/reel/DYKAmhRu8g-/');
          return { stdout: '', stderr: '' };
        }
      );
    const memeDispatcher = vi.fn().mockImplementation((input) => {
      dispatchedFilePath = input.media.filePath;

      return Promise.resolve({
        messageId: 610,
        createdAt: '2026-05-21T10:00:00.000Z',
        mediaSnapshot: {
          messageId: 610,
          mediaKind: 'video',
          fileId: 'telegram-instagram-video',
          fileUniqueId: 'telegram-instagram-video-unique',
          mimeType: 'video/mp4',
          fileSize: 4,
          durationSeconds: 6.8,
          caption:
            'inst: bookstasyaa · likes: <a href="https://www.instagram.com/reel/DYKAmhRu8g-/">3478</a>'
        }
      });
    });
    const deleteMessageDispatcher = vi.fn().mockResolvedValue(undefined);
    const orchestrator = createOrchestrator({
      db,
      execFile,
      env: {
        sqlitePath: path.join(dataDirectory, 'bot.sqlite')
      },
      qwen: {
        generateReply: vi.fn()
      },
      replyDispatcher: vi.fn(),
      memeDispatcher,
      deleteMessageDispatcher,
      now: () => '2026-05-21T10:00:00.000Z'
    });

    await orchestrator.handleIncomingMessage(
      createIncomingMessage({
        authorizedMode: 'private_link_sender',
        chatType: 'private',
        text: 'https://www.instagram.com/reel/DYKAmhRu8g-/?igsh=abc',
        entities: [],
        messageId: 43
      })
    );

    expect(memeDispatcher).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: 1,
        replyToMessageId: null,
        reply: false,
        caption:
          'inst: bookstasyaa · likes: <a href="https://www.instagram.com/reel/DYKAmhRu8g-/">3478</a>',
        media: expect.objectContaining({
          kind: 'video',
          filePath: expect.stringContaining('normalized.mp4')
        })
      })
    );
    expect(deleteMessageDispatcher).toHaveBeenCalledWith({
      chatId: 1,
      messageId: 43
    });
    expect(db.savedMemePosts).toEqual([]);
    expect(db.getMessageByTelegramMessageId(1, 610)).toMatchObject({
      text: 'inst: bookstasyaa · likes: <a href="https://www.instagram.com/reel/DYKAmhRu8g-/">3478</a>',
      replyToMessageId: null,
      mediaSnapshot: expect.objectContaining({
        mediaKind: 'video',
        caption:
          'inst: bookstasyaa · likes: <a href="https://www.instagram.com/reel/DYKAmhRu8g-/">3478</a>'
      })
    });
    expect(existsSync(dispatchedFilePath)).toBe(false);
  });

  test('expands a direct YouTube Short link like Reels without saving meme history', async () => {
    let dispatchedFilePath = '';
    const dataDirectory = await mkdtemp(
      path.join(os.tmpdir(), 'direct-youtube-short-test-')
    );
    await writeFile(
      path.join(dataDirectory, 'youtube-cookies.txt'),
      '.youtube.com\tTRUE\t/\tTRUE\t2147483647\tVISITOR_INFO1_LIVE\tabc123'
    );
    const db = new FakeDatabaseClient();
    const execFile = vi
      .fn()
      .mockImplementation(
        async (
          file: string,
          args: string[],
          options?: { cwd?: string | undefined; maxBuffer?: number | undefined }
        ) => {
          if (file === 'yt-dlp' && args.includes('--dump-single-json')) {
            expect(args).toContain('--js-runtimes');
            expect(args).toContain('node');
            expect(args).toContain(
              'https://www.youtube.com/shorts/5sMdQW_YYOo'
            );

            return {
              stdout: JSON.stringify({
                id: '5sMdQW_YYOo',
                title: 'Short title',
                channel: 'cartaxi',
                like_count: 444,
                duration: 11,
                webpage_url: 'https://www.youtube.com/watch?v=5sMdQW_YYOo'
              }),
              stderr: ''
            };
          }

          if (file === 'ffprobe') return videoProbeResult();

          if (file === 'nice') return writeNormalizedVideo(args);

          expect(file).toBe('yt-dlp');
          expect(args).toContain('--js-runtimes');
          expect(args).toContain('node');
          const outputIndex = args.indexOf('-o');
          const outputTemplate = args[outputIndex + 1] ?? '';
          const tempDirectory = path.dirname(outputTemplate);
          await writeFile(
            path.join(tempDirectory, '5sMdQW_YYOo.mp4'),
            new Uint8Array([1, 2, 3, 4])
          );

          expect(options?.cwd).toBe(tempDirectory);
          expect(args).toContain(
            'bv*[ext=mp4][vcodec^=avc1][height<=854]+ba[ext=m4a]/b[ext=mp4][vcodec^=avc1][height<=854]/b[ext=mp4][height<=854]/b[ext=mp4]'
          );
          expect(args).toContain('-S');
          expect(args).toContain('vcodec:h264,res,ext:mp4:m4a');
          expect(args).toContain('https://www.youtube.com/shorts/5sMdQW_YYOo');
          return { stdout: '', stderr: '' };
        }
      );
    const memeDispatcher = vi.fn().mockImplementation((input) => {
      dispatchedFilePath = input.media.filePath;

      return Promise.resolve({
        messageId: 611,
        createdAt: '2026-05-21T10:00:00.000Z',
        mediaSnapshot: {
          messageId: 611,
          mediaKind: 'video',
          fileId: 'telegram-youtube-video',
          fileUniqueId: 'telegram-youtube-video-unique',
          mimeType: 'video/mp4',
          fileSize: 4,
          durationSeconds: 11,
          caption:
            'yt: cartaxi · likes: <a href="https://www.youtube.com/shorts/5sMdQW_YYOo">444</a>'
        }
      });
    });
    const deleteMessageDispatcher = vi.fn().mockResolvedValue(undefined);
    const orchestrator = createOrchestrator({
      db,
      execFile,
      env: {
        sqlitePath: path.join(dataDirectory, 'bot.sqlite')
      },
      qwen: {
        generateReply: vi.fn()
      },
      replyDispatcher: vi.fn(),
      memeDispatcher,
      deleteMessageDispatcher,
      now: () => '2026-05-21T10:00:00.000Z'
    });

    await orchestrator.handleIncomingMessage(
      createIncomingMessage({
        authorizedMode: 'private_link_sender',
        chatType: 'private',
        text: 'https://youtu.be/5sMdQW_YYOo',
        entities: [],
        messageId: 44
      })
    );

    expect(memeDispatcher).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: 1,
        replyToMessageId: null,
        reply: false,
        caption:
          'yt: cartaxi · likes: <a href="https://www.youtube.com/shorts/5sMdQW_YYOo">444</a>',
        media: expect.objectContaining({
          kind: 'video',
          filePath: expect.stringContaining('normalized.mp4')
        })
      })
    );
    expect(deleteMessageDispatcher).toHaveBeenCalledWith({
      chatId: 1,
      messageId: 44
    });
    expect(db.savedMemePosts).toEqual([]);
    expect(db.getMessageByTelegramMessageId(1, 611)).toMatchObject({
      text: 'yt: cartaxi · likes: <a href="https://www.youtube.com/shorts/5sMdQW_YYOo">444</a>',
      replyToMessageId: null,
      mediaSnapshot: expect.objectContaining({
        mediaKind: 'video',
        caption:
          'yt: cartaxi · likes: <a href="https://www.youtube.com/shorts/5sMdQW_YYOo">444</a>'
      })
    });
    expect(existsSync(dispatchedFilePath)).toBe(false);
  });

  test('expands a direct TikTok link in a group and credits its sender', async () => {
    const sourceUrl =
      'https://www.tiktok.com/@creator/video/7512345678901234567';
    const execFile = vi
      .fn()
      .mockImplementation(async (file: string, args: string[]) => {
        if (file === 'yt-dlp' && args.includes('--dump-single-json')) {
          return {
            stdout: JSON.stringify({
              uploader: 'creator',
              like_count: 321,
              duration: 9
            }),
            stderr: ''
          };
        }

        if (file === 'ffprobe') return videoProbeResult(9);
        if (file === 'nice') return writeNormalizedVideo(args);

        const outputTemplate = args[args.indexOf('-o') + 1] ?? '';
        await writeFile(
          path.join(path.dirname(outputTemplate), 'tiktok.mp4'),
          new Uint8Array([1, 2, 3, 4])
        );
        return { stdout: '', stderr: '' };
      });
    const memeDispatcher = vi.fn().mockResolvedValue({
      messageId: 612,
      createdAt: '2026-05-21T10:00:00.000Z'
    });
    const deleteMessageDispatcher = vi.fn().mockResolvedValue(undefined);
    const orchestrator = createOrchestrator({
      db: new FakeDatabaseClient(),
      execFile,
      qwen: { generateReply: vi.fn() },
      replyDispatcher: vi.fn(),
      memeDispatcher,
      deleteMessageDispatcher,
      now: () => '2026-05-21T10:00:00.000Z'
    });

    await orchestrator.handleIncomingMessage(
      createIncomingMessage({
        chatType: 'group',
        text: sourceUrl,
        entities: [],
        messageId: 45,
        fromUsername: 'tg_nick',
        fromDisplayName: 'Tom'
      })
    );

    expect(memeDispatcher).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: 1,
        reply: false,
        caption: `tt: creator · likes: <a href="${sourceUrl}">321</a> · <a href="https://t.me/tg_nick">@tg_nick</a>`,
        media: expect.objectContaining({ kind: 'video' })
      })
    );
    expect(deleteMessageDispatcher).toHaveBeenCalledWith({
      chatId: 1,
      messageId: 45
    });
  });

  test('expands a TikTok Photo Mode post without downloading its soundtrack', async () => {
    const sourceUrl =
      'https://www.tiktok.com/@creator/photo/7579672560401452311';
    const metadata = {
      author: { uniqueId: 'creator' },
      stats: { diggCount: 62000 }
    };
    const execFile = vi.fn().mockResolvedValue({
      stdout: JSON.stringify([
        [2, { category: 'tiktok' }],
        [
          3,
          'https://cdn.example/one.jpeg',
          { ...metadata, extension: 'jpeg', num: 1 }
        ],
        [
          3,
          'https://cdn.example/two.jpeg',
          { ...metadata, extension: 'jpeg', num: 2 }
        ],
        [
          3,
          'https://cdn.example/sound.mp3',
          { ...metadata, extension: 'mp3', num: 0 }
        ]
      ]),
      stderr: ''
    });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-length': '3' }
      })
    );
    const memeDispatcher = vi.fn().mockResolvedValue({
      messageId: 613,
      createdAt: '2026-05-21T10:00:00.000Z'
    });
    const deleteMessageDispatcher = vi.fn().mockResolvedValue(undefined);
    const orchestrator = createOrchestrator({
      db: new FakeDatabaseClient(),
      execFile,
      fetch: fetchMock,
      qwen: { generateReply: vi.fn() },
      replyDispatcher: vi.fn(),
      memeDispatcher,
      deleteMessageDispatcher,
      now: () => '2026-05-21T10:00:00.000Z'
    });

    await orchestrator.handleIncomingMessage(
      createIncomingMessage({
        chatType: 'group',
        text: sourceUrl,
        entities: [],
        messageId: 46,
        fromUsername: 'tg_nick',
        fromDisplayName: 'Tom'
      })
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(memeDispatcher).toHaveBeenCalledWith(
      expect.objectContaining({
        reply: false,
        caption: `tt: creator · likes: <a href="${sourceUrl}">62000</a> · <a href="https://t.me/tg_nick">@tg_nick</a>`,
        media: expect.objectContaining({
          kind: 'gallery',
          items: expect.arrayContaining([
            expect.objectContaining({
              filePath: expect.stringContaining('.jpeg')
            })
          ])
        })
      })
    );
    expect(deleteMessageDispatcher).toHaveBeenCalledWith({
      chatId: 1,
      messageId: 46
    });
  });

  test('sends a queue notice when a second direct video job waits behind the first in the same chat', async () => {
    const firstUpload = createDeferred<void>();
    const dataDirectory = await mkdtemp(
      path.join(os.tmpdir(), 'queued-instagram-reel-test-')
    );
    await writeFile(
      path.join(dataDirectory, 'instagram-cookies.txt'),
      '.instagram.com\tTRUE\t/\tTRUE\t2147483647\tsessionid\tabc123'
    );
    const db = new FakeDatabaseClient();
    const execFile = vi.fn().mockImplementation(
      async (
        file: string,
        args: string[],
        options?: {
          cwd?: string | undefined;
          maxBuffer?: number | undefined;
          timeoutMs?: number | undefined;
        }
      ) => {
        if (file === 'yt-dlp' && args.includes('--dump-single-json')) {
          return {
            stdout: JSON.stringify({
              id: 'DYKAmhRu8g-',
              title: 'Video by bookstasyaa',
              channel: 'bookstasyaa',
              like_count: 3478,
              duration: 6.8
            }),
            stderr: ''
          };
        }

        if (file === 'ffprobe') return videoProbeResult();
        if (file === 'nice') return writeNormalizedVideo(args);

        expect(file).toBe('yt-dlp');
        const outputTemplate = args[args.indexOf('-o') + 1] ?? '';
        const tempDirectory = path.dirname(outputTemplate);
        await writeFile(
          path.join(tempDirectory, 'DYKAmhRu8g-.mp4'),
          new Uint8Array([1, 2, 3, 4])
        );
        expect(options?.cwd).toBe(tempDirectory);
        return { stdout: '', stderr: '' };
      }
    );
    const replyDispatcher = vi.fn().mockResolvedValue({
      messageId: 700,
      createdAt: '2026-05-21T10:00:01.000Z'
    });
    const memeDispatcher = vi
      .fn()
      .mockImplementationOnce(async () => {
        await firstUpload.promise;
        return { messageId: 610, createdAt: '2026-05-21T10:00:00.000Z' };
      })
      .mockResolvedValueOnce({
        messageId: 611,
        createdAt: '2026-05-21T10:00:02.000Z'
      });
    const orchestrator = createOrchestrator({
      db,
      execFile,
      env: {
        sqlitePath: path.join(dataDirectory, 'bot.sqlite')
      },
      qwen: {
        generateReply: vi.fn()
      },
      replyDispatcher,
      memeDispatcher,
      videoJobQueue: createVideoJobQueue({
        maxConcurrentJobs: 1,
        maxConcurrentJobsPerChat: 1
      }),
      now: () => '2026-05-21T10:00:00.000Z'
    });

    const firstJob = orchestrator.handleIncomingMessage(
      createIncomingMessage({
        authorizedMode: 'private_link_sender',
        chatType: 'private',
        text: 'https://www.instagram.com/reel/DYKAmhRu8g-/?igsh=abc',
        entities: [],
        messageId: 43
      })
    );

    await vi.waitFor(() => {
      expect(memeDispatcher).toHaveBeenCalledTimes(1);
    });

    const secondJob = orchestrator.handleIncomingMessage(
      createIncomingMessage({
        authorizedMode: 'private_link_sender',
        chatType: 'private',
        text: 'https://www.instagram.com/reel/DYKAmhRu8g-/?igsh=def',
        entities: [],
        messageId: 44
      })
    );

    await vi.waitFor(() => {
      expect(replyDispatcher).toHaveBeenCalledWith({
        chatId: 1,
        replyToMessageId: 44,
        text: text.meme.videoQueuedFallback
      });
    });

    firstUpload.resolve();
    await firstJob;
    await secondJob;

    expect(memeDispatcher).toHaveBeenCalledTimes(2);
  });
});
