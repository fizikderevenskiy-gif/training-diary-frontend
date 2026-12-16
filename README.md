# TrainingDiary diagnostic Mini App

Static Telegram Mini App frontend. This repository contains only public client files; it must never contain the bot token, Telegram IDs, Spreadsheet IDs, Script Properties, or backend source.

## Configure the API endpoint

Before publishing, open `app.js` and verify that `API_URL` contains the current deployed Apps Script Web App URL ending in `/exec`. Do not put credentials or spreadsheet identifiers in this file. The endpoint URL is public and is not an authentication secret.

## Publish with GitHub Pages

1. Create/use the public repository `training-diary-frontend` on GitHub.
2. In a terminal, enter this frontend directory and configure the remote (replace `<GITHUB_USERNAME>`):

   ```powershell
   git remote add origin https://github.com/<GITHUB_USERNAME>/training-diary-frontend.git
   git branch -M main
   git add index.html api.js app.js styles.css README.md .nojekyll
   git commit -m "Prepare TrainingDiary diagnostic frontend"
   git push -u origin main
   ```

3. If prompted, authenticate with GitHub using the browser flow provided by Git or use Git Credential Manager. Do not put a password or token in the remote URL.
4. On GitHub, open **Settings → Pages**. Under **Build and deployment**, choose **Deploy from a branch**, select `main` and `/(root)`, then save.
5. Wait for the Pages URL shown on that settings page. Open it over HTTPS and test in Telegram.

## Update later

From this directory, after editing frontend files:

```powershell
git add index.html api.js app.js styles.css README.md .nojekyll
git commit -m "Update diagnostic frontend"
git push
```

The repository is kept separate from the TrainingDiary backend repository. Always run these commands from the frontend repository directory, not from its parent.

## Files and paths

`index.html` references `styles.css`, `api.js`, and `app.js` with relative paths, so the app works from a GitHub Pages project subpath such as `/training-diary-frontend/`. The official Telegram Web App SDK is loaded from `https://telegram.org/js/telegram-web-app.js?65`.

`api.js` exposes `window.TrainingDiaryApi.createClient({url})` and a reusable `request(action, payload, {requestId})` method. The diagnostic screen uses this client for `session.check`. It sends only `initData`, action, request ID, and payload; it does not send Telegram ID or Spreadsheet ID. Reuse a mutation's `requestId` when retrying the same request. Apps Script remains responsible for authentication and user-to-table routing.

## Separate staging Mini App

The staging pages live under `staging/`: the existing diagnostics page is `/staging/`, and the temporary app UI is `/staging/app.html`. Both use the shared `../api.js`; the app has its own `app.css` and `app.js`. `staging/config.js` must point only to the separate staging Web App `/exec` URL and has no production fallback. The app uses `Telegram.WebApp.initData` and only explicitly allowlisted `staging.app.*` actions. See [APP_README.md](staging/APP_README.md) for staging deployment and checks.

`staging/staging.js` runs the CRUD diagnostic sequence and offers a cleanup action. The application UI does not auto-run mutations; actions only occur after user input. It sends a generated `runId`; record ownership and deletion are enforced in the separate staging Apps Script project. The browser does not choose a Telegram ID or Spreadsheet ID. The client must be configured with the separate staging Web App URL. A production backend normally rejects `staging.*`, but the server-side staging guards are the actual protection; never treat a frontend URL check as authorization.

Publish steps from the repository root:

1. Set the staging endpoint in `staging/config.js`.
2. Commit/push the frontend repository manually when ready. This workspace does not publish changes.
3. Configure the separate staging bot's Mini App URL as `https://<account>.github.io/<repo>/staging/`.
4. Open it separately for each user and use **Очистить мои диагностические записи** after the run.

Apps Script Content Service uses redirects and browser cross-origin POST behavior can vary. The request uses `text/plain` to avoid a preflight request, but the live flow must be verified in Telegram on a phone. If CORS or redirect handling blocks the response, stop and revise the integration transport before using the app.
