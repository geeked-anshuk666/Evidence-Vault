import { Hono } from 'hono';
import type {
  OnAppInstallRequest,
  OnCommentSubmitRequest,
  OnCommentUpdateRequest,
  OnPostSubmitRequest,
  OnPostUpdateRequest,
  TriggerResponse,
} from '@devvit/web/shared';
import { redis } from '@devvit/web/server';

export const triggers = new Hono();

// 48 hours in seconds (172800 seconds)
const TTL_48H = 172800;

triggers.post('/on-app-install', async (c) => {
  const input = await c.req.json<OnAppInstallRequest>();
  console.log('App installed to subreddit: r/' + input.subreddit?.name);

  return c.json<TriggerResponse>(
    {
      status: 'success',
    },
    200
  );
});

// Ingest comments and store in the Rolling Buffer with 48h TTL
triggers.post('/on-comment-submit', async (c) => {
  try {
    const input = await c.req.json<OnCommentSubmitRequest>();
    const comment = input.comment;

    if (!comment) {
      console.warn('on-comment-submit triggered but input.comment was undefined');
      return c.json<TriggerResponse>({ status: 'success' }, 200);
    }

    const commentId = comment.id;
    const cacheKey = `buffer:comment:${commentId}`;

    const minifiedPayload = {
      id: commentId,
      body: comment.body || '',
      author: input.author?.name || (comment as Record<string, unknown>).authorName || (comment as Record<string, unknown>).author || 'unknown',
      createdAt: comment.createdAt || Date.now(),
      postId: comment.postId || input.post?.id || '',
      parentId: comment.parentId || '',
    };

    // Store in Redis (idempotent SET) and set 48h expiration
    await redis.set(cacheKey, JSON.stringify(minifiedPayload));
    await redis.expire(cacheKey, TTL_48H);

    console.log(`[Rolling Buffer] Cached comment ${commentId} (author: u/${minifiedPayload.author})`);
  } catch (err) {
    console.error('Error in /on-comment-submit:', err);
  }

  return c.json<TriggerResponse>({ status: 'success' }, 200);
});

// Ingest posts and store in the Rolling Buffer with 48h TTL
triggers.post('/on-post-submit', async (c) => {
  try {
    const input = await c.req.json<OnPostSubmitRequest>();
    const post = input.post;

    if (!post) {
      console.warn('on-post-submit triggered but input.post was undefined');
      return c.json<TriggerResponse>({ status: 'success' }, 200);
    }

    const postId = post.id;
    const cacheKey = `buffer:post:${postId}`;

    const minifiedPayload = {
      id: postId,
      title: post.title || '',
      body: post.selftext || '',
      author: input.author?.name || post.authorId || 'unknown',
      createdAt: post.createdAt || Date.now(),
    };

    // Store in Redis (idempotent SET) and set 48h expiration
    await redis.set(cacheKey, JSON.stringify(minifiedPayload));
    await redis.expire(cacheKey, TTL_48H);

    console.log(`[Rolling Buffer] Cached post ${postId} (author: u/${minifiedPayload.author})`);
  } catch (err) {
    console.error('Error in /on-post-submit:', err);
  }

  return c.json<TriggerResponse>({ status: 'success' }, 200);
});

// Intercept comment edits, print logs, and sync updated bodies to the rolling buffer
triggers.post('/on-comment-update', async (c) => {
  try {
    const input = await c.req.json<OnCommentUpdateRequest>();
    const comment = input.comment;
    if (!comment) {
      return c.json<TriggerResponse>({ status: 'success' }, 200);
    }

    const commentId = comment.id;
    const cacheKey = `buffer:comment:${commentId}`;

    const cachedRaw = await redis.get(cacheKey);
    const currentBody = comment.body || '';
    const author = input.author?.name || (comment as Record<string, unknown>).authorName || (comment as Record<string, unknown>).author || 'unknown';

    if (cachedRaw) {
      const cached = JSON.parse(cachedRaw);
      // Retain originalBody if not already set, otherwise preserve it
      if (!cached.originalBody) {
        cached.originalBody = cached.body;
      }
      cached.body = currentBody;
      cached.wasEdited = true;
      await redis.set(cacheKey, JSON.stringify(cached));
      console.log(`[Edit Intercepted] u/${author} edited comment ${commentId}`);
    } else {
      // If edit event fires before creation (or cold cache), store as edited
      const minifiedPayload = {
        id: commentId,
        body: currentBody,
        originalBody: currentBody,
        author: author,
        createdAt: comment.createdAt || Date.now(),
        postId: comment.postId || input.post?.id || '',
        parentId: comment.parentId || '',
        wasEdited: true,
      };
      await redis.set(cacheKey, JSON.stringify(minifiedPayload));
      await redis.expire(cacheKey, TTL_48H);
      console.log(`[Edit Intercepted] u/${author} edited comment ${commentId} (cached new)`);
    }
  } catch (err) {
    console.error('Error in /on-comment-update:', err);
  }

  return c.json<TriggerResponse>({ status: 'success' }, 200);
});

// Intercept post edits, print logs, and sync updated bodies to the rolling buffer
triggers.post('/on-post-update', async (c) => {
  try {
    const input = await c.req.json<OnPostUpdateRequest>();
    const post = input.post;
    if (!post) {
      return c.json<TriggerResponse>({ status: 'success' }, 200);
    }

    const postId = post.id;
    const cacheKey = `buffer:post:${postId}`;

    const cachedRaw = await redis.get(cacheKey);
    const currentBody = post.selftext || '';
    const title = post.title || '';
    const author = input.author?.name || (post as Record<string, unknown>).authorName || (post as Record<string, unknown>).authorId || 'unknown';

    if (cachedRaw) {
      const cached = JSON.parse(cachedRaw);
      if (!cached.originalBody) {
        cached.originalBody = cached.body;
      }
      cached.body = currentBody;
      cached.title = title;
      cached.wasEdited = true;
      await redis.set(cacheKey, JSON.stringify(cached));
      console.log(`[Edit Intercepted] u/${author} edited post ${postId}`);
    } else {
      // If edit event fires before creation (or cold cache), store as edited
      const minifiedPayload = {
        id: postId,
        title: title,
        body: currentBody,
        originalBody: currentBody,
        author: author,
        createdAt: post.createdAt || Date.now(),
        wasEdited: true,
      };
      await redis.set(cacheKey, JSON.stringify(minifiedPayload));
      await redis.expire(cacheKey, TTL_48H);
      console.log(`[Edit Intercepted] u/${author} edited post ${postId} (cached new)`);
    }
  } catch (err) {
    console.error('Error in /on-post-update:', err);
  }

  return c.json<TriggerResponse>({ status: 'success' }, 200);
});

