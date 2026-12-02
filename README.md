# Signup Automation (prototype)

A local Electron desktop tool with five tabs: **Configuration**, **Automation**, **Service**, **Temp Mail Site**, and **Free Browser**. It uses the shadcn dark theme by default. **Twilio**, **OpenAI**, **Bumrungrad**, **Topgolf**, and **Facebook** can be checked independently in Configuration, and selected services run in sequence. The temp-mail website and the active service are embedded with `WebContentsView` and driven through DOM automation in the main process. Zustand keeps renderer state (active tab, current URL, extracted email/code, flow stage) in sync while automation switches focus between tabs.

## Setup

```bash
npm install                             # postinstall also downloads Electron's binary
npm run db:setup                        # migrate + seed SQLite
npm run dev
```

`npm run typecheck` and `npm run build` are the fast verification commands. `npm run dist:dir` produces an unpacked packaged app.

## Notes

- Only one temp-mail site is seeded: **https://temp-mail.org/en/**. It is the sole option in the **Selected site** dropdown.
- **Twilio flow**: on Start the app reads the generated temp-mail address, opens `https://www.twilio.com/try-twilio`, fills stage 1 (name, email, password, terms checkbox), and submits. Stage 1 waits 5 seconds after filling so the CAPTCHA token can settle.
- The app watches the temp-mail inbox for the Twilio verification mail, opens the message link, extracts the code from the table/span, and fills Twilio stage 2.
- Twilio stage 3 selects the country from the number API response (country name/code/dial code, with prefix matching against the page options), fills `national_number`, waits 5 seconds, and submits it. It then waits 2 seconds and tries 3 more fresh numbers from the same range, one at a time with a 2-second pause after each submission and a 5-second wait before each submission. If Twilio shows **Too many attempts. Please try again after some time.**, the number retries are skipped and the flow moves on.
- After those form-3 retries, the flow opens `https://auth.twilio.com/login?iss=https%3A%2F%2Flogin.twilio.com%2F`, submits the stage-1 email, waits 5 seconds on the password form for the CAPTCHA, and submits the stage-1 password. When form-3 appears again it tries 2 more fresh numbers with the same 5-second pre-submit wait and 2-second post-submit wait; on “Too many attempts” it skips the remaining retries, then resets to the signup URL and continues with a fresh temp-mail address.
- **OpenAI flow**: on Start the app opens `https://platform.openai.com/login`, clicks **Continue with phone**, pastes `full_number` from the same number API into the phone field (OpenAI auto-detects the country), submits, enters the generated password, and submits. If form 2 reports that the phone number is invalid, the app fetches a fresh number and retries the same phone form. Once the **Check your phone** code form appears, it is left untouched for 2.5 seconds before the flow resets to the login URL. If the password step shows **Failed to create account**, the attempt is recorded as a failed completed flow and the service restarts from the beginning with a new number. Temp mail is not opened or used for this service.
- **Bumrungrad flow**: on Start the app opens the phone sign-up authorize URL, pastes `full_number` into the phone field (the site auto-detects the country), and submits **Continue**. It waits 5 seconds on the next verification screen, returns to the base URL, waits 5 seconds, and the next round begins. Temp mail is not opened or used for this service.
- **Topgolf flow**: on Start the app opens `https://mobile.dev1.tee.topgolf.com/`, pastes the response’s `full_number` into the phone field so the site auto-detects the country, and submits **Continue** without triggering a page reload. It waits 5 seconds on the verification-code page, then the next round starts from the base URL. Temp mail is not opened or used for this service.
- **Facebook flow**: on Start the app opens `https://www.facebook.com/register`, fills first name, surname, an 18+ date of birth, gender, `full_number` in the mobile number field, and password, then submits. If Facebook reports an invalid mobile number error, it fetches a fresh number and retries up to 5 times before moving on. Once the next page loads, it waits 5 seconds, resets the browser session, and starts the next round. Temp mail is not opened or used for this service.
- Form 1 of each service waits 5 seconds before the next attempt begins, giving the page and CAPTCHA/session token time to settle.
- The **Browser environment** card in Configuration can independently enable timezone, locale, geolocation, WebRTC leak guard, and an optional proxy. Each fetched number resolves to a default country profile (IANA timezone, locale, and country-level coordinates), and all overrides are applied to Service, Temp Mail, and Free Browser together — no separate sessions. The last environment is reapplied after every browser reset. Proxy rules support `{countryCode}`, `{country}`, `{dialCode}`, and `{timezone}` placeholders; blank/disabled means a direct connection. Only a working proxy changes the request IP.
- Ranges are assigned per service in Configuration. Choose a service tab, then check the ranges it should rotate through; leaving all unchecked rotates through every enabled range. A **Show selected only** checkbox hides unselected ranges for easier review. Each row shows the country detected from its calling-code prefix, and the search box filters ranges by number or country as you type. New ranges can be added with an optional country override; the list scrolls, and each row has a × button to delete that range.
- Selected services run one after another in a loop. Each service completes 5 attempts, then the app resets all embedded browser sessions, reloads the next service and temp-mail base URLs, and waits 90 seconds before continuing. The cycle repeats until Stop is pressed.
- Every service keeps its own range rotation position, so each batch continues from the next range assigned to that service.
- The **Temp Mail Site** tab shows the embedded website with **Extracted email** and **Extracted code** fields. **Delete address** starts the next Twilio attempt with a fresh email.
- The **Service** tab keeps its current URL in main-process state and the Zustand store, so switching tabs does not restart the form.
- Number parsing supports `data.full_number`, `data.no_plus_number`, `data.national_number`, country fields, and common flat shapes. The API still requires a `mauthapi` header (`mauthapi="token"`); **Test getnum** uses the unsaved form value.
- Service selectors live in `server/automation/services/twilio.ts`, `server/automation/services/openai.ts`, `server/automation/services/bumrungrad.ts`, `server/automation/services/topgolf.ts`, and `server/automation/services/facebook.ts`; temp-mail selectors live in `electron/tempMailView.ts`. All are best-effort for live tuning.
- SMS verification is intentionally out of scope; Twilio stops after its final phone submission, OpenAI stops after password submission, Bumrungrad stops after the verification screen, Topgolf stops after the 5-second wait on the verification-code page, and Facebook stops after the 5-second wait on the post-submit page.

## Persistence

SQLite lives at `prisma/data/app.db`. Settings, ranges, providers, services, runs, and run logs are stored there. Use **Save settings** in Configuration; values survive restarts.
