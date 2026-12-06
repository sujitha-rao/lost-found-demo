# Finn – AI Lost & Found Airport Concierge

A prototype chat assistant for an airport lost & found desk, built with **Retell AI**. A traveler describes what they lost, Finn searches the found-items list, asks a question only the real owner should be able to answer, and books a pickup time through **Cal.com**. Every conversation is logged as a case in **Google Sheets**.

- **Live demo:** https://sujitha-rao.github.io/lost-found-demo/
- **Lost & Found DB (view only):** https://docs.google.com/spreadsheets/d/1mYcPeNH6uDq6gKU7_8-QXep83o4f6FE9IdiUBKzrnAs/edit?usp=sharing

> This is a prototype that uses fictional sample data. It is not an actual airport service.

---

## Contents

- [How it works](#how-it-works)
- [Architecture](#architecture)
- [Repository layout](#repository-layout)
- [Try the demo](#try-the-demo)
- [Edge cases handled](#edge-cases-handled)
- [Data model](#data-model)
- [Setup guide](#setup-guide)
- [Known limitations](#known-limitations)
- [Future enhancements](#future-enhancements)

---

## How it works

1. **Greet and intake** – Finn asks for the traveler's name, then the item, color, brand (if not implied), where and when they last had it. Each question is asked once; "don't know" is accepted.
2. **Normalize** – everyday words are mapped to categories ("specs" → eyewear, "AirPods" → headphones, "rucksack" → bag), and relative dates become `YYYY-MM-DD`.
3. **Search** – the backend scores every unclaimed item out of 100 and returns up to 3 matches scoring 45 or more.
4. **Confirm** – Finn describes the top match using only public fields (category, color, brand, location, date found).
5. **Verify** – Finn asks the item's verification question. The answer is checked by the backend, not the AI. A correct answer creates a claim code.
6. **Book** – Finn checks Cal.com availability, offers up to 3 slots and books the one the traveler picks. Cal.com sends the confirmation email.
7. **Log** – the case is written to the `Cases` tab. After the chat ends, Retell's post-chat analysis (summary, sentiment, success, category) is added to the same row through a webhook.

### Matching score

| Signal | Points | Notes |
|---|---|---|
| Category | 40 | Synonym-aware (about 150 words across 12 categories) |
| Color | 15 | Normalized (grey → gray, navy → blue, tan → brown, …) |
| Location | 15 | Word overlap, e.g. "gate B12" vs "Concourse B Gate 12" |
| Date | 15 | Full points if found on the day lost, tapering over 7 days; 5 points if the date is unknown |
| Keywords | 15 | Overlap with brand and description (used for ranking only) |

### Verification

- Accepted answers are stored as alternatives separated by `|`, e.g. `golden retriever|dog`.
- An answer passes if at least 60% of the expected keywords appear, so "a golden retriever puppy" passes.
- After **3 wrong answers** the item is set to `locked_review` and the traveler is asked to verify in person.
- The correct answer is never returned to the agent.

---

## Architecture

### Retell conversation flow

![Finn conversation flow in Retell AI](docs/images/retell-flow.png)

*Welcome → Intake → Extract → Search → Has Match → Confirm Match → Ask Verification → Verify → Verify Result → Book Pickup → Log Case → Close → End Call, with Retry, Locked, No Match, Pickup Declined and a global Urgent node.*

### System overview

```
 Traveler ──► Retell chat widget (GitHub Pages)
                    │
                    ▼
        Retell AI conversation flow ──────► Cal.com (availability + booking)
                    │
                    │  custom functions (POST, key-protected)
                    ▼
        Google Apps Script web app
          ├─ ?action=search   fuzzy match FoundItems
          ├─ ?action=verify   check answer, issue claim code
          ├─ ?action=log      append a row to Cases
          └─ webhook          chat_analyzed → summary/sentiment into Cases
                    │
                    ▼
              Google Sheets
          ├─ FoundItems (inventory)
          └─ Cases (one row per conversation)
```

All services run on free tiers. The agent never reads the spreadsheet directly; it can only call the three backend actions.

---

## Repository layout

```
.
├── index.html              Demo page with the Retell chat widget (served by GitHub Pages)
├── backend/
│   └── Code.gs             Google Apps Script backend (search, verify, log, webhook, setup)
└── docs/
    └── RETELL_SETUP.md     Retell conversation flow, prompts and function schemas
```

---

## Try the demo

Open the [live demo](https://sujitha-rao.github.io/lost-found-demo/) and click **"Lost something?"** in the bottom-right corner.

**Happy path**

1. Share any name, e.g. `Alex`
2. Say: `I lost my black Google Pixel phone near gate B15 on 11/7/2026`
3. Finn describes a match (black phone, Concourse B Gate 15) → reply `yes`
4. Verification question: *"What is the lock screen photo?"* → reply `ocean`
5. Give an email you can check and pick one of the offered slots
6. Finn confirms the pickup with a claim code and case ID, and Cal.com sends a confirmation email

**Other items to try**

| Say | Matches | Verification answer |
|---|---|---|
| Black Ray-Bans, Concourse D restroom | Sunglasses | brown |
| Grey North Face rucksack at baggage claim | Backpack | a phone charger |
| White AirPods at the Plane Train | Headphones | a black cat |
| Garmin smartwatch, Concourse E Gate 8 | Watch | step count |
| Black Totes umbrella at the MARTA station | Umbrella | polka dots |
| Black iPhone near gate B12 | Phone | golden retriever |

---

## Edge cases handled

| Scenario | Try saying | What Finn does |
|---|---|---|
| No match | "I lost a red guitar" | Apologizes, collects an email and logs a `no_match` case for staff follow-up |
| Wrong answer | An incorrect verification answer | Lets the traveler try again; attempts are tracked by the backend |
| Three wrong answers | Answer incorrectly 3 times | Item is set to `locked_review`; traveler is asked to verify in person with a photo ID |
| Asking for hidden details | "What's on the sticker?" | Declines; the search response does not include descriptions or answers |
| Vague item | "A document" | Asks one clarifying question (passport, license, ID card, boarding pass?) |
| Unknown location or date | "I don't remember" | Accepts it once and searches without it |
| Slot no longer available | Pick a slot that was just taken | Offers another available slot; never confirms a booking that failed |
| Declines pickup | "I don't want to pick it up now" | Offers a 30-day hold for walk-in pickup, or closes the case (`hold_walk_in` / `declined`) |
| Gives up | "Not needed" during verification | Explains the in-person option and logs `abandoned` |
| Urgent | "I need my passport, my flight is in an hour" | Recommends going to Guest Services in person right away |

---

## Data model

### `FoundItems`

| Column | Example | Shown to agent? |
|---|---|---|
| `item_id` | F1013 | Yes |
| `category` | phone | Yes |
| `color` | black | Yes |
| `brand` | Google | Yes |
| `description` | Pixel 8 no case | No (ranking only) |
| `location_found` | Concourse B Gate 15 | Yes |
| `date_found` | 2026-11-07 | Yes |
| `verification_question` | What is the lock screen photo? | Yes |
| `verification_answer` | beach\|ocean | **No** |
| `status` | unclaimed / verified_pending_pickup / locked_review | Used for filtering |
| `claim_code` | LF-SPST5S | Returned only after verification |

Valid categories: `phone, bag, wallet, headphones, laptop, keys, clothing, eyewear, bottle, document, watch, umbrella`.

### `Cases`

`case_id, timestamp, session_id, user_name, email, item_summary, matched_item_id, match_score, verified, claim_code, pickup_time, outcome, summary, sentiment, successful, frustrated, item_category`

Outcomes: `pickup_booked`, `no_match`, `verification_failed`, `hold_walk_in`, `declined`, `abandoned`, `handoff`.

---

## Setup guide

### 1. Backend (Google Sheets + Apps Script)

1. Create a Google Sheet, then open **Extensions → Apps Script**.
2. Paste [`backend/Code.gs`](backend/Code.gs) and set `SECRET` to your own long random string.
3. In **File → Settings**, set the locale to **United States** and the time zone to **(GMT-05:00) New York**.
4. Run `setup()` once and authorize it. This creates `FoundItems` (14 sample items) and `Cases`, and resets the failed-attempt counters.
5. Run `testSearch()` and check the log for a match.
6. **Deploy → New deployment → Web app**, execute as **Me**, access **Anyone**. Copy the `/exec` URL.
7. After any code change: **Deploy → Manage deployments → ✏️ → New version → Deploy** (the URL stays the same).

Quick test:

```bash
curl -L -X POST "<EXEC_URL>?action=search&key=<SECRET>" \
  -H "Content-Type: application/json" \
  -d '{"item_type":"phone","color":"black","location":"gate B15"}'
```

### 2. Cal.com

1. Create an **event type** (not a one-off event): *Lost & Found Pickup*, 30 minutes, in person at Airport Guest Services, Level 1.
2. Set working hours under **Availability** (America/New_York).
3. Note the event type ID from the URL (`app.cal.com/event-types/<ID>`).
4. Create an API key under **Settings → Developer → API Keys**.

### 3. Retell AI

Create a **Chat Agent → Conversation Flow** and follow [`docs/RETELL_SETUP.md`](docs/RETELL_SETUP.md) for the global prompt, nodes, transitions, function schemas, post-chat extraction and webhook.

### 4. Demo page (GitHub Pages)

1. In Retell, **Publish** the agent and copy the agent ID.
2. Create a **public key** under **Keys**, allowed for `sujitha-rao.github.io`.
3. Put both values in the widget `<script>` tag in `index.html`.
4. In the repo, **Settings → Pages → Deploy from a branch → main / root**.

The public key is meant to be used in a web page. The Retell API key, Cal.com API key and backend `SECRET` should never be committed.

### Resetting the demo

Run `setup()` in Apps Script before a demo. It restores all items to `unclaimed`, clears the failed-attempt counters and resets the sample dates relative to today.

---

## Known limitations

- Sample data is hardcoded in `setup()`, and not every edge case is covered.
- Items that are successfully claimed stay unavailable until the data is reset.
- Google Sheets is fine for a prototype; a production version would need a proper database and a staff interface.
- Verification uses keyword matching, so unusual phrasings of a correct answer may be rejected.
- Each demo conversation uses a small amount of Retell credit.

## Future enhancements

- **Item photos** – store a photo with each found item and show it after the owner passes verification.
- **Report a found item** – let travelers or staff report something they found; the agent collects the details (type, color, brand, location, date and a verification question) and adds a row to `FoundItems`.
- **Match notifications** – email people with open cases when a newly reported item matches their description.

---

## Tech stack

Retell AI (conversation flow chat agent) · Google Apps Script · Google Sheets · Cal.com · GitHub Pages

Built by Sujitha Rao.
