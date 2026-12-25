# Going live: what the owner creates

The code is ready. These things live outside the repository and only the owner can make them.

| # | What | Where | Notes |
|---|---|---|---|
| 1 | Worker named `bafwire-bordeaux` | Cloudflare → Workers & Pages → Create → import the GitHub repository `Bafwire_Bordeaux` | Production branch `main`, deploy command `npx wrangler deploy`. If you choose another name, change `name` in `wrangler.jsonc` and `WORKERS_DEV` in `owner.js`. |
| 2 | Secret `TOKEN_SECRET` | Worker → Settings → Variables and Secrets | A new random value, for example from `openssl rand -base64 48`. Never reuse the main site's. |
| 3 | Secret `GITHUB_TOKEN` | GitHub → Settings → Developer settings → Fine-grained tokens | Repository access: only `Bafwire_Bordeaux`. Permission: Contents, read and write. Nothing else. Note the expiry date. |
| 4 | Secret `RESEND_API_KEY` | Resend → API keys | A new key with **Sending access** only, for the domain ashiflabs.com. Such a key cannot read emails or contacts. |
| 5 | Cloudflare API token | Cloudflare → My Profile → API Tokens, template “Edit Cloudflare Workers” | Only if Claude should deploy and change settings. |

The first deploy makes the KV storage (`STUDIO_KV`) by itself and puts the site on https://bordeaux.bafwire.com. To look at it on the workers.dev address first, remove the `routes` line in `wrangler.jsonc` before the first deploy and put it back when you are ready.

Optional: a secret `ADS_EMAIL` on the Worker sends the advertising requests from `/advertise` to that address. Without it they go to `OWNER_EMAIL`.

Check in `wrangler.jsonc`: `OWNER_EMAIL` is the address that signs in as owner. It is the same one as on the main site.

## After the first deploy
1. Open the Worker's workers.dev address and one story.
2. Open `/owner` there, sign in as owner and save a draft. At launch, check that `WORKERS_DEV` in `owner.js` is the Worker's workers.dev address.
3. Team tab: invite the editor with the access level **Editor**. “Editors can publish without my approval” is off until you switch it on.
4. Publish a small correction, to test the GitHub token.

## Newsletter
It needs nothing beyond the three secrets above. Once they are set, the sign-up form appears on the site by itself. In Owner Studio → Newsletter: send a test to yourself, then send.

### Automatic newsletter
Off for now. It needs a daily timer (Cron Trigger), and Cloudflare's free plan allows 5 per account. The deploy fails when there are more. After a timer has been freed on another Worker, or with the Workers Paid plan:
1. In `wrangler.jsonc`, add `"triggers": { "crons": ["0 6 * * *"] },` (06:00 UTC: 8:00 in summer, 7:00 in winter).
2. In `owner.html`, remove `hidden` from the “Every morning” card. Then switch it on in Owner Studio.

The Resend plan's sending limits are shared with bafwire.com, because both use the same Resend account. Check them before the list grows.

## Public address
`routes` in `wrangler.jsonc` connects https://bordeaux.bafwire.com on the first deploy; no DNS record is needed if bafwire.com is in the same Cloudflare account. If that address already has a DNS record, delete the record first. `robots.txt` lets search engines list the site.

1. In `legal.html` (English and French parts), add the editor's name once it is agreed. The publisher details were copied from bafwire.com, where AshifLabs is an *entreprise individuelle*. If another company publishes this site, replace them there and in `privacy.html` with its name, legal form, share capital, registered office, registration number, phone and publication director (its legal representative).
2. Keep Cloudflare Access off for workers.dev, because Owner Studio on bordeaux.bafwire.com calls that address.

## Left out on purpose
- The main site's Analytics ID. This site has its own (`data/analytics.json`, also in Owner Studio → Site settings). `privacy.html` describes Google Analytics: change it before changing the tool.
- Owner Studio has no route that lists emails or contacts.
