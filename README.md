# Mahindra Mile Club — Vercel edition

A Mahindra owners’ community with a leaderboard-first homepage and a multi-user Adrenox trip dashboard with login, device OTP verification, detailed vector maps, journey replay, a date-time range calendar, a public monthly vehicle leaderboard, driving insights, and CSV / GPX / JSON exports. This is an independent, unofficial client, based on the Adrenox Connect 2.0.68 app protocol.

## Run the demo

Use Node.js 24. No third-party npm dependencies are required.

```sh
npm run demo
```

Open http://127.0.0.1:3000. The prefilled credentials are fictional; enter OTP **123456**. Choose a date range and click **Download trips**. Demo routes are synthetic and are not real driven paths. Demo mode cannot be enabled on Vercel.

## Deploy to Vercel

1. Put **this folder alone** in a private Git repository, or select `adrenox-vercel` as the Vercel project's root directory. Do not publish the parent reverse-engineering workspace: it may contain personal exports or login sessions.
2. Create an Upstash Redis database, preferably near Mumbai. Connect it to the project through Vercel Storage for **Production**; the automatically supplied `KV_REST_API_URL` and `KV_REST_API_TOKEN` are supported. Alternatively, set the `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` variables below. Keep preview databases separate.
3. Generate a secret with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` and set `SESSION_SECRET` to that value. Never put it in client code.
4. Import the repository into Vercel. Use framework **Other**, Node.js **24.x**, build command **npm run build**, output directory **dist**. `vercel.json` provides these build settings, the `bom1` function region, headers, and 60-second function limit. The native functions are in `api/`.
5. Set `APP_ORIGIN` to the exact URL users will open, such as `https://your-project.vercel.app`, without a trailing slash. For preview environments, omit this variable to use that deployment's `VERCEL_URL`, or set the exact preview origin. Redeploy after changing environment variables.
6. Open the deployment, sign in, complete device verification, select a vehicle and a date range, and download trips. Check this with your account before inviting others; hosted Adrenox connectivity and live OTP acceptance have not been verified in this build.

Required server variables:

| Variable | Value |
| --- | --- |
| `SESSION_SECRET` | 64 hexadecimal characters generated above |
| `UPSTASH_REDIS_REST_URL` | Upstash HTTPS REST endpoint |
| `UPSTASH_REDIS_REST_TOKEN` | Upstash REST token |
| `APP_ORIGIN` | Exact public origin, especially for custom domains |

Optional limits are documented in `.env.example`. Defaults: six parallel requests per account, 48 across the deployment, 240 requests per account per minute, two-hour sessions, ten-minute data cache. These are client limits, not a claim about Mahindra's supported rate limits. Start with the defaults; if throttled, reduce `MAX_PARALLEL` and `ACCOUNT_REQUESTS_PER_MINUTE`.

## Public monthly leaderboard

The public homepage is branded **Mahindra Mile Club**, an independent Mahindra owners’ community. The leading vehicles appear in the first viewport on desktop and mobile, followed by the full standings. **Join the gang** opens Adrenox login; **My garage** opens the signed-in trip workspace. A restored OTP challenge does not steal focus from the opening leaderboard. Existing browser storage, session keys and export format identifiers are retained for compatibility.

The landing page and `GET /api/leaderboard` are public. After login and vehicle discovery, **every connected vehicle is enrolled automatically**, including accounts with multiple vehicles. The login form explains this before submission. Each vehicle is ranked separately; the public top 50 shows monthly kilometres, optional car nickname, vehicle name/variant, estimated litres used, registration display and sync coverage. A signed-in owner can also see their own vehicle's rank outside the top 50.

- The scoring period runs from the **1st through the last day of the current month in IST**. Only trips whose start date falls in that month count. Cross-midnight/month trips are assigned to their start date; per-minute mileage splitting is not available from summaries.
- Registration numbers are **masked on the server by default**, keeping the last four characters visible (for example `MH •••• 1234`). The selected vehicle's owner can enable **Show this vehicle’s full registration number publicly**, or turn it off again. This preference persists across sign-ins and months. Unmasked plates never enter an anonymous response unless an owner enabled sharing. Routes, precise locations, phone numbers, tokens and VINs are not published.
- Current-month day summaries sync automatically for all connected vehicles after login, with two parallel workers, then refresh every five minutes while the tab is visible. Explicit trip downloads take priority. This is not a scheduled background job: closed tabs and expired sessions do not update standings. The board shows sync coverage and timestamps so partial data is visible.
- The server derives scores exclusively from Adrenox responses. Client-supplied scores are rejected. Atomic Redis updates deduplicate trip IDs, allow corrected distances and removed trips, and reject stale snapshots. A registered vehicle appearing in two accounts shares one entry, identified by a server HMAC of its registration (VIN fallback when absent).
- Owners can save or clear a public nickname (up to 40 characters) for each vehicle. Model and variant remain visible. Nicknames persist across sign-ins and months, independently of plate visibility.
- Estimated fuel used is the sum of each trip’s distance in km divided by its positive, finite reported fuel economy in km/L, stored to the nearest millilitre per trip. Missing or invalid readings are excluded, with covered kilometres and partial estimates explicitly shown; no readings displays “—”. This is an estimate, not measured fuel purchases. Existing distance-only standings acquire estimates on the next monthly sync. Corrections, retries and removed trips update both distance and fuel atomically; fuel does not affect rank.
- Rankings switch to a new monthly key at IST month rollover. Old monthly aggregates/ledgers expire after 100 days without updates. Encrypted display profiles and visibility preferences expire after one year without renewal. These leaderboard records outlive the short-lived login and trip caches. Signing out does not withdraw a vehicle from the leaderboard.

## Date and time selection

The two-month desktop calendar (one month on mobile) includes Today, Last 7 days, Last 30 days, This month and Last 3 months presets. Dates and times always use IST. Downloads are restricted to the rolling **three calendar months ending today**; month-end subtraction clamps to the last valid day. For example, on 23 October, the earliest date is 23 July. Future dates are disabled.

This limit is enforced on the server for day summaries, trip details and routes, including cached responses; changing browser fields cannot bypass it. Older browser records are excluded from the dashboard and backup export, though the existing IndexedDB records are not automatically erased. The upstream API downloads entire days. Start/end times filter trips by their recorded **start timestamp** for the dashboard and filtered CSV; they do not trim a trip's GPX route. Trips missing timestamps cannot match a narrower-than-full-day time filter.

## Download behaviour

- A bounded queue loads days, trip details and route pages concurrently; selected trips receive priority. A Web Worker processes GPS data without blocking the UI.
- Large routes are split into bounded pages below Vercel's response limit. Function requests are short; the browser orchestrates the overall download.
- Redis leases enforce account-wide concurrency across tabs and instances. A 429 response slows the queue and enforces an account-wide cooldown. Transient errors receive at most four attempts with backoff; authentication is never automatically retried.
- Summaries appear immediately. IndexedDB saves completed trips and partial pages, scoped to account and vehicle. Reload, sign in if needed, select the same range, and click Download to resume. Keep the tab open during a running sync; this is not a background job service.
- Recent days are refreshed to discover new trips. Older completed day checkpoints are reused. To force a full historical refresh, export a backup, remove the browser copy, and download again.
- The export controls download CSV for filtered summaries, GPX for the selected route, JSON for one trip, or a JSON backup of all downloaded trips (normalized GPS geometry, telemetry, summaries and details; account identifiers are omitted). Backup import is not implemented. Failed route requests remain visible in sync progress and can be retried; an HTTP 500 cannot be repaired by increasing concurrency.

## Data and account handling

The browser sends credentials only to this deployment over HTTPS; the server forwards them to the fixed Adrenox HTTPS endpoint. Passwords and OTPs are not stored. Tokens are kept in AES-256-GCM encrypted Redis records; the browser receives an opaque HttpOnly, Secure, SameSite=Strict cookie. Trip cache records are also encrypted and expire automatically. Each API operation resolves the requested vehicle from the signed-in account; callers cannot choose an upstream URL or arbitrary VIN.

The deployment operator controls the server and encryption key, so use a deployment you trust. Redis and Vercel process these requests. Browser trip storage is plaintext IndexedDB, accessible to someone using that browser profile. The default sign-out option removes the current vehicle's browser copy; other vehicle copies must be removed individually. Browser storage can be evicted; export backups for long-term retention. The source ZIP excludes local secrets, leaderboard state and trip exports. Demo vehicles and trips are fictional.

Device verification may sign out the user's mobile app. Replacing a conflicting existing session requires the explicit checkbox. Expired tokens require login again; automatic token refresh is not implemented. The stable browser device cookie reduces unnecessary new-device prompts but does not guarantee the upstream will accept a hosted client.

If OTP delivery fails, the sign-in error includes Adrenox's HTTP status, a short protocol error code when available, and its redacted failure message. Both `Code` (login) and `code` (MFA) are recognized. Full response bodies and tokens are not logged or returned; failed sends are not automatically retried or treated as successful verification. This diagnostic handling does not guarantee SMS delivery by Adrenox.

The observed Adrenox message “OTP generation has reached maximum limit for the day” is returned as `OTP_DAILY_LIMIT` (HTTP 429), even when Adrenox sends HTTP 200. Follow its instruction to try the next day. Its reset time is unknown, so no countdown or automatic retry is scheduled; this website cannot reset the upstream quota.

Detailed map tiles load from OpenFreeMap, which receives the IP address and viewed map area. Choose Offline for the bundled low-detail basemap. Trip files and Adrenox tokens are never sent to the map provider. All displayed times use IST. Replay uses packet timestamps; displayed GPS speeds are estimates, and undocumented raw field units are not invented.

## Development and verification

```sh
npm run check
npm test
npm run build
npm run package
```

`npm run package` produces `artifacts/adrenox-atlas-vercel.zip` from an explicit source allowlist. Run `npm run dev` for local live development. A stable local encryption key is generated in `.local/session-secret` unless `SESSION_SECRET` is supplied. Leaderboard state is encrypted in `.local/leaderboard.enc` and survives restarts; demo state uses separate files. `.local/` is ignored by Git, Vercel and the source ZIP. Local authentication sessions remain in memory, so a restart requires login. Production always requires Redis. Never disable TLS certificate validation to work around connection errors.

The tests use synthetic upstream responses. Production deployment, Vercel regional reachability, Redis credentials, account-specific responses and real Adrenox login require a live smoke test after deployment. There is no analytics, billing, messaging, or public route sharing. Monthly vehicle totals are public as described above.

Architecture references: [Vercel Node functions](https://vercel.com/docs/functions/runtimes/node-js), [function limits](https://vercel.com/docs/functions/limitations), [Upstash REST API](https://upstash.com/docs/redis/features/restapi). Bundled mapping library licenses are in `public/vendor/`.
