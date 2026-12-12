# TrainingDiary diagnostic Mini App

Static Telegram Mini App frontend. This repository contains only public client files; it must never contain the bot token, Telegram IDs, Spreadsheet IDs, Script Properties, or backend source.

## Configure the API endpoint

Before publishing, open `app.js` and replace `PASTE_APPS_SCRIPT_WEB_APP_EXEC_URL_HERE` in `API_URL` with the deployed Apps Script Web App URL ending in `/exec`. Do not put credentials or spreadsheet identifiers in this file. The endpoint URL is public and is not an authentication secret.

## Publish with GitHub Pages

1. Create/use the public repository `training-diary-frontend` on GitHub.
2. In a terminal, enter this frontend directory and configure the remote (replace `<GITHUB_USERNAME>`):

   ```powershell
   git remote add origin https://github.com/<GITHUB_USERNAME>/training-diary-frontend.git
   git branch -M main
   git add index.html app.js styles.css README.md .nojekyll
   git commit -m "Prepare TrainingDiary diagnostic frontend"
   git push -u origin main
   ```

3. If prompted, authenticate with GitHub using the browser flow provided by Git or use Git Credential Manager. Do not put a password or token in the remote URL.
4. On GitHub, open **Settings → Pages**. Under **Build and deployment**, choose **Deploy from a branch**, select `main` and `/(root)`, then save.
5. Wait for the Pages URL shown on that settings page. Open it over HTTPS and test in Telegram.

## Update later

From this directory, after editing frontend files:

```powershell
git add index.html app.js styles.css README.md .nojekyll
git commit -m "Update diagnostic frontend"
git push
```

The repository is kept separate from the TrainingDiary backend repository. Always run these commands from the frontend repository directory, not from its parent.

## Files and paths

`index.html` references `styles.css` and `app.js` with relative paths, so the app works from a GitHub Pages project subpath such as `/training-diary-frontend/`. The official Telegram Web App SDK is loaded from `https://telegram.org/js/telegram-web-app.js?65`.

The frontend sends only `initData`, `action: "session.check"`, `requestId`, and an empty `payload`. It does not send Telegram ID or Spreadsheet ID. Apps Script remains responsible for authentication and user-to-table routing.

Apps Script Content Service uses redirects and browser cross-origin POST behavior can vary. The request uses `text/plain` to avoid a preflight request, but the live flow must be verified in Telegram on a phone. If CORS or redirect handling blocks the response, stop and revise the integration transport before using the app.
