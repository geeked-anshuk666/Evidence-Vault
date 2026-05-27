import { reddit, redis } from '@devvit/web/server';
import type { Comment, Post } from '@devvit/web/server';
import type { T1, T3, T5 } from '@devvit/shared-types/tid.js';

export type NukeProps = {
  remove: boolean;
  lock: boolean;
  skipDistinguished: boolean;
  commentId: T1;
  subredditId: T5;
};

export type NukePostProps = {
  remove: boolean;
  lock: boolean;
  skipDistinguished: boolean;
  postId: T3;
  subredditId: T5;
};

const shouldIncludeComment = (comment: Comment, skipDistinguished: boolean) =>
  !skipDistinguished || !comment.isDistinguished();

async function* getAllCommentsInThread(
  comment: Comment,
  skipDistinguished: boolean
): AsyncGenerator<Comment> {
  if (shouldIncludeComment(comment, skipDistinguished)) {
    yield comment;
  }

  const replies = await comment.replies.all();
  for (const reply of replies) {
    yield* getAllCommentsInThread(reply, skipDistinguished);
  }
}

async function* getAllCommentsInPost(
  post: Post,
  skipDistinguished: boolean
): AsyncGenerator<Comment> {
  const comments = await post.comments.all();
  for (const comment of comments) {
    yield* getAllCommentsInThread(comment, skipDistinguished);
  }
}

/**
 * Vault a comment permanently before it gets deleted or locked.
 */
async function vaultComment(comment: Comment, moderatorUsername: string) {
  try {
    const commentId = comment.id;
    const authorName = comment.authorName || 'unknown';
    const cacheKey = `buffer:comment:${commentId}`;
    const vaultKey = `vault:user:${authorName}`;

    // 1. Read from the rolling buffer cache
    const cachedRaw = await redis.get(cacheKey);
    const body = comment.body || '';
    let originalBody = body;
    let wasEdited = false;

    if (cachedRaw) {
      try {
        const cached = JSON.parse(cachedRaw);
        originalBody = cached.body || body;
        if (body !== originalBody) {
          wasEdited = true;
        }
      } catch (e) {
        console.error('Error parsing cached comment:', e);
      }
    }

    const record = {
      id: commentId,
      type: 'comment',
      author: authorName,
      body: body,
      originalBody: originalBody,
      createdAt: comment.createdAt ? comment.createdAt.getTime() : Date.now(),
      mopTimestamp: Date.now(),
      mopModerator: moderatorUsername,
      postId: comment.postId || '',
      parentId: comment.parentId || '',
      wasEdited: wasEdited,
      subreddit: comment.subredditName || '',
    };

    // 2. Commit to the immutable Vault Layer
    await redis.hSet(vaultKey, { [commentId]: JSON.stringify(record) });
    // 3. Update dashboard ZSet indexes for rapid querying
    await redis.zAdd('vaulted_users', { member: authorName, score: Date.now() });
    await redis.zAdd('vaulted_records', { member: `${authorName}:${commentId}`, score: Date.now() });
    console.log(`[Evidence Vault] Vaulted comment u/${authorName} (${commentId})`);
  } catch (err) {
    console.error(`Failed to vault comment ${comment.id}:`, err);
  }
}

/**
 * Vault a post permanently before comments are mopped.
 */
async function vaultPost(post: Post, moderatorUsername: string) {
  try {
    const postId = post.id;
    const authorName = post.authorName || 'unknown';
    const cacheKey = `buffer:post:${postId}`;
    const vaultKey = `vault:user:${authorName}`;

    const cachedRaw = await redis.get(cacheKey);
    let title = post.title || '';
    const body = post.body || '';
    let originalBody = body;
    let wasEdited = false;

    if (cachedRaw) {
      try {
        const cached = JSON.parse(cachedRaw);
        title = cached.title || title;
        originalBody = cached.body || body;
        if (body !== originalBody) {
          wasEdited = true;
        }
      } catch (e) {
        console.error('Error parsing cached post:', e);
      }
    }

    const record = {
      id: postId,
      type: 'post',
      author: authorName,
      title: title,
      body: body,
      originalBody: originalBody,
      createdAt: post.createdAt ? post.createdAt.getTime() : Date.now(),
      mopTimestamp: Date.now(),
      mopModerator: moderatorUsername,
      wasEdited: wasEdited,
      subreddit: post.subredditName || '',
    };

    // Commit to the immutable Vault Layer
    await redis.hSet(vaultKey, { [postId]: JSON.stringify(record) });
    // Update dashboard ZSet indexes for rapid querying
    await redis.zAdd('vaulted_users', { member: authorName, score: Date.now() });
    await redis.zAdd('vaulted_records', { member: `${authorName}:${postId}`, score: Date.now() });
    console.log(`[Evidence Vault] Vaulted post u/${authorName} (${postId})`);
  } catch (err) {
    console.error(`Failed to vault post ${post.id}:`, err);
  }
}

export async function handleNukePost(props: NukePostProps) {
  const startTime = Date.now();
  let success = true;
  let message: string;

  const shouldLock = props.lock;
  const shouldRemove = props.remove;
  const skipDistinguished = props.skipDistinguished;

  try {
    const [user, post] = await Promise.all([
      reddit.getCurrentUser(),
      reddit.getPostById(props.postId),
    ]);

    if (!user) {
      return { success: false, message: "Can't get user" };
    }

    const modPermissions = await user.getModPermissionsForSubreddit(
      post.subredditName
    );
    const canManagePosts =
      modPermissions.includes('all') || modPermissions.includes('posts');

    console.log(
      `Mod Info: r/${post.subredditName} u/${
        user.username
      } permissions:${modPermissions}: ${
        canManagePosts ? 'Can mod' : 'Cannot mod'
      }`
    );

    if (!canManagePosts) {
      console.info(
        'A user without the correct mod permissions tried to nuke all comments of a post.'
      );
      return {
        message: 'You do not have the correct mod permissions to do this.',
        success: false,
      };
    }

    const comments: Comment[] = [];
    for await (const eachComment of getAllCommentsInPost(
      post,
      skipDistinguished
    )) {
      comments.push(eachComment);
    }

    // --- PHASE 3: VAULT PROMOTION CORE ---
    // Vault the post itself
    await vaultPost(post, user.username);

    // Vault all comments in parallel before they are modified or removed
    await Promise.all(
      comments.map((comment) => vaultComment(comment, user.username))
    );

    if (shouldLock) {
      await Promise.all(
        comments.map((comment) => comment.locked || comment.lock())
      );
    }

    if (shouldRemove) {
      await Promise.all(
        comments.map((comment) => comment.removed || comment.remove())
      );
    }

    const verbage =
      shouldLock && shouldRemove
        ? 'removed, locked, and vaulted'
        : shouldLock
          ? 'locked and vaulted'
          : 'removed and vaulted';

    message = `Comments ${verbage}! Refresh the page to see the cleanup.`;
    const finishTime = Date.now();
    const timeElapsed = (finishTime - startTime) / 1000;
    console.info(
      `${comments.length} comment(s) handled in ${timeElapsed} seconds.`
    );
  } catch (err: unknown) {
    success = false;
    message = 'Mop failed! Please try again later.';
    console.error(err);
  }

  return { success, message };
}

export async function handleNuke(props: NukeProps) {
  const startTime = Date.now();
  let success = true;
  let message: string;

  const shouldLock = props.lock;
  const shouldRemove = props.remove;
  const skipDistinguished = props.skipDistinguished;

  try {
    const comment = await reddit.getCommentById(props.commentId);
    const user = await reddit.getCurrentUser();

    if (!user) {
      return { success: false, message: "Can't get user" };
    }

    const modPermissions = await user.getModPermissionsForSubreddit(
      comment.subredditName
    );
    const canManagePosts =
      modPermissions.includes('all') || modPermissions.includes('posts');

    console.log(
      `Mod Info: r/${comment.subredditName} u/${
        user.username
      } permissions:${modPermissions}: ${
        canManagePosts ? 'Can mod' : 'Cannot mod'
      }`
    );

    if (!canManagePosts) {
      console.info(
        'A user without the correct mod permissions tried to comment mop.'
      );
      return {
        message: 'You do not have the correct mod permissions to do this.',
        success: false,
      };
    }

    const comments: Comment[] = [];
    for await (const eachComment of getAllCommentsInThread(
      comment,
      skipDistinguished
    )) {
      comments.push(eachComment);
    }

    // --- PHASE 3: VAULT PROMOTION CORE ---
    // Vault all comments in parallel before they are modified or removed
    await Promise.all(
      comments.map((c) => vaultComment(c, user.username))
    );

    if (shouldLock) {
      await Promise.all(
        comments.map((comment) => comment.locked || comment.lock())
      );
    }

    if (shouldRemove) {
      await Promise.all(
        comments.map((comment) => comment.removed || comment.remove())
      );
    }

    const verbage =
      shouldLock && shouldRemove
        ? 'removed, locked, and vaulted'
        : shouldLock
          ? 'locked and vaulted'
          : 'removed and vaulted';

    message = `Comments ${verbage}! Refresh the page to see the cleanup.`;
    const finishTime = Date.now();
    const timeElapsed = (finishTime - startTime) / 1000;
    console.info(
      `${comments.length} comment(s) handled in ${timeElapsed} seconds.`
    );
  } catch (err: unknown) {
    success = false;
    message = 'Mop failed! Please try again later.';
    console.error(err);
  }

  return { success, message };
}
