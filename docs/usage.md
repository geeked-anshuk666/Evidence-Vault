# Operator Guidelines & Usage Manual

This document details the step-by-step procedures for local development, subreddit installation, post generation, and day-to-day operation of the **Evidence Vault**.

---

## 1. Installation and Local Setup
To run the watch compiler and access playtesting in your development subreddit:
```bash
# 1. Install packages
npm install

# 2. Authenticate the CLI with Reddit
npm run login

# 3. Start compile-watch and open playtest session
npm run dev
```

---

## 2. Deploying & Subreddit Installation
When the app is ready for use, deploy it to Reddit and install it on your test community:
```bash
# 1. Upload the code to Reddit's servers
npm run deploy

# 2. Install it on your subreddit
npx devvit install <subreddit_name>
```

---

## 3. Operations: Creating the Dashboard
Once the app is installed on your subreddit:
1. Log in to Reddit as a moderator and visit your subreddit.
2. Open the **Subreddit / Community actions menu** (located in the top bar or three-dot menu).
3. Click the menu option: **"Create Vault Dashboard Post"**.
4. This command will:
   - Submits a custom post: `🛡️ Evidence Vault — Mod Oversight Dashboard`
   - Stickies/Pins the post to the top of your subreddit.
5. Moderators can open this pinned post at any time to view the live dashboard.

---

## 4. Moderator Actions: "Mop Comments"
To remove a comment thread and preserve evidence in the vault:
1. Click the moderator **Shield icon** under any comment or post.
2. Select **Mop comments** (or **Mop post comments** at the post level).
3. Fill out the form fields in the pop-up modal:
   - Remove comments (Toggle)
   - Lock comments (Toggle)
   - Reason / Log notes (Text)
4. Submit the form. The app removes the comments, extracts unredacted text from the 48-hour buffer cache, and commits the record permanently into the **Evidence Vault** index.