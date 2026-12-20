# Restroom Check — Chili's #605

Hosts, bussers and runners scan a QR code in each restroom, tap through the reset checklist, and log it. Managers get a live board, phone alerts from the installed app when a restroom is overdue, slips under 90% on time, or has a problem, and an on-time report for coaching. Guests can scan a second QR code to flag a problem.

Runs on Cloudflare (Worker + D1 + a 5-minute timer), the same setup as Schedule Bridge. The free plan covers it.

## What's in here

| Path | What it is |
|---|---|
| `src/worker.js` | The whole backend: API, sign-in, alerts, reports |
| `schema.sql` | Database tables (fresh install) |
| `migrations/` | Changes to apply to an existing database |
| `public/` | The pages (team scan, guest, board, report, admin, QR print) and `sw.js`, which shows phone alerts |
| `wrangler.toml` | Cloudflare settings |

## Install (one time, about 10 minutes)

Run these in the project folder.

1. `npm install`
2. `npx wrangler login`
3. `npx wrangler d1 create restroom-check-605`
   Copy the `database_id` it prints into `wrangler.toml` (replace `PASTE_DATABASE_ID_HERE`).
4. `npm run db:init`
5. `npx wrangler secret put APP_SECRET`
   Paste a long random string (for example the output of `openssl rand -base64 32`). It signs logins and scrambles PINs, so don't change it later or every PIN stops working.
6. `npx wrangler secret put SETUP_CODE`
   Any code you'll remember. It's only used once, to create the first manager login.
7. Make the phone-alert keys (one time, never change them or every phone has to turn alerts on again):
   ```
   node -e "const {privateKey:k}=require('crypto').generateKeyPairSync('ec',{namedCurve:'prime256v1'});const j=k.export({format:'jwk'});require('fs').writeFileSync('/tmp/vapid.json',JSON.stringify(j));console.log(Buffer.concat([Buffer.from([4]),Buffer.from(j.x,'base64url'),Buffer.from(j.y,'base64url')]).toString('base64url'))" | npx wrangler secret put VAPID_PUBLIC_KEY
   npx wrangler secret put VAPID_PRIVATE_JWK < /tmp/vapid.json && rm /tmp/vapid.json
   ```
8. `npm run deploy`
   Wrangler prints the app's address, something like `https://restroom-check-605.<your-subdomain>.workers.dev`.

## First run

1. Open the app address and tap **Set up the app**.
2. Enter the setup code, your name, and a 6-digit PIN. The Men's and Women's restrooms are created for you.
3. On **Admin**:
   - **Team:** set the 4-digit team PIN, then add hosts, bussers and runners (one at a time, or paste a list). They sign in with the team PIN and tap their name. Managers get their own 6-digit PIN.
   - **Restrooms:** rename or add more (a family restroom, say).
   - **Print QR codes:** prints a TEAM card and a GUEST card per restroom.
   - **Phone alerts:** each manager opens the **Board** on their phone and taps **Turn on phone alerts**. A test alert pops up right away.

## Day to day

- **Host, busser or runner:** scan the TEAM card, enter the team PIN and tap their name once per shift (the phone remembers them for 14 hours), tap all six items, then tap **Log reset**. If something can't be fixed on the spot, they tap **Something's wrong**, pick what it is, and can add a note or photo. Any items they already tapped get logged as a partial reset. **Get reminders on this phone** gives them a heads-up 5 minutes before a restroom is due, only while they're on shift (signed in or checked something in the last 4 hours).
- **Guest:** scans the GUEST card, picks what needs attention, and taps Send. No sign-in.
- **Manager on duty:** the **Board** shows each restroom as Good, Watch or Miss, plus open issues with photos. Tap **Mark fixed** when an issue is handled. **Turn on alerts** makes that screen chime too, which is handy on the office PC or a host-stand tablet.
- **Report:** on-time % by day, lunch and dinner, by restroom, and checks per team member. **Download CSV** exports every check.

## Defaults (change on Admin)

| Setting | Default |
|---|---|
| Hours | 11:00 AM to midnight, every day |
| Check every | 30 min |
| Watch | 30 min since the last check |
| Miss + manager alert | 45 min since the last check |
| Under-90% alert | When a restroom's on-time % for the day drops below 90% |
| Repeat manager alerts | Every 5 min until someone taps **On it** or **Snooze 15 min**, checks the restroom, or marks the issue fixed |
| Team heads-up | 5 min before a restroom is due |
| Lunch / dinner split | 4:00 PM |
| On time | Good 90%+, Watch 75–89%, Miss under 75% |

"On time" is the share of 30-minute windows with at least one logged check. Windows still running don't count until they end.

## Good to know

- **Photographed QR codes:** if a team code gets passed around so people can "check" from the host stand, tap **New team QR** on Admin and reprint. The old code stops working right away.
- **Phone alerts** come from the installed Restrooms app, no extra app needed. Android: Chrome. iPhone: add the app to the Home Screen from Safari first. For a louder sound on Android, open the Restrooms app's notification settings and pick a sound; you can also let it through Do Not Disturb. Signing out turns alerts off on that phone.
- **ntfy (optional):** Admin can also copy the first alert of each problem to an ntfy link. Anyone with that link can read those alerts.
- **Photos** are shrunk on the phone before upload and deleted automatically after 30 days.
- **Time zone** is set to `America/Detroit` in `wrangler.toml`.
- **Team data** is names, roles, scrambled PINs and check times. The PINs themselves are never stored.
- Keep the paper log on the door. Guests see it, and it's your backup if Wi-Fi goes down.

## Local testing

```
printf 'APP_SECRET="local-dev-secret-0123456789abcdef"\nSETUP_CODE="test"\n' > .dev.vars
npm run db:init:local
npx wrangler d1 execute restroom-check-605 --local --file=migrations/002_phone_alerts.sql   # only for a database made before phone alerts
npm run dev
```

Then open http://127.0.0.1:8787. To fire the 5-minute timer by hand: `npx wrangler dev --test-scheduled` and visit `/__scheduled?cron=*/5+*+*+*+*`.
