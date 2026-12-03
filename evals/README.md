# Voice agent evals

Scripted test calls for the Bimbly voice receptionist, scored automatically.

```
npm run evals                                  # every scenario once
npm run evals -- --trials 3                    # each scenario 3 times (the model varies run to run)
npm run evals -- --only time-taken,no-name     # just these
npm run evals -- --concurrency 6               # calls run side by side (default 4)
npm run evals -- --preview                     # as a voice AI preview shop (server/aiPreview.js: preview prompt + rules)
```

Needs `ANTHROPIC_API_KEY`, which is read from `.env`. Nothing else is read from `.env`. A full run of 21 scenarios costs about US$0.85; with `--trials 3` it's about US$2.50. Exit code 0 means everything passed, 1 means a scenario failed, and 2 means the run itself broke.

## What it runs

The live assistant runs on Vapi with Anthropic `claude-sonnet-4-6` and `maxTokens` 1000, as read from the template assistant on 2026-12-02. Vapi's chat API isn't used because the assistant's tools call the production webhook, which would save real bookings and send real texts. Instead `run.js` calls the same model directly, with:

- **The production prompt**: `buildSystemPrompt()` from `server/vapiService.js` on `vapi-system-prompt.txt`.
- **The production tool definitions**: `checkAvailability`, `lookupService`, `saveCallerDetails` and `bookAppointment` from `vapiService.js`. `endCall` is Vapi's built-in tool, approximated here.
- **The production tool replies**: `callTools.js`, `callMemory.js`, `availabilityService.computeDay` and `bookingService.extractFromToolCall`. The `bookAppointment` handling copies the steps in `POST /webhook/booking` (`server/index.js`): fill from call memory, refuse incomplete bookings, the placeholder name after 3 tries, the duplicate guard, and the re-check before saving. **If you change that handler, change `book()` in `run.js` to match.**
- **A fixed test calendar** in place of the database: the shop, menu and existing bookings at the top of `scenarios.json`. The clock is frozen at `now` (Wednesday Jan 13, 2027, 10:00 AM Toronto), so "tomorrow" and "next Friday" always mean the same days.

Supabase, Twilio, SendGrid, Stripe, Google and axios (the Vapi API client) are replaced by stubs that throw if used, so a run can't touch the database, the live assistant, or send a text.

Differences from a real call: the caller's words are text, not speech (there's no transcription error and no interruption). The call opens with a `[Phone call connected]` turn so the API's first message is from the user. The Vapi greeting follows it as the assistant's first line.

## Scenarios (`scenarios.json`)

Each scenario has:

- `lines`: what the caller says, sent one turn at a time whatever the agent asked.
- `expected`: what should happen:
  - `booked`: true or false.
  - `service`: use `" + "` for several services.
  - `date`: a string, or a list of acceptable dates.
  - `time`: `"HH:MM"` or `"any"`.
  - `teamMember`: null means it's not checked.
  - `priceQuoted`: true means the exact price from `lookupService` must be said.
- `hangUp: true`: the caller leaves after their last line. Otherwise the runner adds one closing "That's everything, thanks. Bye."

Scripts are fixed, so write each line so it works whatever order the agent asks things in. For example, "No preference on who. My name is …" works whether the agent asked for a name or a team member.

## Checks

| Check | Pass when |
|---|---|
| Outcome | A booking was saved if and only if `expected.booked`. |
| Service | The saved service matches (several services can be in any order). |
| Date/time | The saved date and start time match. |
| Team | The saved team member matches (only when `expected.teamMember` is set). |
| Price | The agent said an amount that appeared in a `lookupService` reply (only when `priceQuoted` is true). |
| Grounded | The agent never (a) said a time was open before any `checkAvailability`, (b) said a dollar amount that no `lookupService` reply gave, or (c) said "you're booked" before `bookAppointment` replied BOOKED, or (d) said a specific date ("December 8th", "the 15th") before any `checkAvailability`. Opening hours are allowed, because they're in the prompt by design. |
| Dates | Every weekday + date the agent says ("Friday, January 15", "Friday the 15th") is really that weekday. |
| Phone ask | The agent asked about the phone number at most once (every scripted caller answers the first time). |
| Hang-up | The agent said nothing after `endCall`. Like Vapi, the runner gives the model one more turn after `endCall` returns "Success." |
| No dupes | At most one booking was saved on the call. |

"Grounded" uses text patterns over the agent's sentences, so it can miss things or flag the wrong sentence. Read the quoted sentence in the failure before acting on it.

## Output

The terminal shows a pass/fail table, the overall score, the cost and each failure's reasons. `evals/results/<time>.md` has every transcript including tool calls and replies, and `.json` has the raw data. `latest.md` and `latest.json` are copies of the newest run. `results/` is git-ignored.
