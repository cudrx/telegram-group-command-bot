import { stat as statDefault } from 'node:fs/promises';

import type {
  SourceStateKey,
  StoredSourceState
} from '../../database/index.js';
import type { AppLogger } from '../../logging/logger.js';

const INSTAGRAM_SOURCE_KEY: SourceStateKey = 'instagram';
const LOCK_PATTERNS = [
  "instagram gallery-dl: '401 unauthorized'",
  'login required',
  'rate-limit reached',
  'instagram api is not granting access',
  'main webpage is locked behind the login page'
] as const;

type SourceStateStore = {
  getSourceState(sourceKey: SourceStateKey): StoredSourceState | null;
  saveSourceState(input: StoredSourceState): void;
};

type InstagramSourceAccess = {
  db: SourceStateStore;
  cookiesPath: string | null;
  stat?: typeof statDefault;
  logger?: Pick<AppLogger, 'info'> | undefined;
};

export class InstagramSourceLockedError extends Error {
  constructor() {
    super('Instagram source is locked until cookies are updated.');
    this.name = 'InstagramSourceLockedError';
  }
}

export function isInstagramSourceLockError(error: unknown): boolean {
  const message = toErrorMessage(error).toLowerCase();

  return LOCK_PATTERNS.some((pattern) => message.includes(pattern));
}

export async function withInstagramSourceAccess<T>(
  input: InstagramSourceAccess & { now: () => string },
  run: () => Promise<T>
): Promise<T> {
  const availability = await getInstagramSourceAvailability({
    ...input,
    now: input.now()
  });
  if (!availability.allowed) throw new InstagramSourceLockedError();

  const stat = input.stat ?? statDefault;
  const mtimeAtStart = await readCookieFileMtimeMs(input.cookiesPath, stat);
  try {
    return await run();
  } catch (error) {
    if (isInstagramSourceLockError(error)) {
      const currentMtime = await readCookieFileMtimeMs(input.cookiesPath, stat);
      if (mtimeAtStart === currentMtime) {
        markInstagramSourceBlocked(input, mtimeAtStart);
      }
    }

    throw error;
  }
}

function markInstagramSourceBlocked(
  input: InstagramSourceAccess & { now: () => string },
  cookieFileMtimeMsAtBlock: number | null
): void {
  const now = input.now();
  const reason = 'auth_required';

  input.db.saveSourceState({
    sourceKey: INSTAGRAM_SOURCE_KEY,
    state: 'blocked',
    reason,
    blockedAt: now,
    cookieFileMtimeMsAtBlock,
    updatedAt: now
  });
  input.logger?.info('source_locked', {
    source: INSTAGRAM_SOURCE_KEY,
    reason,
    cookieFileMtimeMsAtBlock
  });
}

export async function getInstagramSourceAvailability(
  input: InstagramSourceAccess & { now: string }
): Promise<
  | { allowed: true; unlockedAfterCookieChange: boolean }
  | { allowed: false; reason: 'source_locked' }
> {
  const sourceState = input.db.getSourceState(INSTAGRAM_SOURCE_KEY);
  if (sourceState?.state !== 'blocked') {
    return { allowed: true, unlockedAfterCookieChange: false };
  }

  const stat = input.stat ?? statDefault;
  const currentMtimeMs = await readCookieFileMtimeMs(input.cookiesPath, stat);
  if (
    currentMtimeMs === null ||
    currentMtimeMs === sourceState.cookieFileMtimeMsAtBlock
  ) {
    return { allowed: false, reason: 'source_locked' };
  }

  input.db.saveSourceState({
    sourceKey: INSTAGRAM_SOURCE_KEY,
    state: 'healthy',
    reason: null,
    blockedAt: null,
    cookieFileMtimeMsAtBlock: null,
    updatedAt: input.now
  });
  input.logger?.info('source_unlocked_after_cookie_change', {
    source: INSTAGRAM_SOURCE_KEY,
    previousCookieFileMtimeMs: sourceState.cookieFileMtimeMsAtBlock,
    currentCookieFileMtimeMs: currentMtimeMs
  });

  return { allowed: true, unlockedAfterCookieChange: true };
}

async function readCookieFileMtimeMs(
  cookiesPath: string | null,
  stat: typeof statDefault
): Promise<number | null> {
  if (!cookiesPath) return null;

  try {
    const result = await stat(cookiesPath);
    return Number.isFinite(result.mtimeMs) ? result.mtimeMs : null;
  } catch {
    return null;
  }
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;

  return String(error);
}
