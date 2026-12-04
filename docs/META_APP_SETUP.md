# Meta (Facebook Pages & Instagram) App OAuth Setup Guide

This guide explains how to configure Meta App OAuth (`META_APP_ID` and `META_APP_SECRET`) so users can connect Facebook Pages safely via 1-click OAuth instead of pasting manual tokens.

---

## 1. Create a Meta Developer App
1. Sign in to [Meta for Developers](https://developers.facebook.com/).
2. Click **My Apps** -> **Create App**.
3. Choose **Business** (or **Authenticate and request data from users with Facebook Login** / **Manage integrations for your business**).
4. Enter your App Name (e.g. `Lead Reach AI`), App Contact Email, and link your Meta Business Portfolio if you have one.

## 2. Add Facebook Login (or Facebook Login for Business)
1. From the App Dashboard, click **Add Product** -> select **Facebook Login for Business** (or **Facebook Login** -> **Web**).
2. Under **Facebook Login** -> **Settings**, configure:
   - **Client OAuth Login:** `Yes`
   - **Web OAuth Login:** `Yes`
   - **Valid OAuth Redirect URIs:**
     ```text
     https://YOUR_DOMAIN/api/v1/social/oauth/facebook
     https://YOUR_DOMAIN/api/v1/social/oauth/instagram
     ```
     For local development:
     ```text
     http://localhost:3000/api/v1/social/oauth/facebook
     http://localhost:3000/api/v1/social/oauth/instagram
     ```

## 3. Required Permissions
Request and configure these permissions for Page publishing:
- `pages_show_list` — list Facebook Pages managed by the user
- `pages_manage_posts` — create/publish posts on selected Facebook Pages
- `pages_read_engagement` — verify page metadata and status

## 4. Configure Environment Variables on VPS
1. In the Meta App Dashboard, go to **App Settings** -> **Basic**.
2. Copy **App ID** and **App Secret**.
3. Set them in your VPS `.env` (or in Admin Setup, which encrypts them into `system_settings` and is read via `getConfig("META_APP_ID")` / `getConfig("META_APP_SECRET")`):
   ```env
   META_APP_ID=your_meta_app_id
   META_APP_SECRET=your_meta_app_secret
   ```
4. Restart the web app container / PM2 process so `.env` changes take effect.

> **Important:** Never commit `META_APP_ID`, `META_APP_SECRET`, or any user/page token to git. Tokens returned by Meta are encrypted at rest with `APP_ENCRYPTION_KEY` (AES-256-GCM).

## 5. Development Mode vs. Live Mode (Meta App Review & Business Verification)
- **Development Mode (No App Review required):**
  Only users explicitly added under **App Roles** (**Administrator**, **Developer**, or **Tester**) in the Meta App Dashboard can authorize and connect their Facebook Pages. Regular external customers **cannot** connect Pages until the app goes Live.
- **Live Mode for Customers (App Review Required):**
  To allow external customers to connect their Facebook Pages:
  1. Complete **Business Verification** in Meta Business Portfolio.
  2. Submit **App Review** requesting Advanced Access for `pages_show_list`, `pages_manage_posts`, and `pages_read_engagement` (with screencasts showing Page connection and scheduled posting inside Lead Reach AI).
  3. Switch the app toggle from **Development** to **Live**.
