import { InputFile } from 'grammy';
import type { InputMediaPhoto, InputMediaVideo } from 'grammy/types';
import type { MediaMessageSnapshot } from '../domain/models.js';
import type {
  DeleteMessageDispatcher,
  EditMessageTextDispatcher,
  MemeDispatcher,
  ReplyDispatcher,
  SentBotMessage,
  VoiceDispatcher
} from './chat-orchestrator/types.js';
import type { TelegramChatAction } from './typing-indicator.js';

type TelegramSentMessage = {
  message_id: number;
  date: number;
  photo?: Array<{
    file_id: string;
    file_unique_id?: string;
    file_size?: number;
  }>;
  animation?: TelegramSentMessage['video'];
  video?: {
    file_id: string;
    file_unique_id?: string;
    mime_type?: string;
    file_size?: number;
    duration?: number;
  };
};

type TelegramApi = {
  sendMessage(
    chatId: number,
    text: string,
    options?: Record<string, unknown>
  ): Promise<TelegramSentMessage>;
  editMessageText(
    chatId: number,
    messageId: number,
    text: string,
    options?: Record<string, unknown>
  ): Promise<TelegramSentMessage | true>;
  sendVoice(
    chatId: number,
    file: InputFile,
    options?: Record<string, unknown>
  ): Promise<TelegramSentMessage>;
  sendAudio(
    chatId: number,
    file: InputFile,
    options?: Record<string, unknown>
  ): Promise<TelegramSentMessage>;
  sendPhoto(
    chatId: number,
    file: InputFile,
    options?: Record<string, unknown>
  ): Promise<TelegramSentMessage>;
  sendAnimation(
    chatId: number,
    file: InputFile,
    options?: Record<string, unknown>
  ): Promise<TelegramSentMessage>;
  sendVideo(
    chatId: number,
    file: InputFile,
    options?: Record<string, unknown>
  ): Promise<TelegramSentMessage>;
  sendMediaGroup(
    chatId: number,
    media: ReadonlyArray<InputMediaPhoto | InputMediaVideo>,
    options?: Record<string, unknown>
  ): Promise<TelegramSentMessage[]>;
  deleteMessage(chatId: number, messageId: number): Promise<unknown>;
  sendChatAction(chatId: number, action: TelegramChatAction): Promise<unknown>;
};

export type TelegramDispatchers = {
  replyDispatcher: ReplyDispatcher;
  voiceDispatcher: VoiceDispatcher;
  memeDispatcher: MemeDispatcher;
  editMessageTextDispatcher: EditMessageTextDispatcher;
  deleteMessageDispatcher: DeleteMessageDispatcher;
  sendChatAction: (chatId: number, action: TelegramChatAction) => Promise<void>;
  sendHtmlMessage: (input: {
    chatId: number;
    text: string;
  }) => Promise<SentBotMessage>;
};

export function createTelegramDispatchers(
  api: TelegramApi
): TelegramDispatchers {
  const sendHtmlMessage = async (input: {
    chatId: number;
    text: string;
  }): Promise<SentBotMessage> => {
    const sent = await api.sendMessage(input.chatId, input.text, {
      parse_mode: 'HTML'
    });

    return toSentBotMessage(sent);
  };
  const memeDispatcher: MemeDispatcher = async ({
    chatId,
    replyToMessageId,
    reply,
    caption,
    hasSpoiler,
    media
  }) => {
    const replyParameters = createReplyParameters({
      replyToMessageId,
      reply
    });
    const linkPreviewOptions = {
      link_preview_options: {
        is_disabled: true
      }
    };

    if (media.kind === 'gallery') {
      const sentBatches = await sendTelegramGalleryMedia({
        api,
        chatId,
        items: media.items,
        caption,
        replyParameters
      });
      const firstSent = sentBatches[0]?.[0];
      let soundtrackFailure: { soundtrackUploadError: unknown } | undefined;
      if (media.audioFilePath && firstSent) {
        try {
          await api.sendAudio(chatId, new InputFile(media.audioFilePath), {
            reply_parameters: { message_id: firstSent.message_id }
          });
        } catch (error) {
          soundtrackFailure = { soundtrackUploadError: error };
        }
      }

      const firstItem = media.items[0];
      const mediaSnapshot = firstSent
        ? firstItem?.kind === 'video'
          ? toSentVideoSnapshot(firstSent, caption)
          : toSentPhotoSnapshot(firstSent, caption)
        : null;

      return {
        ...toSentBotMessage(firstSent ?? { message_id: 0, date: 0 }),
        ...(mediaSnapshot ? { mediaSnapshot } : {}),
        ...soundtrackFailure
      };
    }

    const options = {
      caption,
      parse_mode: 'HTML',
      ...(hasSpoiler ? { has_spoiler: true } : {}),
      ...linkPreviewOptions,
      ...replyParameters
    };
    const file = new InputFile(media.filePath);
    let sent: TelegramSentMessage;

    if (media.kind === 'video') {
      sent = await api.sendVideo(chatId, file, {
        ...options,
        ...toTelegramVideoOptions(media)
      });
    } else if (media.kind === 'animation') {
      sent = await api.sendAnimation(chatId, file, options);
    } else {
      sent = await api.sendPhoto(chatId, file, options);
    }

    const mediaSnapshot =
      media.kind === 'video' || media.kind === 'animation'
        ? toSentVideoSnapshot(sent, caption)
        : toSentPhotoSnapshot(sent, caption);

    return {
      ...toSentBotMessage(sent),
      ...(mediaSnapshot ? { mediaSnapshot } : {})
    };
  };

  return {
    replyDispatcher: async ({ chatId, replyToMessageId, reply, text }) => {
      const sent = await api.sendMessage(chatId, text, {
        parse_mode: 'HTML',
        ...createReplyParameters({ replyToMessageId, reply })
      });

      return toSentBotMessage(sent);
    },
    voiceDispatcher: async ({
      chatId,
      replyToMessageId,
      reply,
      audioBytes,
      filename
    }) => {
      const sent = await api.sendVoice(
        chatId,
        new InputFile(audioBytes, filename),
        createReplyParameters({ replyToMessageId, reply })
      );

      return toSentBotMessage(sent);
    },
    memeDispatcher,
    editMessageTextDispatcher: async ({ chatId, messageId, text }) => {
      await api.editMessageText(chatId, messageId, text, {
        parse_mode: 'HTML',
        link_preview_options: {
          is_disabled: true
        }
      });
    },
    deleteMessageDispatcher: async ({ chatId, messageId }) => {
      await api.deleteMessage(chatId, messageId);
    },
    sendChatAction: async (chatId, action) => {
      await api.sendChatAction(chatId, action);
    },
    sendHtmlMessage
  };
}

async function sendTelegramGalleryMedia(input: {
  api: Pick<TelegramApi, 'sendMediaGroup'>;
  chatId: number;
  items: GalleryDispatchItem[];
  caption: string;
  replyParameters: Record<string, unknown>;
}): Promise<TelegramSentMessage[][]> {
  const chunks = chunkGalleryItems(input.items, 10);
  const sentBatches: TelegramSentMessage[][] = [];

  for (const [index, chunk] of chunks.entries()) {
    const sent = await input.api.sendMediaGroup(
      input.chatId,
      toTelegramGalleryMedia(chunk, input.caption, {
        includeCaption: index === 0
      }),
      index === 0 ? input.replyParameters : {}
    );
    sentBatches.push(sent);
  }

  return sentBatches;
}

function toTelegramGalleryMedia(
  items: GalleryDispatchItem[],
  caption: string,
  options: { includeCaption: boolean }
): Array<InputMediaPhoto | InputMediaVideo> {
  return items.map((item, index) => {
    const common = {
      media: new InputFile(item.filePath),
      ...(options.includeCaption && index === 0
        ? { caption, parse_mode: 'HTML' as const }
        : {}),
      ...(item.hasSpoiler ? { has_spoiler: true } : {})
    };

    if (item.kind === 'video') {
      return {
        type: 'video',
        ...common,
        supports_streaming: true,
        ...(item.durationSeconds != null
          ? { duration: Math.max(0, Math.round(item.durationSeconds)) }
          : {}),
        ...(item.width != null
          ? { width: Math.max(0, Math.round(item.width)) }
          : {}),
        ...(item.height != null
          ? { height: Math.max(0, Math.round(item.height)) }
          : {})
      };
    }

    return { type: 'photo', ...common };
  });
}

type GalleryDispatchItem =
  | { kind?: 'image'; filePath: string; hasSpoiler?: boolean }
  | {
      kind: 'video';
      filePath: string;
      durationSeconds?: number | null;
      width?: number | null;
      height?: number | null;
      hasSpoiler?: boolean;
    };

function chunkGalleryItems<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];

  for (let index = 0; index < items.length; ) {
    const batchSize = items.length - index === size + 1 ? size - 1 : size;
    chunks.push(items.slice(index, index + batchSize));
    index += batchSize;
  }

  return chunks;
}

function createReplyParameters(input: {
  replyToMessageId: number | null | undefined;
  reply: boolean | undefined;
}): Record<string, unknown> {
  if (input.reply === false || input.replyToMessageId == null) return {};

  return {
    reply_parameters: {
      message_id: input.replyToMessageId
    }
  };
}

function toTelegramVideoOptions(media: {
  durationSeconds?: number | null;
  width?: number | null;
  height?: number | null;
}): Record<string, unknown> {
  return {
    supports_streaming: true,
    ...toTelegramPositiveInteger('duration', media.durationSeconds),
    ...toTelegramPositiveInteger('width', media.width),
    ...toTelegramPositiveInteger('height', media.height)
  };
}

function toTelegramPositiveInteger(
  key: string,
  value: number | null | undefined
): Record<string, number> {
  if (value == null || !Number.isFinite(value) || value <= 0) return {};

  return { [key]: Math.round(value) };
}

function toSentBotMessage(sent: TelegramSentMessage): SentBotMessage {
  return {
    messageId: sent.message_id,
    createdAt: new Date(sent.date * 1000).toISOString()
  };
}

function toSentPhotoSnapshot(
  sent: TelegramSentMessage,
  caption: string
): MediaMessageSnapshot | null {
  const photo = sent.photo?.at(-1);

  if (!photo) return null;

  return {
    messageId: sent.message_id,
    mediaKind: 'photo',
    fileId: photo.file_id,
    fileUniqueId: photo.file_unique_id ?? null,
    mimeType: 'image/jpeg',
    fileSize: photo.file_size ?? null,
    durationSeconds: null,
    caption
  };
}

function toSentVideoSnapshot(
  sent: TelegramSentMessage,
  caption: string
): MediaMessageSnapshot | null {
  const video = sent.video ?? sent.animation;

  if (!video) return null;

  return {
    messageId: sent.message_id,
    mediaKind: 'video',
    fileId: video.file_id,
    fileUniqueId: video.file_unique_id ?? null,
    mimeType: video.mime_type ?? 'video/mp4',
    fileSize: video.file_size ?? null,
    durationSeconds: video.duration ?? null,
    caption
  };
}
