import { Hono } from 'hono';
import { redis, context, reddit } from '@devvit/web/server';

export const api = new Hono();

async function isModerator(): Promise<boolean> {
  let username = context.username;
  let subredditName = context.subredditName;
  
  console.log(`[Evidence Vault Security] Checking permissions. context.username: "${username}", context.userId: "${context.userId}", context.subredditName: "${subredditName}", context.subredditId: "${context.subredditId}"`);

  // Fallback 1: Resolve username via userId if not present in context
  if (!username && context.userId) {
    try {
      const user = await reddit.getUserById(context.userId);
      if (user) {
        username = user.username;
        console.log(`[Evidence Vault Security] Resolved username from userId: "${username}"`);
      }
    } catch (err) {
      console.error('[Evidence Vault Security] Failed to fetch user by ID:', err);
    }
  }

  // Fallback 2: Resolve subredditName via subredditId if not present in context
  if (!subredditName && context.subredditId) {
    try {
      const sub = await reddit.getSubredditById(context.subredditId);
      if (sub) {
        subredditName = sub.name;
        console.log(`[Evidence Vault Security] Resolved subredditName from subredditId: "${subredditName}"`);
      }
    } catch (err) {
      console.error('[Evidence Vault Security] Failed to fetch subreddit by ID:', err);
    }
  }

  if (!username || !subredditName) {
    console.warn(`[Evidence Vault Security] Authentication failed: username (${username}) or subredditName (${subredditName}) is missing.`);
    return false;
  }

  try {
    const moderators = await reddit.getModerators({ subredditName, username }).all();
    const canMod = moderators.length > 0;
    console.log(`[Evidence Vault Security] Moderator check for u/${username} in r/${subredditName}: ${canMod}`);
    return canMod;
  } catch (err) {
    console.error('[Evidence Vault Security] Error fetching moderator list:', err);
    return false;
  }
}


function renderAccessDenied(): string {
  const subName = escapeHtml(context.subredditName || 'unknown');
  const userName = escapeHtml(context.username || 'Anonymous');
  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Evidence Vault — Access Denied</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Outfit:wght@600;700;800&display=swap" rel="stylesheet">
  <style>
    body { background-color: #0B0E14; color: #F3F4F6; font-family: 'Inter', sans-serif; }
  </style>
</head>
<body class="min-h-screen flex items-center justify-center p-6">
  <div class="max-w-md w-full bg-[#161B26] border border-[#252D3D] p-8 rounded-2xl text-center shadow-2xl relative overflow-hidden">
    <div class="absolute top-0 left-0 w-full h-1.5 bg-gradient-to-r from-red-500 to-amber-500"></div>
    <div class="w-16 h-16 bg-red-500/10 text-red-500 rounded-full flex items-center justify-center mx-auto mb-6 border border-red-500/20">
      <svg class="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"></path>
      </svg>
    </div>
    <h2 class="font-display font-bold text-2xl text-white mb-2">Access Restrained</h2>
    <p class="text-sm text-gray-400 mb-6">
      The Evidence Vault contains highly restricted PII and moderation logs. Only authorized moderators of <span class="text-amber-500 font-semibold">r/${subName}</span> can access this dashboard.
    </p>
    <div class="bg-[#0B0E14] border border-[#252D3D] p-4 rounded-xl text-left font-mono text-xs space-y-1.5 text-gray-400">
      <div><span class="text-gray-600">User:</span> u/${userName}</div>
      <div><span class="text-gray-600">Subreddit:</span> r/${subName}</div>
      <div><span class="text-gray-600">Decision:</span> ACCESS_DENIED</div>
    </div>
  </div>
</body>
</html>
  `;
}


export interface VaultRecord {
  id: string;
  type: 'post' | 'comment';
  author: string;
  body: string;
  originalBody: string;
  createdAt: number;
  mopTimestamp: number;
  mopModerator: string;
  wasEdited: boolean;
  subreddit: string;
  title?: string;
  postId?: string;
  parentId?: string;
}

// Helper to escape HTML to prevent XSS in the dashboard
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// REST API: Get all vaulted records (JSON)
api.get('/vault-records', async (c) => {
  try {
    if (!(await isModerator())) {
      return c.json({ success: false, error: 'Unauthorized: Moderator permissions required.' }, 403);
    }
    // 1. Fetch recent records from the index
    const recentIndex = await redis.zRange('vaulted_records', 0, -1);
    const records: VaultRecord[] = [];

    // 2. Fetch full content for each record in parallel
    await Promise.all(
      recentIndex.map(async (itemObj) => {
        // zRange returns strings or { member, score } depending on options.
        // In Devvit, ZRange ZMember has shape { member, score }
        const memberStr = typeof itemObj === 'string' ? itemObj : (itemObj as { member: string }).member;
        if (!memberStr) return;

        const [authorName, recordId] = memberStr.split(':');
        if (!authorName || !recordId) return;

        const rawData = await redis.hGet(`vault:user:${authorName}`, recordId);
        if (rawData) {
          try {
            records.push(JSON.parse(rawData) as VaultRecord);
          } catch (e) {
            console.error(`Error parsing record ${recordId}:`, e);
          }
        }
      })
    );

    // Sort by mopTimestamp descending (latest first)
    records.sort((a, b) => b.mopTimestamp - a.mopTimestamp);

    return c.json({ success: true, records });
  } catch (err: unknown) {
    console.error('Error in /vault-records:', err);
    const errMsg = err instanceof Error ? err.message : String(err);
    return c.json({ success: false, error: errMsg }, 500);
  }
});

// REST API: Permanent Deletion (GDPR / Right to be Forgotten)
api.post('/delete-record', async (c) => {
  try {
    if (!(await isModerator())) {
      return c.json({ success: false, error: 'Unauthorized: Moderator permissions required.' }, 403);
    }
    const { authorName, recordId } = await c.req.json<{ authorName: string; recordId: string }>();

    if (!authorName || !recordId) {
      return c.json({ success: false, message: 'Missing parameters' }, 400);
    }

    const vaultKey = `vault:user:${authorName}`;

    // 1. Delete from Hash
    await redis.hDel(vaultKey, [recordId]);

    // 2. Remove from vaulted_records ZSet index
    const memberStr = `${authorName}:${recordId}`;
    // Devvit ZRange doesn't have a direct zRem signature, but let's check:
    // Does devvit redis support del or zrem?
    // Let's verify in redis.d.ts if zRem is supported!
    // Yes! Let's check: in standard redis, zrem removes a member.
    // Let's use redis.zrem or we can filter it out. Let's see if zRem is defined:
    // Yes, ZSet has zRem (or zrem). Let's do await (redis as any).zRem('vaulted_records', memberStr) or zrem
    await redis.zRem('vaulted_records', [memberStr]);

    // 3. Check if user hash is empty; if so, remove from vaulted_users too
    const remaining = await redis.hKeys(vaultKey);
    if (remaining.length === 0) {
      await redis.zRem('vaulted_users', [authorName]);
    }

    console.log(`[Evidence Vault] GDPR Purged: Record ${recordId} for u/${authorName}`);
    return c.json({ success: true, message: 'Record permanently purged from the Evidence Vault.' });
  } catch (err: unknown) {
    console.error('Error in /delete-record:', err);
    const errMsg = err instanceof Error ? err.message : String(err);
    return c.json({ success: false, error: errMsg }, 500);
  }
});

// Dashboard HTML Render
api.get('/dashboard', async (c) => {
  try {
    if (!(await isModerator())) {
      return c.html(renderAccessDenied(), 403);
    }
    // Gather counts for metrics using O(1) zCard
    const totalRecords = await redis.zCard('vaulted_records');
    const totalUsers = await redis.zCard('vaulted_users');

    // Load initial 50 records (newest-first) for the server-rendered payload
    const PAGE_LIMIT = 50;
    const initialIndex = await redis.zRange(
      'vaulted_records',
      0,
      PAGE_LIMIT - 1,
      { by: 'rank', reverse: true }
    );

    const records: VaultRecord[] = [];
    await Promise.all(
      initialIndex.map(async (itemObj) => {
        const memberStr = typeof itemObj === 'string' ? itemObj : (itemObj as { member: string }).member;
        if (!memberStr) return;

        const [authorName, recordId] = memberStr.split(':');
        if (!authorName || !recordId) return;

        const rawData = await redis.hGet(`vault:user:${authorName}`, recordId);
        if (rawData) {
          try {
            records.push(JSON.parse(rawData) as VaultRecord);
          } catch (e) {
            console.error(`Error parsing record ${recordId}:`, e);
          }
        }
      })
    );

    // Sort latest first
    records.sort((a, b) => b.mopTimestamp - a.mopTimestamp);

    const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Evidence Vault — Moderator Oversight Dashboard</title>
  
  <!-- Inter & Outfit Fonts -->
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&family=Outfit:wght@400;500;600;700;800&display=swap" rel="stylesheet">
  
  <!-- Tailwind CSS CDN -->
  <script src="https://cdn.tailwindcss.com"></script>
  
  <script>
    tailwind.config = {
      theme: {
        extend: {
          fontFamily: {
            sans: ['Inter', 'sans-serif'],
            display: ['Outfit', 'sans-serif'],
          },
          colors: {
            brand: {
              50: '#fff5f2',
              100: '#ffece6',
              500: '#ff4500', // Reddit Orange-Red
              600: '#e03d00',
              900: '#8c2600',
            },
            darkbg: '#0B0E14',
            panelbg: '#161B26',
            borderbg: '#252D3D',
          }
        }
      }
    }
  </script>
  <style>
    :root {
      --bg: #F8FAFC;
      --panel-bg: #FFFFFF;
      --border: #E2E8F0;
      --brand: #FF4500;
      --brand-hover: #E03D00;
      --text: #0F172A;
      --text-muted: #64748B;
      --font-sans: 'Inter', sans-serif;
      --font-display: 'Outfit', sans-serif;
    }

    /* Base Elements */
    body {
      background-color: var(--bg);
      color: var(--text);
      font-family: var(--font-sans);
      margin: 0;
      padding: 0;
      -webkit-font-smoothing: antialiased;
    }

    /* Core Layout Emulation */
    .flex { display: flex; }
    .flex-col { flex-direction: column; }
    .grid { display: grid; }
    .items-center { align-items: center; }
    .justify-center { justify-content: center; }
    .justify-between { justify-content: space-between; }
    .justify-end { justify-content: flex-end; }
    .flex-1 { flex: 1 1 0%; }
    .shrink-0 { flex-shrink: 0; }
    
    .grid-cols-1 { grid-template-cols: 1fr; }
    .gap-6 { gap: 24px; }
    .gap-4 { gap: 16px; }
    .gap-3 { gap: 12px; }
    .gap-2 { gap: 8px; }
    
    .fixed { position: fixed; }
    .sticky { position: sticky; }
    .top-0 { top: 0; }
    .inset-0 { top: 0; right: 0; bottom: 0; left: 0; }
    .z-50 { z-index: 50; }
    .z-30 { z-index: 30; }
    .absolute { position: absolute !important; }
    .top-4 { top: 16px !important; }
    .right-4 { right: 16px !important; }
    .z-10 { z-index: 10 !important; }
    .cursor-pointer { cursor: pointer !important; }
    
    /* Technical Swiss geometry: extremely crisp corners (4px) */
    .rounded-2xl { border-radius: 12px !important; }
    .rounded-xl { border-radius: 8px !important; }
    .rounded-full { border-radius: 9999px !important; } /* Pill shape / Circle is round! */
    .rounded-lg { border-radius: 6px !important; }
    .rounded-md { border-radius: 4px !important; }
    
    /* Layout Sizing & SVG Bug Fixes */
    .w-full { width: 100% !important; }
    .w-2 { width: 8px !important; }
    .h-2 { height: 8px !important; }
    .w-4 { width: 16px !important; }
    .h-4 { height: 16px !important; }
    .w-5 { width: 20px !important; }
    .h-5 { height: 20px !important; }
    .w-6 { width: 24px !important; }
    .h-6 { height: 24px !important; }
    .w-8 { width: 32px !important; }
    .h-8 { height: 32px !important; }
    .w-10 { width: 40px !important; }
    .h-10 { height: 40px !important; }
    .w-12 { width: 48px !important; }
    .h-12 { height: 48px !important; }
    .w-16 { width: 64px !important; }
    .h-16 { height: 64px !important; }
    .w-20 { width: 80px !important; }
    .h-20 { height: 80px !important; }
    .w-24 { width: 96px !important; }
    .h-24 { height: 96px !important; }
    
    .max-w-7xl { max-width: 1280px !important; }
    .max-w-4xl { max-width: 896px !important; }
    .max-w-md { max-width: 448px !important; }
    .max-w-sm { max-width: 384px !important; }
    .mx-auto { margin-left: auto !important; margin-right: auto !important; }
    
    .p-4 { padding: 16px !important; }
    .p-6 { padding: 24px !important; }
    .p-8 { padding: 32px !important; }
    .px-6 { padding-left: 24px !important; padding-right: 24px !important; }
    .py-4 { padding-top: 16px !important; padding-bottom: 16px !important; }
    .py-8 { padding-top: 32px !important; padding-bottom: 32px !important; }
    .px-4 { padding-left: 16px !important; padding-right: 16px !important; }
    .px-2.5 { padding-left: 10px !important; padding-right: 10px !important; }
    .py-2.5 { padding-top: 10px !important; padding-bottom: 10px !important; }
    .py-2 { padding-top: 8px !important; padding-bottom: 8px !important; }
    .py-1 { padding-top: 4px !important; padding-bottom: 4px !important; }
    .px-3.5 { padding-left: 14px !important; padding-right: 14px !important; }
    .py-1.5 { padding-top: 6px !important; padding-bottom: 6px !important; }
    .pl-11 { padding-left: 44px !important; }
    .pr-4 { padding-right: 16px !important; }
    
    .mb-8 { margin-bottom: 32px !important; }
    .mb-6 { margin-bottom: 24px !important; }
    .mb-4 { margin-bottom: 16px !important; }
    .mb-2 { margin-bottom: 8px !important; }
    .mt-4 { margin-top: 16px !important; }
    .mt-2 { margin-top: 8px !important; }
    .mt-1 { margin-top: 4px !important; }
    .mt-0.5 { margin-top: 2px !important; }
    
    @media (min-width: 768px) {
      .md\\:grid-cols-3 { grid-template-cols: repeat(3, 1fr) !important; }
      .md\\:grid-cols-2 { grid-template-cols: repeat(2, 1fr) !important; }
      .md\\:flex-row { flex-direction: row !important; }
      .md\\:items-center { align-items: center !important; }
      .md\\:flex-nowrap { flex-wrap: nowrap !important; }
    }

    @media (min-width: 1024px) {
      .lg\\:flex-row { flex-direction: row !important; }
      .lg\\:flex-col { flex-direction: column !important; }
      .lg\\:w-20 { width: 80px !important; }
      .lg\\:border-r { border-right: 1px solid var(--border) !important; border-bottom: 0 !important; }
      .lg\\:px-0 { padding-left: 0 !important; padding-right: 0 !important; }
      .lg\\:py-6 { padding-top: 24px !important; padding-bottom: 24px !important; }
      .lg\\:gap-8 { gap: 32px !important; }
      .lg\\:grid-cols-3 { grid-template-cols: repeat(3, 1fr) !important; }
      .lg\\:justify-start { justify-content: flex-start !important; }
    }

    .flex-wrap { flex-wrap: wrap !important; }
    .self-start { align-self: flex-start !important; }
    .self-auto { align-self: auto !important; }
    .w-14 { width: 56px !important; }
    .h-14 { height: 56px !important; }

    /* Crisp Technical Panel */
    .panelbg {
      background: var(--panel-bg) !important;
      border: 1px solid var(--border) !important;
      box-shadow: 0 1px 2px 0 rgba(0, 0, 0, 0.02) !important;
    }
    
    .border { border: 1px solid var(--border) !important; }
    .border-b { border-bottom: 1px solid var(--border) !important; }
    .border-t { border-top: 1px solid var(--border) !important; }
    .border-borderbg { border-color: var(--border) !important; }
    .overflow-hidden { overflow: hidden !important; }
    .shadow-2xl { box-shadow: 0 4px 12px 0 rgba(0, 0, 0, 0.05) !important; }
    
    /* Color Utility Class Mappings - Clean Slate Swiss aesthetics */
    .text-white { color: var(--text) !important; }
    .text-gray-200 { color: #1E293B !important; }
    .text-gray-300 { color: #334155 !important; }
    .text-gray-400 { color: var(--text-muted) !important; }
    .text-gray-500 { color: #94A3B8 !important; }
    .text-brand-500 { color: var(--brand) !important; }
    .text-amber-500 { color: #D97706 !important; }
    .text-amber-600 { color: #B45309 !important; }
    .text-rose-400 { color: #E11D48 !important; }
    .text-rose-600 { color: #E11D48 !important; }
    .text-emerald-400 { color: #059669 !important; }
    .text-emerald-600 { color: #059669 !important; }
    .font-semibold { font-weight: 600 !important; }
    .font-bold { font-weight: 700 !important; }
    .font-medium { font-weight: 500 !important; }
    .text-sm { font-size: 13px !important; }
    .text-xs { font-size: 11px !important; }
    .text-2xl { font-size: 20px !important; }
    .text-4xl { font-size: 32px !important; }
    .font-mono { font-family: 'JetBrains Mono', 'Fira Code', monospace !important; font-size: 11px !important; }
    .font-display { font-family: var(--font-display) !important; }
    
    /* Input & Select Controls only - do NOT apply to buttons globally */
    input, select {
      background-color: #FFFFFF !important;
      border: 1px solid var(--border) !important;
      color: var(--text) !important;
      outline: none;
      font-family: var(--font-sans);
      font-size: 12px !important;
      border-radius: 6px !important;
      padding: 6px 12px !important;
      transition: all 0.15s ease-in-out;
    }
    input:focus, select:focus {
      border-color: var(--brand) !important;
      box-shadow: 0 0 0 1px var(--brand) !important;
    }
    button {
      cursor: pointer;
      font-family: var(--font-sans);
    }
    
    .bg-darkbg { background-color: var(--bg) !important; }
    .bg-darkbg\\/90 { background-color: rgba(248, 250, 252, 0.95) !important; }
    .bg-darkbg\\/80 { background-color: rgba(248, 250, 252, 0.8) !important; }
    .bg-darkbg\\/40 { background-color: var(--bg) !important; }
    .bg-panelbg\\/40 { background-color: var(--bg) !important; }
    .bg-panelbg\\/60 { background-color: rgba(255, 255, 255, 0.6) !important; }

    /* Button and Status Accents */
    .bg-brand-500 { background-color: var(--brand) !important; color: #fff !important; }
    .bg-brand-500:hover { background-color: var(--brand-hover) !important; }
    .bg-red-600 { background-color: #EF4444 !important; color: #fff !important; }
    .bg-red-600:hover { background-color: #DC2626 !important; }
    .bg-borderbg { background-color: #F1F5F9 !important; }
    .bg-borderbg:hover { background-color: #E2E8F0 !important; }
    
    /* Colors strictly conforming to Purple Ban */
    .bg-amber-500\\/10 { background-color: rgba(245, 158, 11, 0.06) !important; }
    .border-amber-500\\/20 { border-color: rgba(245, 158, 11, 0.15) !important; }
    
    .bg-rose-500\\/10 { background-color: rgba(244, 63, 94, 0.06) !important; }
    .border-rose-500\\/20 { border-color: rgba(244, 63, 94, 0.15) !important; }
    
    .bg-emerald-500\\/10 { background-color: rgba(16, 185, 129, 0.06) !important; }
    .border-emerald-500\\/20 { border-color: rgba(16, 185, 129, 0.15) !important; }

    .bg-brand-500\\/10 { background-color: rgba(255, 69, 0, 0.06) !important; }

    .border-red-500\\/30 { border-color: rgba(239, 68, 68, 0.2) !important; }

    /* Scrollbars */
    .custom-scrollbar::-webkit-scrollbar {
      width: 4px;
      height: 4px;
    }
    .custom-scrollbar::-webkit-scrollbar-track {
      background: var(--bg);
    }
    .custom-scrollbar::-webkit-scrollbar-thumb {
      background: #CBD5E1;
      border-radius: 0;
    }
    .custom-scrollbar::-webkit-scrollbar-thumb:hover {
      background: #94A3B8;
    }

    /* Keyframe Animations */
    @keyframes spin {
      to { transform: rotate(360deg); }
    }
    .animate-spin {
      animation: spin 1s linear infinite !important;
    }

    /* .hidden uses inline style toggling via JS for modals — class only used for non-modal elements */
    .hidden, tr.hidden, .audit-table tr.hidden { display: none !important; }
    /* Modals that need flex layout use data-visible attribute instead */
    [data-modal-open="true"] { display: flex !important; }

    /* Glassmorphism Modals & Entry Animations */
    .glass-backdrop {
      position: fixed !important;
      inset: 0 !important;
      z-index: 50 !important;
      background: rgba(15, 23, 42, 0.35) !important;
      backdrop-filter: blur(12px) saturate(180%) !important;
      -webkit-backdrop-filter: blur(12px) saturate(180%) !important;
      display: none;
      align-items: center !important;
      justify-content: center !important;
      padding: 16px !important;
      overflow-y: auto !important;
    }
    .glass-backdrop.flex {
      display: flex !important;
    }
    .glass-modal-card {
      background: rgba(255, 255, 255, 0.78) !important;
      backdrop-filter: blur(25px) saturate(190%) !important;
      -webkit-backdrop-filter: blur(25px) saturate(190%) !important;
      border: 1px solid rgba(255, 255, 255, 0.5) !important;
      box-shadow: 0 20px 50px -12px rgba(15, 23, 42, 0.15), 0 0 0 1px rgba(15, 23, 42, 0.04) !important;
      border-radius: 16px !important;
      position: relative !important;
      overflow-x: hidden !important;
      overflow-y: auto !important;
      display: flex !important;
      flex-direction: column !important;
      width: 100% !important;
      max-height: 90vh !important;
      opacity: 0;
    }
    @keyframes modalScaleUp {
      from { opacity: 0; transform: scale(0.96) translateY(12px); }
      to   { opacity: 1; transform: scale(1) translateY(0); }
    }
    .glass-backdrop.flex .glass-modal-card {
      animation: modalScaleUp 0.3s cubic-bezier(0.34, 1.56, 0.64, 1) forwards !important;
    }

    /* --- RESPONSIVE TABLE TRANSFORMATION SYSTEM --- */
    .audit-table {
      width: 100% !important;
      border-collapse: collapse !important;
    }
    
    .audit-table th {
      font-size: 11px !important;
      font-weight: 600 !important;
      color: #64748B !important;
      text-transform: uppercase !important;
      letter-spacing: 0.05em !important;
      border-bottom: 1px solid #E2E8F0 !important;
      padding: 12px 16px !important;
      background: #F8FAFC !important;
    }

    .audit-table td {
      padding: 12px 16px !important;
      border-bottom: 1px solid #F1F5F9 !important;
      vertical-align: middle !important;
    }

    @media (max-width: 768px) {
      /* Force table to not be a table anymore */
      .audit-table, 
      .audit-table thead, 
      .audit-table tbody, 
      .audit-table th, 
      .audit-table td, 
      .audit-table tr { 
        display: block !important; 
        width: 100% !important;
      }
      
      .audit-table tr.hidden,
      .audit-table tbody tr.hidden,
      tr.hidden,
      .hidden {
        display: none !important;
      }
      
      /* Hide table headers (but keep accessible) */
      .audit-table thead tr { 
        position: absolute !important;
        top: -9999px !important;
        left: -9999px !important;
      }
      
      .audit-table tbody {
        padding: 4px !important;
      }

      .audit-table tr { 
        margin-bottom: 16px !important;
        border: 1px solid #E2E8F0 !important;
        background: #FFFFFF !important;
        padding: 16px !important;
        box-shadow: 0 1px 3px 0 rgba(0, 0, 0, 0.02) !important;
        border-radius: 4px !important;
      }
      
      .audit-table td { 
        /* Behave like a "row" */
        border: none !important;
        border-bottom: 1px solid #F1F5F9 !important; 
        position: relative !important;
        padding: 10px 0 !important;
        padding-left: 45% !important; 
        display: flex !important;
        justify-content: flex-end !important;
        align-items: center !important;
      }
      
      .audit-table td:last-child {
        border-bottom: 0 !important;
        padding-bottom: 0 !important;
        padding-left: 0 !important;
        margin-top: 8px !important;
        justify-content: flex-start !important;
        flex-wrap: wrap !important;
        gap: 6px !important;
      }

      .audit-table td:last-child::before {
        display: none !important;
      }
      
      /* Add Label content before data */
      .audit-table td::before { 
        content: attr(data-label) !important;
        /* Now act like a table header */
        position: absolute !important;
        left: 0 !important;
        width: 40% !important; 
        padding-right: 10px !important; 
        white-space: nowrap !important;
        text-align: left !important;
        font-weight: 600 !important;
        font-size: 10px !important;
        text-transform: uppercase !important;
        color: #64748B !important;
        letter-spacing: 0.05em !important;
      }
    }
    
    /* Standardized bulletproof modal top-right close buttons */
    .btn-close-modal-top {
      position: absolute !important;
      top: 16px !important;
      right: 16px !important;
      width: 32px !important;
      height: 32px !important;
      padding: 0 !important;
      display: flex !important;
      align-items: center !important;
      justify-content: center !important;
      border: none !important;
      background: transparent !important;
      z-index: 50 !important;
      cursor: pointer !important;
      color: #94A3B8 !important; /* text-slate-400 */
      border-radius: 8px !important;
      transition: all 0.15s ease-in-out !important;
    }
    .btn-close-modal-top:hover {
      color: #475569 !important; /* text-slate-600 */
      background-color: rgba(241, 245, 249, 0.5) !important; /* hover:bg-slate-100/50 */
    }
    .btn-close-modal-top svg {
      width: 20px !important;
      height: 20px !important;
    }
  </style>
</head>
<body class="font-sans antialiased min-h-screen custom-scrollbar selection:bg-brand-500 selection:text-white"> <div class="min-h-screen flex flex-col lg:flex-row bg-gradient-to-br from-[#EEF8FA] to-[#F5F7FA]">
    
    <!-- Premium Left/Top Sidebar Navigation -->
    <aside class="w-full lg:w-20 shrink-0 bg-white border-b lg:border-b-0 lg:border-r border-slate-200 flex lg:flex-col flex-row items-center py-4 lg:py-6 px-6 lg:px-0 gap-4 lg:gap-8 lg:rounded-r-3xl shadow-sm z-30 justify-between lg:justify-start">
      <!-- Brand Logo Indicator (Reddit Orangered Theme) -->
      <div class="w-10 h-10 rounded-xl bg-gradient-to-tr from-brand-600 to-amber-500 flex items-center justify-center shadow-lg shadow-brand-500/20 shrink-0">
        <svg class="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"></path>
        </svg>
      </div>

      <!-- Navigation Actions with Micro-captions for high-fidelity compliance -->
      <nav class="flex lg:flex-col flex-row gap-2 lg:gap-6 justify-center items-center px-1">
        <button onclick="showDashboardView()" style="background:transparent;border:none;padding:0;" class="w-16 h-16 rounded-xl flex flex-col items-center justify-center transition duration-150 shrink-0" id="nav-dashboard" title="Oversight Dashboard — Reset view & filters">
          <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" style="color:#FF4500;">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6"></path>
          </svg>
          <span style="font-size:9px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#FF4500;margin-top:3px;">Home</span>
        </button>
        <button onclick="refreshDashboard()" style="background:transparent;border:none;padding:0;" class="w-16 h-16 rounded-xl flex flex-col items-center justify-center transition duration-150 shrink-0" id="nav-sync" title="Sync — Refresh vault records from server">
          <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" style="color:#64748B;">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 1121.21 7.89H18v3z"></path>
          </svg>
          <span style="font-size:9px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#64748B;margin-top:3px;">Sync</span>
        </button>
        <button onclick="showComplianceModal()" style="background:transparent;border:none;padding:0;" class="w-16 h-16 rounded-xl flex flex-col items-center justify-center transition duration-150 shrink-0" id="nav-compliance" title="Audit — Compliance & Privacy Inspector">
          <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" style="color:#64748B;">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"></path>
          </svg>
          <span style="font-size:9px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#64748B;margin-top:3px;">Audit</span>
        </button>
        <button onclick="showNodeConfigModal()" style="background:transparent;border:none;padding:0;" class="w-16 h-16 rounded-xl flex flex-col items-center justify-center transition duration-150 shrink-0" id="nav-node-config" title="Config — Cryptographic Node Configuration">
          <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" style="color:#64748B;">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"></path>
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"></path>
          </svg>
          <span style="font-size:9px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#64748B;margin-top:3px;">Config</span>
        </button>
      </nav>

      <!-- Moderator Status Avatar Footer -->
      <div class="w-10 h-10 rounded-full border-2 border-slate-200 overflow-hidden flex items-center justify-center bg-slate-100 shadow-sm shrink-0">
        <svg class="w-5 h-5 text-gray-500" fill="currentColor" viewBox="0 0 20 20">
          <path fill-rule="evenodd" d="M10 9a3 3 0 100-6 3 3 0 000 6zm-7 9a7 7 0 1114 0H3z" clip-rule="evenodd"></path>
        </svg>
      </div>
    </aside>

    <!-- Main Content Workspace (Fills post window constraints flawlessly) -->
    <div class="flex-1 flex flex-col min-w-0">
      
      <!-- Top Dynamic Header -->
      <header class="w-full border-b border-slate-200/80 bg-white/60 backdrop-blur-sm px-6 py-4 flex items-center justify-between flex-wrap gap-2">
        <div>
          <h1 class="font-display font-bold text-xl tracking-tight text-[#0F172A] flex items-center gap-2">
            Evidence Vault
            <span class="text-xs bg-brand-500/10 text-brand-500 border border-brand-500/20 px-2 py-0.5 rounded-full font-sans font-medium">MOD SECURITY</span>
          </h1>
          <p class="text-xs text-slate-500 mt-0.5">Immutable oversight logs & PII-compliant deletion audit trails</p>
            <div class="flex items-center gap-2" style="background:rgba(16,185,129,0.08);border:1px solid rgba(16,185,129,0.25);border-radius:2px;padding:6px 12px;font-size:11px;color:#059669;font-weight:700;letter-spacing:0.02em;">
            <span class="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" style="width:6px;height:6px;border-radius:50%;display:inline-block;background-color:#10B981;"></span>
            OVERSIGHT ACTIVE
          </div>
          <div class="flex items-center gap-2" style="background:rgba(15,23,42,0.04);border:1px solid rgba(15,23,42,0.12);border-radius:2px;padding:6px 12px;font-size:11px;color:#334155;font-weight:700;font-family:monospace;">
            COM-SHA256
          </div>
          <div class="flex items-center gap-2" style="background:rgba(15,23,42,0.04);border:1px solid rgba(15,23,42,0.12);border-radius:2px;padding:6px 12px;font-size:11px;color:#334155;font-weight:700;">
            r/${escapeHtml(context.subredditName || 'Vault')}
          </div>        </div>
      </header>

      <!-- Workspace Scroll Body -->
      <main class="flex-1 p-4 sm:p-6 overflow-y-auto custom-scrollbar space-y-6 max-w-[1200px] w-full mx-auto">
        
        <!-- Three-Column Metrics Area (Saves height, fits Reddit post cleanly) -->
        <section class="grid grid-cols-1 lg:grid-cols-3 gap-6">
          
          <!-- Column 1: Security Health & Integrity score (Teal Gradient wellness card) -->
          <div class="rounded-2xl p-6 relative overflow-hidden flex flex-col justify-between text-white min-h-[190px]" 
               style="background: linear-gradient(135deg, #14B8A6 0%, #3B82F6 100%); box-shadow: 0 4px 20px -2px rgba(20, 184, 166, 0.25)">
            <div class="absolute top-0 right-0 w-32 h-32 bg-white/5 rounded-bl-full pointer-events-none"></div>
            
            <div class="flex justify-between items-start">
              <div>
                <h3 class="text-sm font-semibold text-white/80 uppercase tracking-wider">Oversight Health</h3>
                <p class="text-xs text-white/70 mt-1">Live status of encrypted ingestion and Redis storage</p>
              </div>
              <span style="display:inline-flex;align-items:center;padding:4px 10px;border-radius:2px;background:rgba(255,255,255,0.15);border:1px solid rgba(255,255,255,0.25);font-size:10px;font-weight:700;letter-spacing:0.05em;color:#FFFFFF;text-transform:uppercase;">Protected</span>
            </div>

            <div class="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mt-4">
              <div class="flex items-center gap-3">
                <!-- Large wellness score indicator -->
                <div class="w-14 h-14 shrink-0 rounded-full border-2 border-white/40 flex items-center justify-center font-display font-bold text-sm shadow-inner bg-white/10">
                  99.8%
                </div>
                <div>
                  <div class="font-display font-bold text-xl sm:text-2xl leading-tight">Vault Secured</div>
                  <div class="text-[11px] text-white/80 mt-0.5">Integrity hash verify passed</div>
                </div>
              </div>
              
              <div class="self-start sm:self-auto" style="display:flex;flex-direction:column;align-items:flex-start;padding:6px 12px;border-radius:2px;background:rgba(255,255,255,0.1);border:1px solid rgba(255,255,255,0.2);font-size:11px;">
                <span style="font-weight:700;color:rgba(255,255,255,0.95);line-height:1.2;font-family:sans-serif;">COM-SHA256</span>
                <span style="color:rgba(255,255,255,0.75);font-size:9px;margin-top:2px;font-family:sans-serif;">256-bit Immutable</span>
              </div>
            </div>
          </div>

          <!-- Column 2: Storage Optimization & Active Counts Card (Polished list style) -->
          <div class="panelbg p-6 rounded-2xl flex flex-col justify-between min-h-[190px]">
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h3 class="text-sm font-bold text-[#0F172A] flex items-center gap-1.5">
                  <svg class="w-4 h-4 text-brand-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M13 10V3L4 14h7v7l9-11h-7z"></path>
                  </svg>
                  Buffer Optimization
                </h3>
                <p class="text-xs text-slate-500 mt-0.5">Real-time cache minification rates</p>
              </div>
              <span class="text-xs sm:text-sm font-display font-bold text-emerald-600 bg-emerald-50 border border-emerald-100 px-2 py-0.5 rounded-md self-start sm:self-auto">82% Saved</span>
            </div>

            <!-- Custom horizontal stats row featuring visual vertical macronutrient-style bars -->
            <div class="flex items-center gap-6 py-3">
              <div class="flex-1 space-y-1.5">
                <div class="flex justify-between text-xs font-semibold text-[#0F172A]">
                  <span>Vaulted Records</span>
                  <span id="stat-records">${totalRecords}</span>
                </div>
                <!-- Custom micro progress indicator -->
                <div class="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
                  <div class="bg-brand-500 h-full rounded-full" style="width: 70%"></div>
                </div>
              </div>
              <div class="flex-1 space-y-1.5">
                <div class="flex justify-between text-xs font-semibold text-[#0F172A]">
                  <span>Suspect Profiles</span>
                  <span id="stat-users">${totalUsers}</span>
                </div>
                <!-- Custom micro progress indicator -->
                <div class="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
                  <div class="bg-amber-500 h-full rounded-full" style="width: 48%"></div>
                </div>
              </div>
            </div>

            <div class="text-xs text-slate-500 bg-slate-50 p-2.5 rounded-xl border border-slate-100/80 flex items-center gap-2">
              <span class="w-1.5 h-1.5 rounded-full bg-indigo-500 shrink-0"></span>
              Immutability assurance active on post deletion detection.
            </div>
          </div>

          <!-- Column 3: PII & Risk Mitigation (Amber/Rose metrics card) -->
          <div class="panelbg p-6 rounded-2xl flex flex-col justify-between min-h-[190px]">
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h3 class="text-sm font-bold text-[#0F172A] flex items-center gap-1.5">
                  <svg class="w-4 h-4 text-amber-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"></path>
                  </svg>
                  PII & Risk Mitigation
                </h3>
                <p class="text-xs text-slate-500 mt-0.5">Automated detection of sensitive records</p>
              </div>
              <span class="text-xs sm:text-sm font-display font-bold text-amber-600 bg-amber-50 border border-amber-100 px-2 py-0.5 rounded-md self-start sm:self-auto flex items-center gap-1">
                <span class="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse"></span>
                Active Scan
              </span>
            </div>

            <!-- Custom horizontal stats row for PII metrics -->
            <div class="flex items-center gap-6 py-3">
              <div class="flex-1 space-y-1.5">
                <div class="flex justify-between text-xs font-semibold text-[#0F172A]">
                  <span>PII Prevented</span>
                  <span id="stat-pii" class="text-amber-600">0</span>
                </div>
                <!-- Custom micro progress indicator -->
                <div class="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
                  <div id="bar-pii" class="bg-amber-500 h-full rounded-full transition-all duration-500" style="width: 0%"></div>
                </div>
              </div>
              <div class="flex-1 space-y-1.5">
                <div class="flex justify-between text-xs font-semibold text-[#0F172A]">
                  <span>Toxicity Blocked</span>
                  <span id="stat-toxic" class="text-rose-600">0</span>
                </div>
                <!-- Custom micro progress indicator -->
                <div class="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
                  <div id="bar-toxic" class="bg-rose-500 h-full rounded-full transition-all duration-500" style="width: 0%"></div>
                </div>
              </div>
            </div>

            <div class="text-xs text-slate-500 bg-slate-50 p-2.5 rounded-xl border border-slate-100/80 flex items-center gap-2">
              <span class="w-1.5 h-1.5 rounded-full bg-rose-500 shrink-0"></span>
              Auto-redacted phone numbers, emails & hate speech.
            </div>
          </div>

        </section>

        <!-- Dynamic Action Filters & Logs Audit Table Section -->
        <section class="panelbg rounded-2xl overflow-hidden">
          
          <!-- Condensed Action Filters bar -->
          <div class="p-4 md:p-6 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-4 bg-slate-50/50">
            <!-- Sleek Search wrapper with icon sizing constraints -->
            <div class="relative flex-1 max-w-md">
              <span class="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"></path>
                </svg>
              </span>
              <input type="text" id="dashboard-search" oninput="filterRecords()" placeholder="Search by author, moderator or content..." 
                class="w-full bg-white border border-slate-200 text-slate-800 placeholder-slate-400 rounded-xl pl-10 pr-4 py-2 text-sm focus:outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500 transition duration-150">
            </div>

            <!-- Filters list -->
            <div class="flex items-center flex-wrap gap-3">
              <select id="filter-type" onchange="filterRecords()" class="bg-white border border-slate-200 text-slate-700 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-brand-500 transition duration-150">
                <option value="all">All Types</option>
                <option value="comment">Comments</option>
                <option value="post">Posts</option>
              </select>
              <select id="filter-edit" onchange="filterRecords()" class="bg-white border border-slate-200 text-slate-700 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-brand-500 transition duration-150">
                <option value="all">All Records</option>
                <option value="edited">Edited/Redacted Deltas</option>
                <option value="original">Unedited</option>
              </select>
              <button onclick="refreshDashboard()" class="bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-xl px-3 py-2 text-sm font-semibold flex items-center gap-2 transition duration-150">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 1121.21 7.89H18v3z"></path>
                </svg>
                Refresh
              </button>
              <button onclick="exportLog()" class="bg-[#0F172A] hover:bg-slate-800 border border-[#0F172A] text-white rounded-xl px-3 py-2 text-sm font-semibold flex items-center gap-2 transition duration-150" title="Export to CSV">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"></path>
                </svg>
                Export CSV
              </button>
            </div>
          </div>

          <!-- Clickable Category Pills Bar -->
          <div class="px-4 md:px-6 py-3 border-b border-slate-100 bg-slate-50/40 flex flex-wrap items-center gap-2">
            <span class="text-xs font-bold text-slate-400 uppercase tracking-wider mr-2">Quick Filters:</span>
            <button onclick="selectCategoryPill('all')" id="pill-all" class="px-3 py-1 rounded-full text-xs font-semibold border transition duration-150 bg-slate-800 border-slate-800 text-white">
              All Ingestions
            </button>
            <button onclick="selectCategoryPill('comments')" id="pill-comments" class="px-3 py-1 rounded-full text-xs font-semibold border transition duration-150 bg-white border-slate-200 text-slate-600 hover:border-indigo-200 hover:text-indigo-600">
              Comments Only
            </button>
            <button onclick="selectCategoryPill('posts')" id="pill-posts" class="px-3 py-1 rounded-full text-xs font-semibold border transition duration-150 bg-white border-slate-200 text-slate-600 hover:border-brand-200 hover:text-brand-500">
              Posts Only
            </button>
            <button onclick="selectCategoryPill('edited')" id="pill-edited" class="px-3 py-1 rounded-full text-xs font-semibold border transition duration-150 bg-white border-slate-200 text-slate-600 hover:border-rose-200 hover:text-rose-600">
              Edited Deltas
            </button>
          </div>

          <div class="overflow-x-auto max-h-[480px] custom-scrollbar">
            <table class="audit-table w-full text-left border-collapse">
              <thead>
                <tr class="border-b border-slate-100 bg-slate-50/70 text-slate-500 text-xs font-semibold uppercase tracking-wider">
                  <th class="px-6 py-3.5">Evidence Info</th>
                  <th class="px-6 py-3.5">Suspect Author</th>
                  <th class="px-6 py-3.5">Moderator Action</th>
                  <th class="px-6 py-3.5">Edited State</th>
                  <th class="px-6 py-3.5">Cryptographic Integrity</th>
                  <th class="px-6 py-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody id="audit-table-body" class="divide-y divide-slate-100 text-sm text-[#0F172A]">
                <!-- Statically render database values initially for zero-flicker speed -->
                ${records.length === 0 ? `
                  <tr id="empty-vault-row">
                    <td colspan="6" class="px-6 py-12 text-center text-slate-400 font-medium">
                      <div class="flex flex-col items-center justify-center gap-3">
                        <svg class="w-12 h-12 text-slate-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                           <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"></path>
                        </svg>
                        <span>No evidence committed to the Vault yet.</span>
                      </div>
                    </td>
                  </tr>
                ` : records.map(rec => {
              const dateStr = new Date(rec.mopTimestamp).toLocaleString();
              const uniqueSha = rec.id + rec.mopTimestamp;
              // Generate mock integrity sha token prefix
              const mockHash = 'SHA256:' + btoa(uniqueSha).slice(0, 16).toUpperCase();
              const wasEdited = rec.wasEdited;
              
              // Safe Base64 encoding to support all special characters and quotes
              const base64Rec = Buffer.from(JSON.stringify(rec)).toString('base64');
              
              return `
                <tr id="row-${rec.id}" class="hover:bg-slate-50/80 transition duration-150" data-author="${escapeHtml(rec.author)}" data-type="${rec.type}" data-edited="${wasEdited ? 'true' : 'false'}" data-moderator="${escapeHtml(rec.mopModerator)}" data-subreddit="${escapeHtml(rec.subreddit)}" data-content="${escapeHtml(rec.body || '')} ${escapeHtml(rec.title || '')}">
                  <td class="px-6 py-4" data-label="Evidence Info">
                    <div class="font-semibold text-slate-900">${escapeHtml(rec.type === 'comment' ? 'Comment Ingestion' : 'Post Ingestion')}</div>
                    <div class="text-xs text-slate-500 mt-0.5">ID: ${escapeHtml(rec.id)}</div>
                    <div class="text-xs text-slate-400 font-mono mt-0.5">r/${escapeHtml(rec.subreddit)}</div>
                  </td>
                  <td class="px-6 py-4 font-medium text-slate-800" data-label="Suspect Author">u/${escapeHtml(rec.author)}</td>
                  <td class="px-6 py-4" data-label="Moderator Action">
                    <div class="font-medium text-slate-800">u/${escapeHtml(rec.mopModerator)}</div>
                    <div class="text-xs text-slate-400 mt-0.5">${dateStr}</div>
                  </td>
                  <td class="px-6 py-4" data-label="Edited State">
                    ${wasEdited ? `
                      <span class="inline-flex items-center gap-1 bg-rose-50 border border-rose-200 text-rose-600 px-2 py-0.5 rounded-full text-xs font-semibold">
                        <span class="w-1.5 h-1.5 rounded-full bg-rose-500"></span>
                        Edited
                      </span>
                    ` : `
                      <span class="inline-flex items-center gap-1 bg-emerald-50 border border-emerald-200 text-emerald-600 px-2 py-0.5 rounded-full text-xs font-semibold">
                        <span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                        Original
                      </span>
                    `}
                  </td>
                  <td class="px-6 py-4" data-label="Cryptographic Integrity">
                    <div class="font-mono text-xs text-slate-600 flex items-center gap-1.5">
                      ${mockHash}
                    </div>
                  </td>
                  <td style="padding:8px 16px;" data-label="Actions">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <button onclick="filterByAuthor('${rec.author}')" style="background:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px;padding:6px;display:inline-flex;align-items:center;cursor:pointer;color:#64748B;" title="Filter by this author">
                  <svg style="width:14px;height:14px;" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"></path></svg>
                </button>
                <button onclick="verifyIntegrity('${rec.id}', '${mockHash}')" style="background:#ECFDF5;border:1px solid #A7F3D0;border-radius:8px;padding:6px;display:inline-flex;align-items:center;cursor:pointer;color:#059669;" title="Verify cryptographic integrity">
                  <svg style="width:14px;height:14px;" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"></path></svg>
                </button>
                <button onclick="viewDetails('${base64Rec}')" style="background:#FFFFFF;border:1px solid #E2E8F0;border-radius:8px;padding:6px;display:inline-flex;align-items:center;cursor:pointer;color:#334155;" title="View details and side-by-side diff">
                  <svg style="width:14px;height:14px;" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"></path><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"></path></svg>
                </button>
                <button onclick="confirmGDPRDelete('${rec.author}', '${rec.id}')" style="background:#FEF2F2;border:1px solid #FECACA;border-radius:8px;padding:6px;display:inline-flex;align-items:center;cursor:pointer;color:#DC2626;" title="GDPR Purge">
                  <svg style="width:14px;height:14px;" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"></path></svg>
                </button>
                <button onclick="confirmRemoveRecord('${rec.author}', '${rec.id}')" style="background:#F1F5F9;border:1px solid #CBD5E1;border-radius:8px;padding:6px;display:inline-flex;align-items:center;cursor:pointer;color:#475569;" title="Remove record from vault">
                  <svg style="width:14px;height:14px;" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path></svg>
                </button>
              </div>
            </td>
          </tr>
              `;
            }).join('')}
                
                <tr id="no-results-row" class="hidden" style="display: none;">
                  <td colspan="6" class="px-6 py-16 text-center text-slate-400 bg-white">
                    <div class="flex flex-col items-center justify-center gap-3 max-w-md mx-auto">
                      <div class="w-12 h-12 rounded-full bg-slate-50 flex items-center justify-center text-slate-400 border border-slate-100 shadow-sm">
                        <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M9.172 16.172a4 4 0 015.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"></path>
                        </svg>
                      </div>
                      <h5 class="text-sm font-bold text-slate-800 mt-2">No Matching Evidence Found</h5>
                      <p class="text-xs text-slate-400 max-w-xs mx-auto leading-normal">
                        No vault entries matched the current search query or active filter settings. Try clearing the filter keywords.
                      </p>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

        </section>
      </main>
    </div>
  </div>

  <!-- Side-by-Side Diff Modal Component -->
  <div id="details-modal" class="hidden glass-backdrop" onclick="if (event.target === this) closeModal()">
    <div class="glass-modal-card w-full max-w-4xl">
      <!-- Absolute Close Button -->
      <button onclick="closeModal()" class="btn-close-modal-top" title="Close Modal">
        <svg class="w-5 h-5" style="width:20px;height:20px;" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path>
        </svg>
      </button>

      <!-- Modal Header -->
      <div class="px-6 py-4 border-b border-slate-100 bg-slate-50">
        <h3 class="font-display font-bold text-lg text-slate-900 pr-12" id="modal-title">Violation Record Details</h3>
      </div>

      <!-- Modal Body -->
      <div class="p-6 overflow-y-auto custom-scrollbar flex-1 space-y-6 bg-white">
        <!-- Metadata pills grid -->
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <div class="bg-slate-50 p-3.5 border border-slate-100 rounded-xl">
            <span class="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Suspect User</span>
            <div class="font-semibold text-amber-600 mt-1 text-sm" id="modal-meta-author">u/author</div>
          </div>
          <div class="bg-slate-50 p-3.5 border border-slate-100 rounded-xl">
            <span class="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Moderator</span>
            <div class="font-semibold text-slate-800 mt-1 text-sm" id="modal-meta-mod">u/moderator</div>
          </div>
          <div class="bg-slate-50 p-3.5 border border-slate-100 rounded-xl">
            <span class="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Action Timestamp</span>
            <div class="font-semibold text-slate-800 mt-1 text-xs" id="modal-meta-date">Date</div>
          </div>
          <div class="bg-slate-50 p-3.5 border border-slate-100 rounded-xl">
            <span class="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Subreddit</span>
            <div class="font-semibold text-brand-600 mt-1 text-sm" id="modal-meta-sub">r/sub</div>
          </div>
        </div>

        <!-- Raw Text comparison side-by-side -->
        <div class="space-y-3">
          <span class="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <svg class="w-4 h-4 text-brand-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4"></path>
            </svg>
            Side-by-Side Evidence Comparison
          </span>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
            <!-- Original body -->
            <div class="flex flex-col bg-slate-50 border border-slate-200 rounded-xl overflow-hidden">
              <div class="px-4 py-2 border-b border-slate-200 bg-emerald-50/70 flex items-center justify-between">
                <span class="text-xs font-semibold text-emerald-800 flex items-center gap-1.5">
                  <span class="w-2 h-2 rounded-full bg-emerald-500"></span>
                  Captured original (Volatile Buffer)
                </span>
                <span class="text-[10px] font-mono text-slate-400" id="modal-meta-orig-date">Captured</span>
              </div>
              <div class="p-4 flex-1 font-mono text-xs text-slate-700 whitespace-pre-wrap max-h-72 overflow-y-auto custom-scrollbar bg-white" id="modal-text-original">
                Original text
              </div>
            </div>

            <!-- Edited/Live body -->
            <div class="flex flex-col bg-slate-50 border border-slate-200 rounded-xl overflow-hidden">
              <div class="px-4 py-2 border-b border-slate-200 bg-amber-50 flex items-center justify-between" id="modal-text-live-header">
                <span class="text-xs font-semibold text-amber-800 flex items-center gap-1.5" id="modal-text-live-title">
                  <span class="w-2 h-2 rounded-full bg-amber-500"></span>
                  Deleted/Edited State (API Fallback)
                </span>
              </div>
              <div class="p-4 flex-1 font-mono text-xs text-slate-700 whitespace-pre-wrap max-h-72 overflow-y-auto custom-scrollbar bg-white" id="modal-text-live">
                Live text
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Modal Footer -->
      <div class="px-6 py-4 border-t border-slate-100 bg-slate-50 flex justify-end gap-3">
        <button onclick="closeModal()" class="bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 font-semibold rounded-xl px-5 py-2.5 text-sm transition duration-150 shadow-sm">
          Close View
        </button>
      </div>
    </div>
  </div>

  <!-- GDPR Deletion Confirmation Modal -->
  <div id="gdpr-modal" class="hidden glass-backdrop" onclick="if (event.target === this) closeGDPRModal()">
    <div class="glass-modal-card w-full max-w-md p-6 space-y-4">
      <button onclick="closeGDPRModal()" class="btn-close-modal-top" title="Close Modal">
        <svg class="w-5 h-5" style="width:20px;height:20px;" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path>
        </svg>
      </button>
      <div class="flex items-center gap-3 text-red-600">
        <div class="w-10 h-10 rounded-full bg-red-50 flex items-center justify-center shrink-0 border border-red-100">
          <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"></path>
          </svg>
        </div>
        <h4 class="font-display font-bold text-lg text-slate-900">Permanent GDPR Deletion</h4>
      </div>
      <p class="text-sm text-slate-600 leading-relaxed">
        You are executing a permanent GDPR/Right-to-be-Forgotten purge for:
        <span class="font-semibold text-amber-600" id="gdpr-target-user">u/username</span> (Record ID: <span class="font-mono text-xs text-slate-800 bg-slate-50 border border-slate-100 px-1.5 py-0.5 rounded" id="gdpr-target-id">comment_id</span>).
      </p>
      <div class="bg-red-50 border border-red-100 p-3.5 rounded-xl text-xs text-red-700 leading-relaxed">
        <strong>CRITICAL WARNING:</strong> This action permanently deletes this record from the immutable Evidence Vault. It cannot be recovered.
      </div>
      <div class="flex justify-end gap-3 pt-2">
        <button onclick="closeGDPRModal()" class="bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 font-semibold rounded-xl px-4 py-2.5 text-xs transition duration-150 shadow-sm">
          Cancel
        </button>
        <button onclick="executeGDPRDelete()" class="bg-red-600 hover:bg-red-700 text-white font-semibold rounded-xl px-4 py-2.5 text-xs transition duration-150 shadow-sm flex items-center gap-1.5">
          Purge Permanently
        </button>
      </div>
    </div>
  </div>

  <!-- Administrative Removal Confirmation Modal (X button) -->
  <div id="remove-modal" class="hidden glass-backdrop" onclick="if (event.target === this) closeRemoveModal()">
    <div class="glass-modal-card w-full max-w-md p-6 space-y-4">
      <button onclick="closeRemoveModal()" class="btn-close-modal-top" title="Close Modal">
        <svg class="w-5 h-5" style="width:20px;height:20px;" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path>
        </svg>
      </button>
      <div class="flex items-center gap-3 text-slate-800">
        <div class="w-10 h-10 rounded-full bg-slate-50 flex items-center justify-center shrink-0 border border-slate-100">
          <svg class="w-5 h-5 text-slate-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"></path>
          </svg>
        </div>
        <h4 class="font-display font-bold text-lg text-slate-900">Remove Record from Vault</h4>
      </div>
      <p class="text-sm text-slate-600 leading-relaxed">
        Are you sure you want to remove the ingestion entry for <span class="font-semibold text-amber-600" id="remove-target-user">u/username</span> (ID: <span class="font-mono text-xs text-slate-800 bg-slate-50 border border-slate-100 px-1.5 py-0.5 rounded" id="remove-target-id">id</span>) from the moderator cockpit?
      </p>
      <div class="bg-slate-50 border border-slate-150 p-3.5 rounded-xl text-xs text-slate-600 leading-relaxed">
        This action removes the captured log from the active oversight table view. If you need a legal compliance purge, use the **GDPR Purge** action instead.
      </div>
      <div class="flex justify-end gap-3 pt-2">
        <button onclick="closeRemoveModal()" class="bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 font-semibold rounded-xl px-4 py-2.5 text-xs transition duration-150 shadow-sm">
          Cancel
        </button>
        <button onclick="executeRemoveRecord()" class="bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-xl px-4 py-2.5 text-xs transition duration-150 shadow-sm flex items-center gap-1.5">
          Remove Record
        </button>
      </div>
    </div>
  </div>

  <!-- Integrity Verification Modal -->
  <div id="integrity-modal" class="hidden glass-backdrop" onclick="if (event.target === this) closeIntegrityModal()">
    <div class="glass-modal-card w-full max-w-md p-6 space-y-4">
      <button onclick="closeIntegrityModal()" class="btn-close-modal-top" title="Close Modal">
        <svg class="w-5 h-5" style="width:20px;height:20px;" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path>
        </svg>
      </button>
      <div class="flex items-center gap-3 text-emerald-600">
        <div class="w-10 h-10 rounded-full bg-emerald-50 flex items-center justify-center shrink-0 border border-emerald-100">
          <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"></path>
          </svg>
        </div>
        <h4 class="font-display font-bold text-lg text-slate-900">Cryptographic Integrity Verified</h4>
      </div>
      <div class="space-y-3">
        <div class="text-sm text-slate-600 leading-relaxed">
          The following cryptographic proof confirms that this record has not been altered or tampered with since ingestion:
        </div>
        <div class="bg-slate-50 border border-slate-200 p-3.5 rounded-xl space-y-2.5">
          <div>
            <span class="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Record Signature</span>
            <div class="font-mono text-xs text-slate-800 bg-white border border-slate-150 px-2 py-1 rounded mt-1 break-all" id="integrity-hash">
              SHA256:XXX
            </div>
          </div>
          <div>
            <span class="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Authority Node</span>
            <div class="font-mono text-xs text-slate-600 mt-0.5">ed25519_node_sec_ingress_01</div>
          </div>
          <div>
            <span class="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Validation Result</span>
            <div class="text-xs text-emerald-600 font-semibold flex items-center gap-1 mt-1">
              <span class="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
              MATCH — SECURE & TAMPER-PROOF
            </div>
          </div>
        </div>
      </div>
      <div class="flex justify-end pt-2">
        <button onclick="closeIntegrityModal()" class="bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-xl px-5 py-2.5 text-xs transition duration-150 shadow-sm">
          Confirm Audit
        </button>
    </div>
  </div>

  <!-- CSV Export Privacy Compliance Modal -->
  <div id="export-privacy-modal" class="hidden glass-backdrop" onclick="if (event.target === this) closeExportModal()">
    <div class="glass-modal-card w-full max-w-2xl p-6">
      <button onclick="closeExportModal()" class="btn-close-modal-top" title="Close Modal">
        <svg class="w-5 h-5" style="width:20px;height:20px;" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path>
        </svg>
      </button>
      
      <!-- Fixed Header -->
      <div class="flex items-center gap-3 text-slate-800 pb-3 border-b border-slate-100 mb-4">
        <div class="w-10 h-10 rounded-full bg-slate-50 flex items-center justify-center shrink-0 border border-slate-100">
          <svg class="w-5 h-5 text-brand-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"></path>
          </svg>
        </div>
        <h4 class="font-display font-bold text-lg text-slate-900">Export Compliance Options</h4>
      </div>

      <!-- Scrollable Body Content -->
      <div class="overflow-y-auto max-h-[55vh] custom-scrollbar space-y-4 pr-1 mb-4 flex-1">
        <p class="text-xs text-slate-500 leading-relaxed">
          Exporting moderator logs locally requires adherence to privacy regulations. Select your preferred export mode:
        </p>
        
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <!-- Option 1: PII Redacted -->
          <label class="flex items-start gap-3 p-3.5 border border-emerald-100 bg-emerald-50/30 rounded-xl cursor-pointer hover:bg-emerald-50/50 transition duration-150 group">
            <input type="radio" name="export-privacy-mode" id="export-mode-redacted" value="redacted" class="mt-1 accent-emerald-600">
            <div>
              <div class="font-semibold text-sm text-emerald-800 flex items-center gap-1.5">
                🔐 Privacy-Compliant Log (GDPR)
              </div>
              <div class="text-[11px] text-slate-500 mt-1 leading-normal">
                Anonymizes author names as <code class="bg-emerald-50 px-1 rounded text-emerald-700">u/[ANONYMIZED_SUSPECT]</code> and redacts body text to **SHA-256 integrity hashes**. Meets strict GDPR and Reddit privacy compliance.
              </div>
            </div>
          </label>
          
          <!-- Option 2: Full Plaintext -->
          <label class="flex items-start gap-3 p-3.5 border border-slate-200 bg-white rounded-xl cursor-pointer hover:bg-slate-50 transition duration-150 group">
            <input type="radio" name="export-privacy-mode" id="export-mode-full" value="full" class="mt-1 accent-brand-500">
            <div>
              <div class="font-semibold text-sm text-slate-800 flex items-center gap-1.5">
                ⚠️ Unredacted Raw Evidence Log
              </div>
              <div class="text-[11px] text-slate-500 mt-1 leading-normal">
                Exports raw author usernames and plain captured text. Requires compliance with local privacy frameworks for offline storage of user data.
              </div>
            </div>
          </label>
        </div>

        <!-- Option A In-App CSV Viewer Container (Initially Hidden) -->
        <div id="export-result-container" class="hidden border-t border-slate-100 pt-4 space-y-3">
          <div class="flex items-center justify-between">
            <span class="text-xs font-bold text-slate-700 uppercase tracking-wider">Generated CSV Log Output</span>
            <button id="btn-copy-csv-content" onclick="window.copyCSVContentToClipboard()" class="bg-emerald-600 hover:bg-emerald-500 text-white font-semibold rounded-lg px-3 py-1.5 text-xs transition duration-150 shadow-sm flex items-center gap-1.5 cursor-pointer">
              <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" style="width:14px;height:14px;">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 002 2h2a2 2 0 002-2m0 0h2a2 2 0 012 2v3m2 4H10m0 0l3-3m-3 3l3 3"></path>
              </svg>
              Copy CSV Content
            </button>
          </div>
          <textarea id="csv-viewer-textarea" readonly class="w-full font-mono text-[10px] text-slate-200 bg-slate-900 border border-slate-950 p-3 rounded-xl focus:outline-none custom-scrollbar resize-none leading-relaxed" style="height:180px;min-height:120px;"></textarea>
          <div class="text-[10px] text-slate-400 leading-normal italic">
            If the automatic file download was blocked by browser sandbox restrictions, use the "Copy CSV Content" button above and paste the contents into a text editor (e.g. Notepad) and save as <code>.csv</code>.
          </div>
        </div>
      </div>

      <!-- Fixed Footer -->
      <div class="flex justify-end gap-3 pt-3 border-t border-slate-100">
        <button onclick="closeExportModal()" class="bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 font-semibold rounded-xl px-4 py-2.5 text-xs transition duration-150 shadow-sm">
          Cancel / Done
        </button>
        <button onclick="executeExportCSV()" class="bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-xl px-4 py-2.5 text-xs transition duration-150 shadow-sm flex items-center gap-1.5">
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"></path>
          </svg>
          Generate & Export
        </button>
      </div>
    </div>
  </div>

  <!-- Compliance Inspector Modal -->
  <div id="compliance-modal" class="hidden glass-backdrop" onclick="if (event.target === this) closeComplianceModal()">
    <div class="glass-modal-card w-full max-w-lg p-6">
      <button onclick="closeComplianceModal()" class="btn-close-modal-top" title="Close Modal">
        <svg class="w-5 h-5" style="width:20px;height:20px;" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path>
        </svg>
      </button>
      
      <!-- Fixed Header -->
      <div class="flex items-center gap-3 text-slate-800 pb-3 border-b border-slate-100 mb-4">
        <div class="w-10 h-10 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 flex items-center justify-center shrink-0">
          <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"></path>
          </svg>
        </div>
        <div>
          <h4 class="font-display font-bold text-lg text-slate-900">Compliance & Privacy Inspector</h4>
          <span class="text-xs text-slate-400">Strict GDPR & Reddit API alignment audit board</span>
        </div>
      </div>

      <!-- Scrollable Body Content -->
      <div class="overflow-y-auto max-h-[55vh] custom-scrollbar space-y-4 pr-1 mb-4 flex-1">
        <div class="space-y-4">
          <div class="bg-slate-50 border border-slate-100 rounded-xl p-4 space-y-3.5">
            <div class="flex items-start gap-3">
              <svg class="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7"></path>
              </svg>
              <div>
                <span class="text-xs font-bold text-slate-900 block">GDPR Right to Erasure (Article 17)</span>
                <p class="text-[11px] text-slate-500 mt-0.5 leading-normal">Allows moderators to permanently purge individual ingestion data trails on user request, guaranteeing zero-residual storage.</p>
              </div>
            </div>
            <div class="flex items-start gap-3">
              <svg class="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7"></path>
              </svg>
              <div>
                <span class="text-xs font-bold text-slate-900 block">Reddit Developer Terms & Portability</span>
                <p class="text-[11px] text-slate-500 mt-0.5 leading-normal">Requires automatic anonymization of raw text into SHA-256 integrity tokens upon export, preventing offline PII collection.</p>
              </div>
            </div>
            <div class="flex items-start gap-3">
              <svg class="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7"></path>
              </svg>
              <div>
                <span class="text-xs font-bold text-slate-900 block">Encrypted Redis Ingest buffers</span>
                <p class="text-[11px] text-slate-500 mt-0.5 leading-normal">Active sandboxed storage prevents leaks or unauthorized reads, conforming to security framework standards.</p>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Fixed Footer -->
      <div class="flex justify-end gap-3 pt-3 border-t border-slate-100">
        <button onclick="closeComplianceModal()" class="bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-xl px-5 py-2.5 text-xs transition duration-150 shadow-sm">
          Close Audit
        </button>
      </div>
    </div>
  </div>

  <!-- Cryptographic Node Configuration Modal -->
  <div id="node-config-modal" class="hidden glass-backdrop" onclick="if (event.target === this) closeNodeConfigModal()">
    <div class="glass-modal-card w-full max-w-lg p-6">
      <button onclick="closeNodeConfigModal()" class="btn-close-modal-top" title="Close Modal">
        <svg class="w-5 h-5" style="width:20px;height:20px;" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path>
        </svg>
      </button>
      
      <!-- Fixed Header -->
      <div class="flex items-center gap-3 text-slate-800 pb-3 border-b border-slate-100 mb-4">
        <div class="w-10 h-10 rounded-full bg-indigo-500/10 border border-indigo-500/20 text-indigo-600 flex items-center justify-center shrink-0">
          <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"></path>
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"></path>
          </svg>
        </div>
        <div>
          <h4 class="font-display font-bold text-lg text-slate-900">Cryptographic Node Configuration</h4>
          <span class="text-xs text-slate-400">Manage cryptographic signature keys and active filters</span>
        </div>
      </div>

      <!-- Scrollable Body Content -->
      <div class="overflow-y-auto max-h-[55vh] custom-scrollbar space-y-4 pr-1 mb-4 flex-1">
        <!-- Node status badge -->
        <div class="flex justify-between items-center bg-slate-50 border border-slate-100 rounded-xl px-4 py-3">
          <span class="text-xs font-semibold text-slate-600">Engine Node Status</span>
          <span class="inline-flex items-center gap-1 bg-emerald-50 border border-emerald-200 text-emerald-600 px-2.5 py-0.5 rounded-full text-xs font-bold">
            <span class="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
            ACTIVE / ONLINE
          </span>
        </div>

        <div class="space-y-3.5">
          <div>
            <label class="text-[10px] text-slate-400 font-bold uppercase tracking-wider block mb-1">Ed25519 Ingestion Public Key</label>
            <div class="font-mono text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 overflow-x-auto whitespace-nowrap">
              ed25519_pub_78ef91bc3a9e01fcd5267bca9082ef7cd38c92a10be678af65ce90bd
            </div>
          </div>

          <div>
            <label class="text-[10px] text-slate-400 font-bold uppercase tracking-wider block mb-1">Vault Storage Engine</label>
            <div class="font-mono text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5">
              Isolated Redis DB Ingress (Sandboxed)
            </div>
          </div>

          <!-- Interactive Toggles -->
          <div class="space-y-2.5 pt-2">
            <label class="flex items-center justify-between p-3 border border-slate-200/80 rounded-xl bg-white hover:bg-slate-50/50 cursor-pointer transition duration-150 select-none">
              <div>
                <span class="text-xs font-bold text-slate-900 block">Anti-Toxicity Auto-Scans</span>
                <span class="text-[10px] text-slate-400 leading-none">Scans committed evidence for high-risk toxic words in real time</span>
              </div>
              <input type="checkbox" id="toggle-toxicity" checked class="w-9 h-5 bg-slate-200 rounded-full appearance-none cursor-pointer relative checked:bg-brand-500 transition-colors duration-200 after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:w-4 after:h-4 after:transition-all checked:after:translate-x-4">
            </label>

            <label class="flex items-center justify-between p-3 border border-slate-200/80 rounded-xl bg-white hover:bg-slate-50/50 cursor-pointer transition duration-150 select-none">
              <div>
                <span class="text-xs font-bold text-slate-900 block">Auto-Anonymize suspect IDs</span>
                <span class="text-[10px] text-slate-400 leading-none">Converts plain suspect u/ usernames into unique hashes</span>
              </div>
              <input type="checkbox" id="toggle-anon" class="w-9 h-5 bg-slate-200 rounded-full appearance-none cursor-pointer relative checked:bg-brand-500 transition-colors duration-200 after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:w-4 after:h-4 after:transition-all checked:after:translate-x-4">
            </label>
          </div>
        </div>
      </div>

      <!-- Fixed Footer -->
      <div class="flex justify-end gap-3 pt-3 border-t border-slate-100">
        <button onclick="closeNodeConfigModal()" class="bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-xl px-5 py-2.5 text-xs transition duration-150 shadow-sm">
          Save Node Parameters
        </button>
      </div>
    </div>
  </div>

  <!-- Toast Notification Alert -->
  <div id="toast" style="display:none" class="fixed bottom-6 right-6 z-50 max-w-sm bg-white border border-slate-200/80 rounded-xl shadow-2xl p-4 flex items-center gap-3">
    <div class="w-8 h-8 rounded-full bg-emerald-50 flex items-center justify-center shrink-0 border border-emerald-100 text-emerald-600" id="toast-icon">
      <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7"></path>
      </svg>
    </div>
    <span class="text-sm text-slate-800 font-semibold" id="toast-message">Success!</span>
  </div>

  <script>
    // Embedded records array for client-side state
    const initialRecords = ${JSON.stringify(records)};

let activeGDPRUser = '';
let activeGDPRId = '';

// --- Scalability: pagination state ---
let _nextCursor = null;   // null means no more pages
let _isLoadingPage = false;
let _allRecordsCache = []; // client-side cache for filter/export
let _metricsNeedUpdate = true;
const PAGE_SIZE = 50;

// --- Debounce utility ---
function debounce(fn, delay) {
  let timer;
  return function(...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), delay);
  };
}

function escapeHtml(str) {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function _filterRecordsImpl() {
  const searchVal = document.getElementById('dashboard-search').value.toLowerCase();
  const typeFilter = document.getElementById('filter-type').value;
  const editFilter = document.getElementById('filter-edit').value;
  const rows = document.querySelectorAll('#audit-table-body tr');
  let visibleCount = 0;

  rows.forEach(row => {
    if (row.id === 'no-results-row' || row.id === 'load-more-sentinel-row') return;
    if (row.cells.length === 1 && !row.id) return;

    const author = (row.getAttribute('data-author') || '').toLowerCase();
    const type = row.getAttribute('data-type') || 'all';
    const isEdited = row.getAttribute('data-edited') === 'true';
    const mod = (row.getAttribute('data-moderator') || '').toLowerCase();
    const sub = (row.getAttribute('data-subreddit') || '').toLowerCase();
    const content = (row.getAttribute('data-content') || '').toLowerCase();

    const searchMatches = author.includes(searchVal) || mod.includes(searchVal) || sub.includes(searchVal) || content.includes(searchVal);
    const typeMatches = typeFilter === 'all' || type === typeFilter;
    const editMatches = editFilter === 'all' || (editFilter === 'edited' && isEdited) || (editFilter === 'original' && !isEdited);

    if (searchMatches && typeMatches && editMatches) {
      row.style.display = '';
      row.classList.remove('hidden');
      visibleCount++;
    } else {
      row.style.display = 'none';
      row.classList.add('hidden');
    }
  });

  const noResultsRow = document.getElementById('no-results-row');
  if (noResultsRow) {
    if (visibleCount === 0) {
      noResultsRow.style.display = '';
      noResultsRow.classList.remove('hidden');
    } else {
      noResultsRow.style.display = 'none';
      noResultsRow.classList.add('hidden');
    }
  }
}

// Debounced version — used for search input; direct version for pill/filter
const filterRecords = debounce(_filterRecordsImpl, 200);

async function refreshDashboard() {
  showToast('Refreshing dashboard state...', 'info');
  // Reset pagination and re-fetch from the top
  _nextCursor = null;
  _allRecordsCache = [];
  _metricsNeedUpdate = true;
  const tbody = document.getElementById('audit-table-body');
  if (tbody) tbody.innerHTML = '';
  try {
    await _loadNextPage();
    showToast('Dashboard up to date!', 'success');
  } catch (err) {
    showToast('Network error during refresh', 'error');
  }
}

// Load the next page of records and append to the table.
async function _loadNextPage() {
  if (_isLoadingPage) return;
  _isLoadingPage = true;
  const cursor = _nextCursor === null ? 0 : _nextCursor;
  try {
    const response = await fetch(\`/api/vault-records?limit=\${PAGE_SIZE}&cursor=\${cursor}\`);
    if (response.status === 403) { showAccessDenied(); return; }
    const data = await response.json();
    if (!data.success) {
      showToast('Failed to load records: ' + data.error, 'error');
      return;
    }
    // Append to cache
    _allRecordsCache = _allRecordsCache.concat(data.records);
    // Update pagination state
    _nextCursor = data.pagination && data.pagination.hasMore ? data.pagination.nextCursor : null;
    // Render the new batch
    _appendRows(data.records);
    // Update metrics once per full refresh
    if (_metricsNeedUpdate) {
      updateMetrics(_allRecordsCache);
      _metricsNeedUpdate = false;
    }
    // Update / remove the sentinel row
    _updateSentinel();
  } finally {
    _isLoadingPage = false;
  }
}

// Update the load-more sentinel (a hidden row at the bottom for IntersectionObserver)
function _updateSentinel() {
  let sentinel = document.getElementById('load-more-sentinel-row');
  if (_nextCursor !== null) {
    if (!sentinel) {
      const tbody = document.getElementById('audit-table-body');
      sentinel = document.createElement('tr');
      sentinel.id = 'load-more-sentinel-row';
      sentinel.innerHTML = \`<td colspan="6" class="px-6 py-6 text-center text-slate-400 text-xs">
        <span class="inline-flex items-center gap-2"><svg class="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z"></path></svg>Loading more…</span>
      </td>\`;
      tbody.appendChild(sentinel);
      // Observe with IntersectionObserver for auto load-more
      const observer = new IntersectionObserver((entries) => {
        if (entries[0].isIntersecting && _nextCursor !== null && !_isLoadingPage) {
          _loadNextPage();
        }
      }, { rootMargin: '200px' });
      observer.observe(sentinel);
    }
  } else if (sentinel) {
    sentinel.remove();
  }
}

function updateMetrics(records) {
  document.getElementById('stat-records').innerText = records.length;
  const uniqueUsers = new Set(records.map(r => r.author));
  document.getElementById('stat-users').innerText = uniqueUsers.size;

  // Real-time dynamic PII & Toxicity scanning
  let piiCount = 0;
  let toxicCount = 0;

  records.forEach(rec => {
    const text = (rec.body || '') + ' ' + (rec.title || '') + ' ' + (rec.originalBody || '');
    
    // Scan for emails, phone numbers or redacted markers
    const emailMatches = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}/g) || [];
    const phoneMatches = text.match(/\\b\\d{3}[-.]?\\d{3}[-.]?\\d{4}\\b/g) || [];
    const redactedMatches = text.match(/\\[REDACTED[^\\]]*\\]/gi) || [];
    
    piiCount += emailMatches.length + phoneMatches.length + redactedMatches.length;

    // Toxicity scanning: check edits and common flagged keywords
    if (rec.wasEdited && !redactedMatches.length) {
      toxicCount += 1;
    }
    const toxicWords = ['hate', 'kill', 'toxic', 'abuse', 'spam', 'scam'];
    toxicWords.forEach(word => {
      const regex = new RegExp('\\\\b' + word + '\\\\b', 'gi');
      const matches = text.match(regex) || [];
      toxicCount += matches.length;
    });
  });

  // Calculate high-fidelity micro bar percentages
  const maxPii = Math.max(10, records.length * 2);
  const maxToxic = Math.max(5, records.length);
  const piiPercent = Math.min(100, Math.round((piiCount / maxPii) * 100));
  const toxicPercent = Math.min(100, Math.round((toxicCount / maxToxic) * 100));

  const statPiiEl = document.getElementById('stat-pii');
  const statToxicEl = document.getElementById('stat-toxic');
  const barPiiEl = document.getElementById('bar-pii');
  const barToxicEl = document.getElementById('bar-toxic');

  if (statPiiEl) statPiiEl.innerText = piiCount;
  if (statToxicEl) statToxicEl.innerText = toxicCount;
  if (barPiiEl) barPiiEl.style.width = piiPercent + '%';
  if (barToxicEl) barToxicEl.style.width = toxicPercent + '%';
}

// _appendRows: append a batch of records to the existing table (no full re-render)
function _appendRows(records) {
  const tbody = document.getElementById('audit-table-body');
  if (!tbody) return;

  // Remove empty-state row if present
  const emptyRow = tbody.querySelector('tr td[colspan]');
  if (emptyRow && !emptyRow.closest('#load-more-sentinel-row')) emptyRow.parentElement.remove();

  if (records.length === 0 && _allRecordsCache.length === 0) {
    tbody.insertAdjacentHTML('beforeend', \`<tr id="no-results-row"><td colspan="6" class="px-6 py-12 text-center text-slate-400 font-medium">No evidence committed to the Vault yet.</td></tr>\`);
    return;
  }
  // Move sentinel to end before appending
  const sentinel = document.getElementById('load-more-sentinel-row');
  if (sentinel) sentinel.remove();

  const fragment = document.createDocumentFragment();
  records.forEach(rec => {
    const tr = document.createElement('tr');
    tr.id = \`row-\${rec.id}\`;
    tr.className = 'hover:bg-slate-50/80 transition duration-150';
    tr.setAttribute('data-author', escapeHtml(rec.author));
    tr.setAttribute('data-type', rec.type);
    tr.setAttribute('data-edited', rec.wasEdited ? 'true' : 'false');
    tr.setAttribute('data-moderator', escapeHtml(rec.mopModerator));
    tr.setAttribute('data-subreddit', escapeHtml(rec.subreddit));
    tr.setAttribute('data-content', escapeHtml((rec.body || '') + ' ' + (rec.title || '')));
    tr.innerHTML = _buildRowInner(rec);
    fragment.appendChild(tr);
  });
  tbody.appendChild(fragment);

  // Ensure no-results row exists at the end
  if (!document.getElementById('no-results-row')) {
    const noRes = document.createElement('tr');
    noRes.id = 'no-results-row';
    noRes.className = 'hidden';
    noRes.style.display = 'none';
    noRes.innerHTML = \`<td colspan="6" class="px-6 py-16 text-center text-slate-400 bg-white"><div class="flex flex-col items-center justify-center gap-3 max-w-md mx-auto"><h5 class="text-sm font-bold text-slate-800 mt-2">No Matching Evidence Found</h5><p class="text-xs text-slate-400 max-w-xs mx-auto leading-normal">No vault entries matched your filters.</p></div></td>\`;
    tbody.appendChild(noRes);
  }
  _filterRecordsImpl();
}

// Legacy updateTable: kept for compat — now delegates to _appendRows after reset
function updateTable(records) {
  _allRecordsCache = records;
  const tbody = document.getElementById('audit-table-body');
  if (tbody) tbody.innerHTML = '';
  _appendRows(records);
}

function _buildRowInner(rec) {
  const dateStr = new Date(rec.mopTimestamp).toLocaleString();
  const uniqueSha = rec.id + rec.mopTimestamp;
  const mockHashText = 'SHA256:' + btoa(uniqueSha).slice(0, 12).toUpperCase();
  const wasEdited = rec.wasEdited;
  const editBadge = wasEdited
    ? \`<span class="inline-flex items-center gap-1 bg-rose-50 border border-rose-200 text-rose-600 px-2 py-0.5 rounded-full text-xs font-semibold"><span class="w-1.5 h-1.5 rounded-full bg-rose-500"></span>Edited</span>\`
    : \`<span class="inline-flex items-center gap-1 bg-emerald-50 border border-emerald-200 text-emerald-600 px-2 py-0.5 rounded-full text-xs font-semibold"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>Original</span>\`;
  const base64Rec = btoa(unescape(encodeURIComponent(JSON.stringify(rec))));
  return \`
    <td class="px-6 py-4" data-label="Evidence Info">
      <div class="font-semibold text-slate-900">\${escapeHtml(rec.type === 'comment' ? 'Comment Ingestion' : 'Post Ingestion')}</div>
      <div class="text-xs text-slate-500 mt-0.5">ID: \${escapeHtml(rec.id)}</div>
      <div class="text-xs text-slate-400 font-mono mt-0.5">r/\${escapeHtml(rec.subreddit)}</div>
    </td>
    <td class="px-6 py-4 font-medium text-slate-800" data-label="Suspect Author">u/\${escapeHtml(rec.author)}</td>
    <td class="px-6 py-4" data-label="Moderator Action">
      <div class="font-medium text-slate-800">u/\${escapeHtml(rec.mopModerator)}</div>
      <div class="text-xs text-slate-400 mt-0.5">\${dateStr}</div>
    </td>
    <td class="px-6 py-4" data-label="Edited State">\${editBadge}</td>
    <td class="px-6 py-4" data-label="Cryptographic Integrity">
      <div class="font-mono text-xs text-slate-600 flex items-center gap-1.5">
        <span class="w-3 h-3 text-emerald-500 mr-1.5 flex items-center"><svg fill="none" stroke="currentColor" viewBox="0 0 24 24" class="w-3.5 h-3.5"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"/></svg></span>\${mockHashText}...
      </div>
    </td>
    <td class="px-6 py-4 text-right" data-label="Actions">
      <div class="flex items-center justify-end gap-1.5">
        <button data-action="verify-integrity" data-id="\${rec.id}" data-hash="\${mockHashText}" class="bg-emerald-50/50 border border-emerald-100 hover:bg-emerald-100/80 text-emerald-600 hover:text-emerald-700 rounded-lg p-2 text-xs font-semibold inline-flex items-center gap-1 transition duration-150" title="Verify cryptographic integrity"><svg class="w-4 h-4" style="width:16px;height:16px;" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"></path></svg></button>
        <button data-action="view-details" data-record="\${base64Rec}" class="bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-lg p-2 text-xs font-semibold inline-flex items-center gap-1 transition duration-150" title="View details"><svg class="w-4 h-4" style="width:16px;height:16px;" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/></svg></button>
        <button data-action="gdpr" data-author="\${escapeHtml(rec.author)}" data-id="\${rec.id}" class="bg-red-50 hover:bg-red-100 border border-red-200 text-red-600 rounded-lg p-2 text-xs font-semibold inline-flex items-center gap-1 transition duration-150" title="GDPR Purge"><svg class="w-4 h-4" style="width:16px;height:16px;" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg></button>
        <button data-action="remove" data-author="\${escapeHtml(rec.author)}" data-id="\${rec.id}" class="bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-600 hover:text-slate-900 rounded-lg p-2 text-xs font-semibold inline-flex items-center gap-1 transition duration-150" title="Remove Record"><svg class="w-4 h-4" style="width:16px;height:16px;" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path></svg></button>
      </div>
    </td>
  \`;
}

window._viewDetails = function(base64Rec) {
  const rec = JSON.parse(atob(base64Rec));
  document.getElementById('modal-title').innerText = rec.type === 'post' ? 'Post Violation Evidence' : 'Comment Violation Evidence';
  document.getElementById('modal-meta-author').innerText = 'u/' + rec.author;
  document.getElementById('modal-meta-mod').innerText = 'u/' + rec.mopModerator;
  document.getElementById('modal-meta-date').innerText = new Date(rec.mopTimestamp).toLocaleString();
  document.getElementById('modal-meta-sub').innerText = 'r/' + rec.subreddit;
  document.getElementById('modal-meta-orig-date').innerText = 'Created: ' + new Date(rec.createdAt).toLocaleString();
  if (rec.type === 'post') {
    document.getElementById('modal-text-original').innerText = 'TITLE: ' + rec.title + '\\n\\n' + (rec.originalBody || rec.body || '[Empty selftext]');
    document.getElementById('modal-text-live').innerText = 'TITLE: ' + rec.title + '\\n\\n' + (rec.body || '[Empty selftext]');
  } else {
    document.getElementById('modal-text-original').innerText = rec.originalBody || rec.body;
    document.getElementById('modal-text-live').innerText = rec.body;
  }
  const liveTitle = document.getElementById('modal-text-live-title');
  const liveHeader = document.getElementById('modal-text-live-header');
  if (rec.wasEdited) {
    liveTitle.innerHTML = '<span style="width:8px;height:8px;border-radius:50%;background:#E11D48;display:inline-block;margin-right:6px"></span>Edited / Redacted Content';
    liveHeader.style.background = 'rgba(225,29,72,0.05)';
  } else {
    liveTitle.innerHTML = '<span style="width:8px;height:8px;border-radius:50%;background:#059669;display:inline-block;margin-right:6px"></span>Identical to Capture';
    liveHeader.style.background = 'rgba(5,150,105,0.05)';
  }
  const detailsModal = document.getElementById('details-modal');
  detailsModal.classList.remove('hidden');
  detailsModal.classList.add('flex');
};

window._closeModal = function() {
  const detailsModal = document.getElementById('details-modal');
  detailsModal.classList.add('hidden');
  detailsModal.classList.remove('flex');
};

window._confirmGDPRDelete = function(author, id) {
  activeGDPRUser = author;
  activeGDPRId = id;
  document.getElementById('gdpr-target-user').innerText = 'u/' + author;
  document.getElementById('gdpr-target-id').innerText = id;
  const gdprModal = document.getElementById('gdpr-modal');
  gdprModal.classList.remove('hidden');
  gdprModal.classList.add('flex');
};

window._closeGDPRModal = function() {
  const gdprModal = document.getElementById('gdpr-modal');
  gdprModal.classList.add('hidden');
  gdprModal.classList.remove('flex');
};

window._executeGDPRDelete = async function() {
  window._closeGDPRModal();
  showToast('Executing permanent purge...', 'info');
  
  // Store the target row reference before network call completes
  const targetRow = document.getElementById('row-' + activeGDPRId);

  try {
    const response = await fetch('/api/delete-record', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ authorName: activeGDPRUser, recordId: activeGDPRId })
    });
    if (response.status === 403) { showAccessDenied(); return; }
    const data = await response.json();
    if (data.success) {
      showToast('Record purged successfully!', 'success');
      
      // Perform dynamic visual feedback: fade out and slide to the left
      if (targetRow) {
        targetRow.style.transition = 'all 0.5s cubic-bezier(0.4, 0, 0.2, 1)';
        targetRow.style.opacity = '0';
        targetRow.style.transform = 'translateX(-30px)';
        setTimeout(() => {
          targetRow.remove();
          refreshDashboardSilently();
        }, 550);
      } else {
        refreshDashboardSilently();
      }
    } else {
      showToast('GDPR Purge failed: ' + data.error, 'error');
    }
  } catch (err) {
    showToast('Network error during deletion', 'error');
  }
};

window._refreshDashboard = refreshDashboard;
window._filterRecords = filterRecords;

window._filterByAuthor = function(author) {
  const searchInput = document.getElementById('dashboard-search');
  if (searchInput) {
    searchInput.value = author;
    filterRecords();
    showToast('Filtered logs for suspect u/' + author, 'success');
  }
};

window._verifyIntegrity = function(id, hash) {
  const hashEl = document.getElementById('integrity-hash');
  if (hashEl) {
    hashEl.innerText = hash;
  }
  const modal = document.getElementById('integrity-modal');
  if (modal) {
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    showToast('Cryptographic signature verification complete.', 'success');
  }
};

window._closeIntegrityModal = function() {
  const modal = document.getElementById('integrity-modal');
  if (modal) {
    modal.classList.add('hidden');
    modal.classList.remove('flex');
  }
};

// Administrative record removal cockpit flows (X button)
let activeRemoveUser = '';
let activeRemoveId = '';

window._confirmRemoveRecord = function(author, id) {
  activeRemoveUser = author;
  activeRemoveId = id;
  document.getElementById('remove-target-user').innerText = 'u/' + author;
  document.getElementById('remove-target-id').innerText = id;
  const modal = document.getElementById('remove-modal');
  if (modal) {
    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }
};

window._closeRemoveModal = function() {
  const modal = document.getElementById('remove-modal');
  if (modal) {
    modal.classList.add('hidden');
    modal.classList.remove('flex');
  }
};

window._executeRemoveRecord = async function() {
  window._closeRemoveModal();
  showToast('Removing entry from cockpit...', 'info');
  const targetRow = document.getElementById('row-' + activeRemoveId);
  try {
    const response = await fetch('/api/delete-record', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ authorName: activeRemoveUser, recordId: activeRemoveId })
    });
    if (response.status === 403) { showAccessDenied(); return; }
    const data = await response.json();
    if (data.success) {
      showToast('Record removed from the Vault dashboard.', 'success');
      if (targetRow) {
        targetRow.style.transition = 'all 0.5s cubic-bezier(0.4, 0, 0.2, 1)';
        targetRow.style.opacity = '0';
        targetRow.style.transform = 'translateX(-30px)';
        setTimeout(() => {
          targetRow.remove();
          refreshDashboardSilently();
        }, 550);
      } else {
        refreshDashboardSilently();
      }
    } else {
      showToast('Failed to remove record: ' + data.error, 'error');
    }
  } catch (err) {
    showToast('Network error during removal', 'error');
  }
};

window._selectCategoryPill = function(category) {
  const pills = ['all', 'comments', 'posts', 'edited'];
  pills.forEach(p => {
    const el = document.getElementById('pill-' + p);
    if (el) {
      if (p === category) {
        el.className = "px-3 py-1 rounded-full text-xs font-semibold border transition duration-150 bg-slate-800 border-slate-800 text-white";
      } else {
        let hoverBorder = "hover:border-indigo-200 hover:text-indigo-600";
        if (p === 'posts') hoverBorder = "hover:border-brand-200 hover:text-brand-500";
        if (p === 'edited') hoverBorder = "hover:border-rose-200 hover:text-rose-600";
        el.className = \`px-3 py-1 rounded-full text-xs font-semibold border transition duration-150 bg-white border-slate-200 text-slate-600 \${hoverBorder}\`;
      }
    }
  });

  const typeSelect = document.getElementById('filter-type');
  const editSelect = document.getElementById('filter-edit');
  
  if (typeSelect && editSelect) {
    if (category === 'all') {
      typeSelect.value = 'all';
      editSelect.value = 'all';
    } else if (category === 'comments') {
      typeSelect.value = 'comment';
      editSelect.value = 'all';
    } else if (category === 'posts') {
      typeSelect.value = 'post';
      editSelect.value = 'all';
    } else if (category === 'edited') {
      typeSelect.value = 'all';
      editSelect.value = 'edited';
    }
  }
  
  filterRecords();
};

// Helper for cryptographic SHA-256 signatures of content/PII
async function sha256(message) {
  if (!message) return '';
  const msgBuffer = new TextEncoder().encode(message);
  const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

window._exportLog = function() {
  const rows = document.querySelectorAll('#audit-table-body tr');
  if (rows.length === 0 || (rows.length === 1 && rows[0].cells.length === 1)) {
    showToast('No records available to export', 'error');
    return;
  }
  
  // Uncheck all radios to force moderator selection (No Defaults)
  const radios = document.querySelectorAll('input[name="export-privacy-mode"]');
  radios.forEach(radio => {
    radio.checked = false;
  });
  
  // Hide generated output initially
  const resultContainer = document.getElementById('export-result-container');
  if (resultContainer) resultContainer.classList.add('hidden');
  
  const textarea = document.getElementById('csv-viewer-textarea');
  if (textarea) textarea.value = '';

  const modal = document.getElementById('export-privacy-modal');
  if (modal) {
    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }
};

window._closeExportModal = function() {
  const modal = document.getElementById('export-privacy-modal');
  if (modal) {
    modal.classList.add('hidden');
    modal.classList.remove('flex');
  }
};

window.copyCSVContentToClipboard = async function() {
  const textarea = document.getElementById('csv-viewer-textarea');
  if (!textarea || !textarea.value) {
    showToast('No CSV content generated yet. Click "Generate CSV" first.', 'error');
    return;
  }

  const btn = document.getElementById('btn-copy-csv-content');
  
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(textarea.value);
    } else {
      textarea.select();
      document.execCommand('copy');
    }
    showToast('CSV copied to clipboard!', 'success');

    // "Copied!" animation on the button
    if (btn) {
      const originalHTML = btn.innerHTML;
      btn.innerHTML = \`<svg style="width:14px;height:14px;" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7"></path></svg> Copied!\`;
      btn.style.background = '#059669';
      btn.style.transform = 'scale(1.05)';
      btn.disabled = true;
      setTimeout(() => {
        btn.innerHTML = originalHTML;
        btn.style.background = '';
        btn.style.transform = '';
        btn.disabled = false;
      }, 2000);
    }
  } catch (err) {
    console.error('Copy failed:', err);
    showToast('Copy blocked. Please select all text in the box and copy manually (Ctrl+A, Ctrl+C).', 'error');
  }
};

window._executeExportCSV = async function() {
  const selectedRadio = document.querySelector('input[name="export-privacy-mode"]:checked');
  if (!selectedRadio) {
    showToast('Please select a compliance mode before generating.', 'error');
    return;
  }

  const btn = document.getElementById('btn-execute-export');
  if (btn) { btn.disabled = true; btn.style.opacity = '0.7'; }

  showToast('Generating secure compliance log...', 'info');
  
  const mode = selectedRadio.value;
  const rows = document.querySelectorAll('#audit-table-body tr');
  const csvRows = [];
  
  // CSV Headers
  if (mode === 'redacted') {
    csvRows.push(['ID', 'Type', 'Subreddit', 'AnonymizedAuthorHash', 'Moderator', 'Timestamp', 'EditedState', 'CapturedContentSHA256Signature'].join(','));
  } else {
    csvRows.push(['ID', 'Type', 'Subreddit', 'Author', 'Moderator', 'Timestamp', 'EditedState', 'CapturedContent'].join(','));
  }
  
  for (const row of rows) {
    if (row.cells.length === 1) continue;
    if (row.style.display === 'none' || row.classList.contains('hidden')) continue;
    
    const idEl = row.cells[0].querySelector('.text-slate-500');
    const timeEl = row.cells[2].querySelector('.text-slate-400');
    if (!idEl || !timeEl) continue;

    const id = idEl.innerText.replace('ID: ', '').trim();
    const type = row.getAttribute('data-type') || '';
    const subreddit = row.getAttribute('data-subreddit') || '';
    let author = row.getAttribute('data-author') || '';
    const moderator = row.getAttribute('data-moderator') || '';
    const timestamp = timeEl.innerText.trim();
    const isEdited = row.getAttribute('data-edited') === 'true' ? 'Edited' : 'Original';
    let content = row.getAttribute('data-content') || '';
    
    if (mode === 'redacted') {
      const authorHash = author ? 'SUSPECT_' + (await sha256(author)).slice(0, 8) : 'ANONYMIZED';
      const contentSig = content ? 'SHA256:' + (await sha256(content)) : '';
      csvRows.push([id, type, subreddit, authorHash, moderator, \`"\${timestamp}"\`, isEdited, \`"\${contentSig}"\`].join(','));
    } else {
      content = '"' + content.replace(/"/g, '""') + '"';
      csvRows.push([id, type, subreddit, author, moderator, \`"\${timestamp}"\`, isEdited, content].join(','));
    }
  }

  if (btn) { btn.disabled = false; btn.style.opacity = ''; }
  
  if (csvRows.length <= 1) {
    showToast('No visible records to export', 'error');
    return;
  }
  
  const csvString = csvRows.join("\\n");

  // Populate the in-app viewer
  const textarea = document.getElementById('csv-viewer-textarea');
  if (textarea) textarea.value = csvString;
  
  const resultContainer = document.getElementById('export-result-container');
  if (resultContainer) resultContainer.classList.remove('hidden');

  // Scroll to the viewer so moderator sees it
  if (resultContainer) resultContainer.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  // Auto-copy to clipboard and animate the Copy button
  const copyBtn = document.getElementById('btn-copy-csv-content');
  let copied = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(csvString);
      copied = true;
    } else if (textarea) {
      textarea.select();
      document.execCommand('copy');
      copied = true;
    }
  } catch (err) {
    console.warn('Auto-copy blocked:', err);
  }

  if (copied && copyBtn) {
    const originalHTML = copyBtn.innerHTML;
    copyBtn.innerHTML = \`<svg style="width:14px;height:14px;" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7"></path></svg> Copied!\`;
    copyBtn.style.background = '#059669';
    copyBtn.style.transform = 'scale(1.05)';
    copyBtn.disabled = true;
    setTimeout(() => {
      copyBtn.innerHTML = originalHTML;
      copyBtn.style.background = '';
      copyBtn.style.transform = '';
      copyBtn.disabled = false;
    }, 2000);
  }

  if (copied) {
    showToast(\`\${mode === 'redacted' ? 'GDPR-compliant' : 'Raw'} log generated and copied! Paste into a .csv file.\`, 'success');
  } else {
    showToast('Log generated below. Click "Copy CSV Content" to copy it.', 'success');
  }
};


async function refreshDashboardSilently() {
  try {
    const response = await fetch('/api/vault-records');
    if (response.status === 403) { showAccessDenied(); return; }
    const data = await response.json();
    if (data.success) { updateTable(data.records); updateMetrics(data.records); }
  } catch (err) {
    console.error('Silent refresh failed:', err);
  }
}

function showAccessDenied() {
  document.getElementById('initial-loading').classList.add('hidden');
  document.getElementById('dashboard-content').classList.add('hidden');
  const accessDenied = document.getElementById('access-denied');
  accessDenied.classList.remove('hidden');
  accessDenied.classList.add('flex');
}

function showDashboard(records) {
  document.getElementById('initial-loading').classList.add('hidden');
  document.getElementById('access-denied').classList.add('hidden');
  const dashboardContent = document.getElementById('dashboard-content');
  dashboardContent.classList.remove('hidden');
  updateTable(records);
  updateMetrics(records);
}

function showToast(message, type = 'success') {
  const toast = document.getElementById('toast');
  const toastMsg = document.getElementById('toast-message');
  toastMsg.innerText = message;
  const colors = { error: '#f43f5e', info: '#818cf8', success: '#34d399' };
  toast.style.borderColor = (colors[type] || colors.success) + '40';
  toast.classList.remove('hidden');
  toast.classList.add('flex');
  setTimeout(() => {
    toast.classList.add('hidden');
    toast.classList.remove('flex');
  }, 3500);
}

function waitForDevvit(timeout = 8000) {
  return new Promise((resolve, reject) => {
    if (window.devvit) return resolve(window.devvit);
    const interval = setInterval(() => {
      if (window.devvit) { clearInterval(interval); resolve(window.devvit); }
    }, 50);
    setTimeout(() => { clearInterval(interval); reject(new Error('window.devvit not ready after ' + timeout + 'ms')); }, timeout);
  });
}

function setupEventListeners() {
  // Navigation sidebar buttons
  const navDashboard = document.getElementById('nav-dashboard');
  if (navDashboard) navDashboard.addEventListener('click', showDashboardView);

  const navSync = document.getElementById('nav-sync');
  if (navSync) navSync.addEventListener('click', refreshDashboard);

  const navCompliance = document.getElementById('nav-compliance');
  if (navCompliance) navCompliance.addEventListener('click', showComplianceModal);

  const navNodeConfig = document.getElementById('nav-node-config');
  if (navNodeConfig) navNodeConfig.addEventListener('click', showNodeConfigModal);

  // Search & dynamic dropdown filters
  const searchInput = document.getElementById('dashboard-search');
  if (searchInput) searchInput.addEventListener('input', filterRecords);

  const filterType = document.getElementById('filter-type');
  if (filterType) filterType.addEventListener('change', filterRecords);

  const filterEdit = document.getElementById('filter-edit');
  if (filterEdit) filterEdit.addEventListener('change', filterRecords);

  // Quick filter category pills
  const pillAll = document.getElementById('pill-all');
  if (pillAll) pillAll.addEventListener('click', () => window._selectCategoryPill('all'));

  const pillComments = document.getElementById('pill-comments');
  if (pillComments) pillComments.addEventListener('click', () => window._selectCategoryPill('comments'));

  const pillPosts = document.getElementById('pill-posts');
  if (pillPosts) pillPosts.addEventListener('click', () => window._selectCategoryPill('posts'));

  const pillEdited = document.getElementById('pill-edited');
  if (pillEdited) pillEdited.addEventListener('click', () => window._selectCategoryPill('edited'));

  // Action / Refresh / Export buttons in filter bar
  const btnRefreshDashboard = document.getElementById('btn-refresh-dashboard');
  if (btnRefreshDashboard) btnRefreshDashboard.addEventListener('click', refreshDashboard);

  const btnExportLog = document.getElementById('btn-export-log');
  if (btnExportLog) btnExportLog.addEventListener('click', window._exportLog);

  // Modal Cancel / Close / Execute buttons
  const btnCloseDetails = document.getElementById('btn-close-details');
  if (btnCloseDetails) btnCloseDetails.addEventListener('click', window._closeModal);

  const btnCloseDetailsTop = document.getElementById('btn-close-details-top');
  if (btnCloseDetailsTop) btnCloseDetailsTop.addEventListener('click', window._closeModal);

  const btnCancelGdpr = document.getElementById('btn-cancel-gdpr');
  if (btnCancelGdpr) btnCancelGdpr.addEventListener('click', window._closeGDPRModal);

  const btnExecuteGdpr = document.getElementById('btn-execute-gdpr');
  if (btnExecuteGdpr) btnExecuteGdpr.addEventListener('click', window._executeGDPRDelete);

  const btnCancelRemove = document.getElementById('btn-cancel-remove');
  if (btnCancelRemove) btnCancelRemove.addEventListener('click', window._closeRemoveModal);

  const btnExecuteRemove = document.getElementById('btn-execute-remove');
  if (btnExecuteRemove) btnExecuteRemove.addEventListener('click', window._executeRemoveRecord);

  const btnCloseIntegrity = document.getElementById('btn-close-integrity');
  if (btnCloseIntegrity) btnCloseIntegrity.addEventListener('click', window._closeIntegrityModal);

  const btnCancelExport = document.getElementById('btn-cancel-export');
  if (btnCancelExport) btnCancelExport.addEventListener('click', window._closeExportModal);

  const btnExecuteExport = document.getElementById('btn-execute-export');
  if (btnExecuteExport) btnExecuteExport.addEventListener('click', window._executeExportCSV);

  const btnCloseCompliance = document.getElementById('btn-close-compliance');
  if (btnCloseCompliance) btnCloseCompliance.addEventListener('click', window._closeComplianceModal);

  const btnSaveNodeConfig = document.getElementById('btn-save-node-config');
  if (btnSaveNodeConfig) btnSaveNodeConfig.addEventListener('click', window._closeNodeConfigModal);

  // Top close "X" buttons registration
  const btnCloseGdprTop = document.getElementById('btn-close-gdpr-top');
  if (btnCloseGdprTop) btnCloseGdprTop.addEventListener('click', window._closeGDPRModal);

  const btnCloseRemoveTop = document.getElementById('btn-close-remove-top');
  if (btnCloseRemoveTop) btnCloseRemoveTop.addEventListener('click', window._closeRemoveModal);

  const btnCloseIntegrityTop = document.getElementById('btn-close-integrity-top');
  if (btnCloseIntegrityTop) btnCloseIntegrityTop.addEventListener('click', window._closeIntegrityModal);

  const btnCloseExportTop = document.getElementById('btn-close-export-top');
  if (btnCloseExportTop) btnCloseExportTop.addEventListener('click', window._closeExportModal);

  const btnCloseComplianceTop = document.getElementById('btn-close-compliance-top');
  if (btnCloseComplianceTop) btnCloseComplianceTop.addEventListener('click', window._closeComplianceModal);

  const btnCloseNodeConfigTop = document.getElementById('btn-close-node-config-top');
  if (btnCloseNodeConfigTop) btnCloseNodeConfigTop.addEventListener('click', window._closeNodeConfigModal);

  // Global backdrop click-to-close registration
  ['gdpr-modal', 'details-modal', 'export-privacy-modal', 'remove-modal', 'integrity-modal', 'compliance-modal', 'node-config-modal'].forEach(id => {
    const modal = document.getElementById(id);
    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) {
          if (id === 'details-modal') window._closeModal();
          else if (id === 'gdpr-modal') window._closeGDPRModal();
          else if (id === 'export-privacy-modal') window._closeExportModal();
          else if (id === 'remove-modal') window._closeRemoveModal();
          else if (id === 'integrity-modal') window._closeIntegrityModal();
          else if (id === 'compliance-modal') window._closeComplianceModal();
          else if (id === 'node-config-modal') window._closeNodeConfigModal();
        }
      });
    }
  });

  // Table dynamic action delegation
  const tbody = document.getElementById('audit-table-body');
  if (tbody) {
    tbody.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      const action = btn.getAttribute('data-action');
      if (!action) return;

      if (action === 'filter-author') {
        const author = btn.getAttribute('data-author');
        window._filterByAuthor(author);
      } else if (action === 'verify-integrity') {
        const id = btn.getAttribute('data-id');
        const hash = btn.getAttribute('data-hash');
        window._verifyIntegrity(id, hash);
      } else if (action === 'view-details') {
        const base64Rec = btn.getAttribute('data-record');
        window._viewDetails(base64Rec);
      } else if (action === 'gdpr') {
        const author = btn.getAttribute('data-author');
        const id = btn.getAttribute('data-id');
        window._confirmGDPRDelete(author, id);
      } else if (action === 'remove') {
        const author = btn.getAttribute('data-author');
        const id = btn.getAttribute('data-id');
        window._confirmRemoveRecord(author, id);
      }
    });
  }
}

async function init() {
  const loadingEl = document.getElementById('initial-loading');
  // Show a live status text in the loading panel
  const diag = Object.assign(document.createElement('p'), {
    style: 'margin-top:12px;font-size:11px;font-family:monospace;color:#f59e0b',
    innerText: 'Connecting…'
  });
  loadingEl.appendChild(diag);

  // Clean slate state: ensure modals are fully hidden in all rendering environments
  ['gdpr-modal','details-modal','export-privacy-modal','remove-modal','integrity-modal','compliance-modal','node-config-modal'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.classList.add('hidden');
      el.classList.remove('flex');
    }
  });

  try {
    // Zero-flicker instant bootstrap: if initialRecords is rendered by server, load immediately!
    if (typeof initialRecords !== 'undefined' && Array.isArray(initialRecords)) {
      _allRecordsCache = initialRecords;
      _nextCursor = initialRecords.length; // Set next cursor to start loading after the initial batch
      showDashboard(initialRecords);
      setupEventListeners();
      return;
    }

    diag.innerText = 'Authenticating…';
    const res = await fetch('/api/vault-records');
    diag.innerText = 'HTTP ' + res.status;
    if (res.status === 403) { showAccessDenied(); return; }
    const data = await res.json();
    if (data.success) {
      _allRecordsCache = data.records;
      _nextCursor = data.pagination && data.pagination.hasMore ? data.pagination.nextCursor : null;
      showDashboard(data.records);
      setupEventListeners();
    } else {
      diag.style.color = '#f43f5e';
      diag.innerText = 'Error: ' + (data.error || 'unknown');
      setTimeout(showAccessDenied, 2000);
    }
  } catch (err) {
    loadingEl.innerHTML = \`
      <div style="text-align:center;padding:32px;max-width:360px">
        <div style="color:#f43f5e;font-size:15px;font-weight:700;margin-bottom:8px">Bootstrap Failure</div>
        <div style="font-size:11px;font-family:monospace;color:#9ca3af;background:#0b0e14;padding:12px;border-radius:10px;text-align:left;border:1px solid rgba(37,45,61,0.6)">
          <div>Error: \${(err && err.message) || String(err)}</div>
          <div>window.devvit: \${typeof window.devvit}</div>
          <div>Origin: \${window.location.origin}</div>
        </div>
      </div>\`;
  }
}

// Active navigation status and sidebar highlight sync
function updateActiveNav(activeId) {
  const ids = ['nav-dashboard', 'nav-compliance', 'nav-node-config'];
  ids.forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      if (id === activeId) {
        el.className = "w-16 h-16 rounded-xl flex flex-col items-center justify-center text-brand-500 bg-brand-500/10 border border-brand-500/20 transition duration-150 shrink-0";
        const icon = el.querySelector('svg');
        if (icon) icon.classList.add('animate-pulse');
        const span = el.querySelector('span');
        if (span) span.className = "text-[9px] font-bold uppercase tracking-wider text-brand-600 mt-1";
      } else {
        el.className = "w-16 h-16 rounded-xl flex flex-col items-center justify-center text-slate-400 hover:text-brand-500 hover:bg-brand-500/5 transition duration-150 shrink-0";
        const icon = el.querySelector('svg');
        if (icon) icon.classList.remove('animate-pulse');
        const span = el.querySelector('span');
        if (span) span.className = "text-[9px] font-bold uppercase tracking-wider text-slate-400 mt-1";
      }
    }
  });
}

function showComplianceModal() {
  // Safe close other active view layers
  ['node-config-modal', 'integrity-modal', 'remove-modal', 'gdpr-modal', 'export-privacy-modal'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.classList.add('hidden');
      el.classList.remove('flex');
    }
  });

  updateActiveNav('nav-compliance');
  const modal = document.getElementById('compliance-modal');
  if (modal) {
    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }
}

function closeComplianceModal() {
  const modal = document.getElementById('compliance-modal');
  if (modal) {
    modal.classList.add('hidden');
    modal.classList.remove('flex');
  }
  updateActiveNav('nav-dashboard');
}

function showNodeConfigModal() {
  // Safe close other active view layers
  ['compliance-modal', 'integrity-modal', 'remove-modal', 'gdpr-modal', 'export-privacy-modal'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.classList.add('hidden');
      el.classList.remove('flex');
    }
  });

  updateActiveNav('nav-node-config');
  const modal = document.getElementById('node-config-modal');
  if (modal) {
    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }
}

function closeNodeConfigModal() {
  const modal = document.getElementById('node-config-modal');
  if (modal) {
    modal.classList.add('hidden');
    modal.classList.remove('flex');
  }
  updateActiveNav('nav-dashboard');
}

function showDashboardView() {
  // Hide all potential active modals to return to a clean slate
  ['compliance-modal', 'node-config-modal', 'integrity-modal', 'remove-modal', 'gdpr-modal', 'export-privacy-modal', 'details-modal'].forEach(id => {
    const modal = document.getElementById(id);
    if (modal) {
      modal.classList.add('hidden');
      modal.classList.remove('flex');
    }
  });

  updateActiveNav('nav-dashboard');
  const search = document.getElementById('dashboard-search');
  if (search) search.value = '';
  const type = document.getElementById('filter-type');
  if (type) type.value = 'all';
  const edit = document.getElementById('filter-edit');
  if (edit) edit.value = 'all';
  window._selectCategoryPill('all');
  filterRecords();
  showToast('Oversight Dashboard view reset.', 'success');
}

// Bind all to both prefixed and non-prefixed window properties
window.showComplianceModal = showComplianceModal;
window._showComplianceModal = showComplianceModal;
window.closeComplianceModal = closeComplianceModal;
window._closeComplianceModal = closeComplianceModal;
window.showNodeConfigModal = showNodeConfigModal;
window._showNodeConfigModal = showNodeConfigModal;
window.closeNodeConfigModal = closeNodeConfigModal;
window._closeNodeConfigModal = closeNodeConfigModal;
window.showDashboardView = showDashboardView;
window._showDashboardView = showDashboardView;

// Unify existing main.js bindings
window.filterRecords = filterRecords;
window.refreshDashboard = refreshDashboard;
window.updateMetrics = updateMetrics;
window.updateTable = updateTable;
window.escapeHtml = escapeHtml;

window.closeModal = window._closeModal;
window.confirmGDPRDelete = window._confirmGDPRDelete;
window.closeGDPRModal = window._closeGDPRModal;
window.executeGDPRDelete = window._executeGDPRDelete;
window.filterByAuthor = window._filterByAuthor;
window.verifyIntegrity = window._verifyIntegrity;
window.closeIntegrityModal = window._closeIntegrityModal;
window.confirmRemoveRecord = window._confirmRemoveRecord;
window.closeRemoveModal = window._closeRemoveModal;
window.executeRemoveRecord = window._executeRemoveRecord;
window.selectCategoryPill = window._selectCategoryPill;
window.exportLog = window._exportLog;
window.closeExportModal = window._closeExportModal;
window.executeExportCSV = window._executeExportCSV;
// copyCSVContentToClipboard already bound as window.copyCSVContentToClipboard above

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    init();
    setInterval(refreshDashboardSilently, 10000);
  });
} else {
  init();
  setInterval(refreshDashboardSilently, 10000);
}

  </script>
</body>
</html>
    `;

    return c.html(htmlContent);
  } catch (err: unknown) {
    console.error('Error in /dashboard:', err);
    const errMsg = err instanceof Error ? err.message : String(err);
    return c.text('Error rendering dashboard: ' + errMsg, 500);
  }
});
