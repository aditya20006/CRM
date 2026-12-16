# Deploying to Vercel (free tier)

Total time: about 15 minutes. You need four free accounts: **GitHub**, **Vercel**, **Neon** (created for you through Vercel) and **OpenRouter**.

What runs where:

- **Vercel** hosts the Next.js app (pages and API routes).
- **Neon** is the Postgres database. Its free tier is enough. You never write a connection string by hand: the Vercel integration injects `DATABASE_URL`, and the app creates its tables and loads the seed data on first request.
- **OpenRouter** provides the model (free `:free` models).

---

## Step 1: Get an OpenRouter key

1. Go to https://openrouter.ai and sign in (Google or GitHub works; no card needed).
2. Open https://openrouter.ai/keys and click **Create Key**. Name it `contact-profile-agent` and leave the credit limit empty.
3. Copy the key (it starts with `sk-or-v1-`). You only see it once, so keep it in a password manager or a note for Step 5.
4. Optional but recommended: also paste it into the local `.env` file after `OPENROUTER_API_KEY=` so `npm run dev` works locally.

> Free accounts are limited to about 50 free-model requests per day and 20 per minute. A full demo (3 profile builds + 7 live events + a few corrections) uses about 15. Adding $10 of credits on OpenRouter raises the daily limit to 1,000, even for free models.

## Step 2: Put the code on GitHub

The project folder is already a git repository with one commit (Git and Node.js are installed).

1. Go to https://github.com/new.
2. **Repository name:** `contact-profile-agent`. Choose **Private** or **Public**. Do **not** tick "Add a README", ".gitignore" or a license (the repo must start empty).
3. Click **Create repository**. GitHub shows a page with commands. Use the URL from the "…or push an existing repository" box, for example `https://github.com/<your-username>/contact-profile-agent.git`.
4. Open PowerShell in the project folder (`C:\Users\User\Downloads\Profile Agent`) and run, replacing the URL:

   ```powershell
   git remote add origin https://github.com/<your-username>/contact-profile-agent.git
   ```

   ```powershell
   git push -u origin main
   ```

   A browser window opens the first time and asks you to sign in to GitHub. Approve it.
5. Refresh the GitHub page. You should see the files. `.env` is **not** uploaded: it is in `.gitignore`, so your key stays local.

> The first commit was made with a placeholder author ("Contact Profile Agent"), because Git had no identity configured on this machine. To make future commits show as you, run these once before your next commit:
> `git config --global user.name "Your Name"` and `git config --global user.email "you@example.com"`.
> To also re-author the existing commit before pushing: `git commit --amend --reset-author --no-edit`.

## Step 3: Create the Vercel project

1. Go to https://vercel.com/signup and choose **Continue with GitHub** (Hobby plan, free).
2. On the dashboard click **Add New… → Project**.
3. Under **Import Git Repository**, find `contact-profile-agent` and click **Import**. If it is not listed, click **Adjust GitHub App Permissions**, grant access to that repository, and return.
4. On the **Configure Project** screen:
   - **Framework Preset:** Next.js (auto-detected)
   - **Root Directory:** `./`
   - **Build and Output Settings:** leave the defaults
   - **Environment Variables:** add these now:

     | Key | Value |
     |---|---|
     | `OPENROUTER_API_KEY` | your `sk-or-v1-…` key |
     | `OPENROUTER_MODEL` | `nvidia/nemotron-3.5-super-vl:free` |
     | `OPENROUTER_FALLBACK_MODELS` | `google/gemma-4-31b-it:free,z-ai/glm-5.3:free` |
     | `OPENROUTER_REASONING_TOKENS` | `1500` |
     | `GEMINI_API_KEY` | optional: your Google AI Studio key (Gemini first, OpenRouter as backup) |
     | `GEMINI_MODEL` | optional, `gemini-3.8-flash` |
     | `DEMO_PASSWORD` | a password you choose; everyone signs in with it |
     | `SESSION_SECRET` | any long random string (signs the sign-in cookie) |

5. Click **Deploy**. The first build takes about 1–2 minutes. It succeeds even without a database, but **don't share the URL yet**: without Step 4 the data is not persistent.

## Step 4: Add the Neon database (no manual config)

1. In the Vercel project, open the **Storage** tab.
2. Click **Create Database**, choose **Neon** (Serverless Postgres), then **Continue**.
3. Accept the Neon terms. Pick the **Free** plan and the region closest to you (for example `Washington, D.C., USA (iad1)`, Vercel's default region). Name it `contact-profiles`, then click **Create**.
4. On the **Connect Project** screen, keep all environments (Development, Preview, Production) ticked and click **Connect**. Vercel now adds `DATABASE_URL` (plus a few other `PG*` variables) to the project automatically.
5. Redeploy so the app picks up the new variable: **Deployments** tab → **⋯** on the latest deployment → **Redeploy** → **Redeploy**.

You don't need to run any SQL. On the first request, the app creates its tables and loads the 3 contacts, 141 emails, 6 meetings and 9 notes.

## Step 5: Check the deployment

1. On the project **Overview**, click **Visit** (your URL looks like `https://contact-profile-agent-xxxx.vercel.app`).
2. You land on Marcus Vance. The profile shows "Reading Marcus's emails…" and fills in within about 30–90 seconds on free models.
3. Open Elena and Jordan once each so their profiles are built before your demo.
4. Try the [demo script in the README](README.md#demo-script-about-5-minutes).

### Recommended Vercel settings (optional)

- **Settings → Functions → Fluid Compute:** make sure it is **enabled** (the default for new projects). It allows the 300-second function duration that long model calls may need on free models.
- **Settings → Deployment Protection:** if reviewers can't open the link, set **Vercel Authentication** to *Disabled* for production, or share a protection-bypass link.

---

## Before each demo

- Click **Reset** (bottom left) to restore the seed data. Profiles rebuild when opened, so open all three contacts a few minutes before the call.
- If a profile shows **Build failed** or **Last update failed**, it is almost always the free-model rate limit. Wait a minute and click **Retry**. The previous profile stays visible the whole time.
- For a guaranteed-smooth demo, set `OPENROUTER_MODEL` to a specific strong model (for example a paid `google/gemini-2.5-flash` with a few dollars of credit) in **Settings → Environment Variables**, then redeploy.

## Updating the deployment

Every `git push` to `main` redeploys automatically:

```powershell
git add -A
```

```powershell
git commit -m "Describe the change"
```

```powershell
git push
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| "Connect a model to build profiles" | `OPENROUTER_API_KEY` is missing in Vercel. Add it under Settings → Environment Variables, then redeploy. |
| "Model provider returned 401" | The key is wrong or was revoked. Create a new one in Step 1. |
| "Model provider returned 429" / "temporarily rate-limited upstream" | The free model's provider is overloaded (shared pool, not your account). Wait a minute and Retry, or put a different free model first in `OPENROUTER_MODEL`. |
| "returned an empty response" | A reasoning model ran out of tokens while thinking. Lower `OPENROUTER_REASONING_TOKENS` (or set it to `0`), or switch model. |
| Redirected to the sign-in page in a loop | `SESSION_SECRET` changed or is missing. Set it once and redeploy. |
| An open tab errors right after a deploy | It reloads itself once onto the new version. If not, refresh. |
| Data disappears between visits | `DATABASE_URL` isn't set. Redo Step 4 and redeploy. |
| Build fails on Vercel | Open the deployment → **Build Logs** and check the first red line. Run `npm run build` locally to reproduce. |
