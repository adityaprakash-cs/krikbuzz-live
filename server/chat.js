import crypto from 'node:crypto';
import { config } from './config.js';
import { moderateChatMessage } from './ai.js';

/**
 * Sliding-window per-user rate limiter (5 messages per 10 seconds by default).
 */
export class SlidingWindowRateLimiter {
  constructor(maxCount = config.chatRateLimitMax, windowMs = config.chatRateLimitWindowMs) {
    this.maxCount = maxCount;
    this.windowMs = windowMs;
    this.buckets = new Map();
  }

  check(key, now = Date.now()) {
    const cutoff = now - this.windowMs;
    const timestamps = (this.buckets.get(key) || []).filter((ts) => ts > cutoff);
    if (timestamps.length >= this.maxCount) {
      const oldest = timestamps[0];
      const retryAfterMs = Math.max(200, oldest + this.windowMs - now);
      this.buckets.set(key, timestamps);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }
    timestamps.push(now);
    this.buckets.set(key, timestamps);
    return {
      allowed: true,
      remaining: this.maxCount - timestamps.length,
      retryAfterSeconds: 0,
    };
  }

  reset(key) {
    if (key) this.buckets.delete(key);
    else this.buckets.clear();
  }
}

export const chatRateLimiter = new SlidingWindowRateLimiter();

export async function postChatMessage(db, { matchId, user, text }, limiter = chatRateLimiter) {
  const match = db.prepare('SELECT id FROM matches WHERE id = ?').get(matchId);
  if (!match) return { status: 404, error: 'Match not found.' };

  const cleanText = String(text || '').trim();
  if (!cleanText) {
    return { status: 400, error: 'Message text is required.' };
  }
  if (cleanText.length > 400) {
    return { status: 400, error: 'Message must be 400 characters or fewer.' };
  }

  // Rate limit check (5 messages / 10 seconds per user)
  const limitResult = limiter.check(`${matchId}:${user.id}`);
  if (!limitResult.allowed) {
    return {
      status: 429,
      error: `Rate limit exceeded: max ${limiter.maxCount} messages per ${Math.round(limiter.windowMs / 1000)} seconds.`,
      code: 'RATE_LIMITED',
      retryAfterSeconds: limitResult.retryAfterSeconds,
    };
  }

  // AI moderation check (HTTP 422 on blocked abuse)
  const mod = await moderateChatMessage(cleanText);
  if (!mod.allowed) {
    return {
      status: 422,
      error: mod.reason || 'Message blocked by AI moderation.',
      code: 'MODERATION_BLOCKED',
      moderationSource: mod.source,
    };
  }

  const now = new Date().toISOString();
  const id = `chat-${crypto.randomUUID()}`;
  db.prepare(`
    INSERT INTO chat_messages (id, match_id, user_id, user_name, user_role, text, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, matchId, user.id, user.name, user.role, cleanText, now);

  return {
    status: 201,
    message: {
      id,
      matchId,
      userId: user.id,
      userName: user.name,
      userRole: user.role,
      text: cleanText,
      createdAt: now,
    },
    remaining: limitResult.remaining,
    moderationSource: mod.source,
  };
}

export function getChatHistory(db, matchId, limit = 50) {
  const rows = db
    .prepare(
      `SELECT id, match_id AS matchId, user_id AS userId,
              user_name AS userName, user_role AS userRole,
              text, created_at AS createdAt
       FROM chat_messages
       WHERE match_id = ?
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .all(matchId, Math.min(Math.max(Number(limit) || 50, 1), 200));

  return rows.reverse();
}
