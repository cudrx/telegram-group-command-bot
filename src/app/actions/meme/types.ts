import type { MediaMessageSnapshot } from '../../../domain/models.js';

export type MemeMediaKind = 'image' | 'video' | 'animation' | 'gallery';

export type ResolvedMemeMedia =
  | ResolvedMemeImage
  | ResolvedMemeAnimation
  | ResolvedMemeVideo
  | ResolvedMemeGallery;

export interface ResolvedMemeImage {
  kind: 'image';
  mediaUrl: string;
  extension: 'jpg' | 'jpeg' | 'png' | 'webp';
  hasSpoiler?: boolean;
}

export interface ResolvedMemeAnimation {
  kind: 'animation';
  mediaUrl: string;
  extension: 'gif';
  hasSpoiler?: boolean;
}

export interface ResolvedMemeVideo {
  kind: 'video';
  mediaUrl: string;
  extension: 'mp4';
  durationSeconds?: number | null;
  downloadStrategy?: 'direct' | 'yt-dlp';
  hasSpoiler?: boolean;
}

export type ResolvedMemeGalleryItem =
  | {
      kind?: 'image';
      mediaUrl: string;
      extension: ResolvedMemeImage['extension'];
      hasSpoiler?: boolean;
    }
  | {
      kind: 'video';
      mediaUrl: string;
      extension: 'mp4';
      downloadStrategy: 'yt-dlp';
      hasSpoiler?: boolean;
    };

export interface ResolvedMemeGallery {
  kind: 'gallery';
  items: ResolvedMemeGalleryItem[];
  hasSpoiler?: boolean;
}

export interface MemePostCandidate {
  redditPostId: string;
  subreddit: string;
  title: string;
  permalink: string;
  upvotes: number;
  media: ResolvedMemeMedia;
}

export interface FetchMemeSourceCandidatesInput {
  subreddit: string;
  count: number;
}

export interface MemeSourceClient {
  fetchCandidates(
    input: FetchMemeSourceCandidatesInput
  ): Promise<MemePostCandidate[]>;
}

export type DownloadedMemeMedia =
  | {
      kind: 'animation';
      filePath: string;
      extension: 'gif';
      cleanup: () => Promise<void>;
    }
  | {
      kind: 'image';
      filePath: string;
      extension: ResolvedMemeImage['extension'];
      cleanup: () => Promise<void>;
    }
  | {
      kind: 'video';
      filePath: string;
      extension: ResolvedMemeVideo['extension'];
      durationSeconds?: number | null;
      width?: number | null;
      height?: number | null;
      cleanup: () => Promise<void>;
    }
  | {
      kind: 'gallery';
      audioFilePath?: string;
      items: Array<
        | {
            kind?: 'image';
            filePath: string;
            extension: ResolvedMemeImage['extension'];
            hasSpoiler?: boolean;
          }
        | {
            kind: 'video';
            filePath: string;
            extension: 'mp4';
            durationSeconds?: number | null;
            width?: number | null;
            height?: number | null;
            hasSpoiler?: boolean;
          }
      >;
      cleanup: () => Promise<void>;
    };

export interface SentMemeMedia {
  messageId: number;
  createdAt: string;
  mediaSnapshot?: MediaMessageSnapshot | null;
  soundtrackUploadError?: unknown;
}

export function toMemeMediaKind(media: ResolvedMemeMedia): MemeMediaKind {
  return media.kind;
}
