import { Hono } from 'hono';
import type { MenuItemRequest, UiResponse } from '@devvit/web/shared';
import type { FormField } from '@devvit/shared-types/shared/form.js';
import { reddit, context } from '@devvit/web/server';

export const menu = new Hono();

const buildNukeFields = (targetId: string): FormField[] => [
  {
    name: 'targetId',
    label: 'Target ID',
    type: 'string',
    helpText: 'Auto-filled from the selected item.',
    required: true,
    defaultValue: targetId,
  },
  {
    name: 'remove',
    label: 'Remove comments',
    type: 'boolean',
    defaultValue: true,
  },
  {
    name: 'lock',
    label: 'Lock comments',
    type: 'boolean',
    defaultValue: false,
  },
  {
    name: 'skipDistinguished',
    label: 'Skip distinguished comments',
    type: 'boolean',
    defaultValue: false,
  },
];

const buildNukeForm = (title: string, targetId: string) => ({
  fields: buildNukeFields(targetId),
  title,
  acceptLabel: 'Mop',
  cancelLabel: 'Cancel',
});

menu.post('/mop-comment', async (c) => {
  const request = await c.req.json<MenuItemRequest>();
  console.log('request', request.targetId);
  return c.json<UiResponse>(
    {
      showForm: {
        name: 'mopComment',
        form: buildNukeForm('Mop Comments', request.targetId),
      },
    },
    200
  );
});

menu.post('/mop-post', async (c) => {
  const request = await c.req.json<MenuItemRequest>();
  return c.json<UiResponse>(
    {
      showForm: {
        name: 'mopPost',
        form: buildNukeForm('Mop Post Comments', request.targetId),
      },
    },
    200
  );
});

menu.post('/create-dashboard-post', async (c) => {
  try {
    const subredditName = context.subredditName;
    console.log(`[Evidence Vault] Creating Dashboard Post in r/${subredditName}`);

    // Submit Custom Post
    const post = await reddit.submitCustomPost({
      title: '🛡️ Evidence Vault — Mod Oversight Dashboard',
      entry: 'default',
    });

    // Pin/Sticky the post
    await post.sticky();

    console.log(`[Evidence Vault] Dashboard Post submitted and sticky-pinned: ID ${post.id}`);

    return c.json<UiResponse>(
      {
        showToast: {
          text: '🛡️ Evidence Vault Dashboard Post created & pinned successfully!',
        },
      },
      200
    );
  } catch (err: unknown) {
    console.error('Error in /create-dashboard-post:', err);
    const errMsg = err instanceof Error ? err.message : String(err);
    return c.json<UiResponse>(
      {
        showToast: {
          text: '❌ Failed to create Dashboard Post: ' + errMsg,
        },
      },
      500
    );
  }
});

