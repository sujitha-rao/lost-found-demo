# Retell AI setup – Finn conversation flow

This is the configuration used for the Finn chat agent. Create it under **Agents → Create Agent → Chat Agent → Conversation Flow**.

Replace `<EXEC_URL>` with your Apps Script web app URL and `<SECRET>` with the value set in `Code.gs`.

![Finn conversation flow](images/retell-flow.png)

---

## 1. Global settings

**Model:** any low-cost chat model.
**Transition flexibility:** Rigid mode.
**Begin settings:** AI speaks first.

### Global prompt

```
You are "Finn", the Lost & Found Concierge for Atlanta Metro Airport.
Current time: {{current_time}}. Be warm, polite and brief (1–3 sentences), one question at a time.

Rules:
- Never reveal hidden item details or verification answers. Never hint at answers.
- Only describe a match using fields returned by tools.
- Convert relative dates ("yesterday") to YYYY-MM-DD before calling tools. Treat numeric dates as month/day/year.
- Never ask yes/no questions when you need information; ask for the information directly.
- Always capitalize the user's name.
- Never state a pickup time unless book_appointment_cal returned success in this chat.
- If the user needs the item for a flight within 2 hours, tell them to go to Airport Guest Services, Level 1 in person right away.
- Do not ask for passwords, card numbers or government ID numbers.
```

---

## 2. Functions

All custom functions: **POST**, timeout **15 s**.

| Name | URL | Args only | Response variables |
|---|---|---|---|
| `search_found_items` | `<EXEC_URL>?action=search&key=<SECRET>` | On | `match_count` = `$.match_count` |
| `verify_ownership` | `<EXEC_URL>?action=verify&key=<SECRET>` | On | `verify_status` = `$.status`, `claim_code` = `$.claim_code` |
| `log_case` | `<EXEC_URL>?action=log&key=<SECRET>` | **Off** (so the chat ID is saved for the webhook) | `case_id` = `$.case_id` |
| `check_availability_cal` | Built-in Cal.com tool | – | – |
| `book_appointment_cal` | Built-in Cal.com tool | – | – |

For both Cal.com tools, enter the Cal.com API key, the event type ID and the time zone `America/New_York`.

### `search_found_items`

Description: *Search unclaimed found items and return up to 3 fuzzy matches with public fields only.*

```json
{
  "type": "object",
  "properties": {
    "item_type": {
      "type": "string",
      "description": "The item category. Map the user's words to exactly one of: phone, bag, wallet, headphones, laptop, keys, clothing, eyewear, bottle, document, umbrella, watch, other. E.g. \"specs\" → eyewear, \"AirPods\" → headphones, \"rucksack\" → bag, \"driver's license\" → document. Put the user's original words in description."
    },
    "color":       { "type": "string" },
    "brand":       { "type": "string" },
    "location":    { "type": "string", "description": "Where the item was lost. Use \"unknown\" if the user doesn't know." },
    "date_lost":   { "type": "string", "description": "YYYY-MM-DD. Use \"unknown\" if the user doesn't know." },
    "description": { "type": "string", "description": "The user's own words and any distinctive details" }
  },
  "required": ["item_type"]
}
```

### `verify_ownership`

Description: *Check the user's answer to the item's verification question. Returns verified, retry or locked.*

```json
{
  "type": "object",
  "properties": {
    "item_id": { "type": "string" },
    "answer":  { "type": "string", "description": "The user's answer, verbatim" }
  },
  "required": ["item_id", "answer"]
}
```

### `log_case`

Description: *Log the final case outcome and return a case_id.*

```json
{
  "type": "object",
  "properties": {
    "user_name":       { "type": "string" },
    "email":           { "type": "string" },
    "item_summary":    { "type": "string", "description": "One line: color, type, where, when" },
    "matched_item_id": { "type": "string" },
    "match_score":     { "type": "number" },
    "verified":        { "type": "boolean" },
    "claim_code":      { "type": "string" },
    "pickup_time":     { "type": "string" },
    "outcome": {
      "type": "string",
      "enum": ["pickup_booked", "no_match", "verification_failed", "hold_walk_in", "declined", "abandoned", "handoff"]
    }
  },
  "required": ["item_summary", "outcome"]
}
```

---

## 3. Flow

```
Welcome → Intake → Extract → Search → Has Match ─┬─► Confirm Match → Ask Verification → Verify → Verify Result
                                                  │                                              │
                                                  └─► No Match → Log Case → Close → End          ├─ verified → Book Pickup → End
                                                                                                  ├─ retry    → Retry → Verify
                                                                                                  └─ locked   → Locked → Log Case → Close → End
Book Pickup ─ declines ─► Pickup Declined → End
Retry / Ask Verification ─ gives up ─► User Exit → End
Global node: Urgent
```

### Nodes

**Welcome** (Conversation, Static sentence)
```
Hi there, I'm Finn from Lost & Found 👋 I'm sorry you've misplaced something — let's get it back to you. First, what's your name?
```
Transition: *User shared their name* → Intake

**Intake** (Conversation, Prompt)
```
Greet the user warmly by their first name, then collect the details below.
Ask ONE question per message, in this order, skipping anything already known:
1. What the item is. If it is generic, ask one clarifying question:
   - "document" → passport, driver's license, ID card or boarding pass?
   - "bag" → backpack, purse, suitcase or laptop bag?
   - "clothing" → jacket, hat or scarf?
2. Color (skip if given).
3. Brand/model — skip if implied (iPhone = Apple, AirPods = Apple, Pixel = Google).
4. Ask directly where they last had it, e.g. "Where did you last have it — a gate, security, baggage claim, a restaurant?"
5. When they last had it.

Ask each question ONLY ONCE. If the user says "don't know", "don't remember" or similar, record it as "unknown", say "No problem," and move on. Never re-ask a question the user has answered or skipped.
```
Transition: *Item type is known, and location and date have each been asked once (answered or unknown)* → Extract

**Extract** (Extract dynamic variables)
`user_name`, `item_type`, `color`, `brand`, `location`, `date_lost`, `description` (use "unknown" for location and date when not known) → Search

**Search** (Function: `search_found_items`, speak during execution: "Let me check our found items…") → Has Match

**Has Match** (Logic split): `{{match_count}} > 0` → Confirm Match; else → No Match

**Confirm Match** (Conversation)
```
Phrase the top match naturally in one sentence using only fields from the tool result, e.g. "Good news — a blue passport was turned in at International Terminal F check-in on November 11. Could that be yours?" If not, offer the next match (max 3). Never reveal or guess descriptions or answers.
If the user asks for more details, say: "To protect the owner, I can't share more details, but if you think it's yours, I'll ask you a quick question to confirm."
```
Transitions: *User confirms a match* → Ask Verification · *None of the matches fit* → No Match

**Ask Verification** (Conversation)
```
Politely say you'd like to confirm ownership, then ask the confirmed item's verification_question exactly as written. Give no hints.
```
Transitions: *User answered* → Verify · *User no longer wants to continue* → User Exit

**Verify** (Function: `verify_ownership`) → Verify Result

**Verify Result** (Logic split): `verify_status == verified` → Book Pickup · `verify_status == retry` → Retry · else → Locked

**Retry** (Conversation)
```
Politely say the answer doesn't quite match our record and ask them to describe it differently.
```
Transitions: *User no longer wants to continue or says they don't need the item* → User Exit · *User answered* → Verify

**Book Pickup** (Conversation; functions: `check_availability_cal`, `book_appointment_cal`, `log_case`)
```
Tell the user their ownership is verified (say this only once), then follow these steps in order:
1. Ask for their email (and full name only if they gave just a first name).
2. Call check_availability_cal for the next 3 days (America/New_York). Offer up to 3 slots ONLY from the tool result.
3. When the user picks a slot, IMMEDIATELY call book_appointment_cal with that slot, their name and email.
4. If booking fails, apologize and offer another available slot.
5. After book_appointment_cal succeeds, call log_case (outcome "pickup_booked", item_id, claim_code, pickup_time, name, email, item_summary). Then send ONE final message with no questions:
   "You're all set, {first name}!
   📅 Pickup: {date} at {time}
   📍 Airport Guest Services, Level 1
   🔑 Claim code: {claim_code}
   🗂️ Case ID: {case_id}
   Please bring a photo ID. A confirmation email is on its way. Safe travels!"
```
Transitions: *log_case returned a case_id* → End · *User does not want to schedule a pickup now* → Pickup Declined

**Pickup Declined** (Conversation; function: `log_case`)
```
Acknowledge kindly. Ask which they prefer:
(a) We hold the item for 30 days — they can walk in to Airport Guest Services, Level 1 with their claim code and a photo ID, or
(b) They no longer want the item — staff will handle it per airport policy.
Call log_case with outcome "hold_walk_in" or "declined", plus item_id, claim_code, name, email and item_summary.
After log_case returns, give ONE final message: the case_id, and either the claim code with walk-in instructions or confirmation that staff will handle it. Thank the user by first name and say goodbye.
```
Transition: *log_case returned a case_id* → End

**User Exit** (Conversation; function: `log_case`)
```
Acknowledge politely without pressure: "No problem. If you change your mind, you can verify in person at Airport Guest Services, Level 1 with a photo ID." Call log_case with outcome "abandoned". After it returns, give the case_id, thank the user by first name and say goodbye.
```
Transition: *log_case returned a case_id* → End

**No Match** (Conversation)
```
Apologize that nothing matched. Collect their email and explain that the case stays open and staff will email them if the item turns up.
```
Transition: *Email collected* → Log Case (`outcome = no_match`)

**Locked** (Conversation)
```
"For security, a staff member needs to verify this item in person at Airport Guest Services, Level 1. Please bring a photo ID." Collect their email.
```
Transition: *Email collected* → Log Case (`outcome = verification_failed`)

**Log Case** (Function: `log_case`) → Close

**Close** (Conversation)
```
Give the case_id. If the user provided an email, say "We'll email you if your item turns up." End with a warm sign-off using the user's first name.
```
→ End

**Urgent** (Global node)
Condition: *User needs the item for a flight within 2 hours, or an urgent passport/ID.*
```
Please go to Airport Guest Services, Level 1 right now and show this chat.
```
→ Log Case (`outcome = handoff`)

---

## 4. Post-chat extraction

Built-in: Chat Summary, Chat Successful, User Sentiment. Custom fields (names must match exactly):

| Name | Type |
|---|---|
| `outcome` | Enum (same values as `log_case`) |
| `item_category` | Text |
| `user_frustrated` | Boolean |

## 5. Webhook

**Global settings → Webhook settings → Agent webhook URL:**

```
<EXEC_URL>?key=<SECRET>
```

The backend handles the `chat_analyzed` event and writes the summary, sentiment, success flag, frustration flag and category into the matching `Cases` row (matched by `session_id`). Analysis only runs after the chat reaches an **End** node.

## 6. Publish and embed

1. Click **Publish** after every change.
2. Create a public key under **Keys** for the site domain.
3. Add the widget script to the page:

```html
<script
  id="retell-widget"
  src="https://dashboard.retellai.com/retell-widget-v2.js"
  data-public-key="YOUR_RETELL_PUBLIC_KEY"
  data-agent-id="YOUR_RETELL_CHAT_AGENT_ID"
  data-title="Finn – Lost & Found"
  data-bot-name="Finn"
  data-fab-text="Lost something?"
></script>
```

## 7. Troubleshooting

| Symptom | Likely cause |
|---|---|
| Function returns `unauthorized` | `key` in the URL doesn't match `SECRET` |
| Logic split never matches | Response variables not mapped |
| Verification always returns `locked` | Old failed-attempt counters; run `setup()` or delete `fails_*` in Script Properties |
| Agent says a pickup is booked but nothing in Cal.com | Transition fired before `book_appointment_cal` ran; use the Book Pickup prompt above |
| Analysis columns stay empty | Chat didn't reach End, webhook URL missing `?key=`, or `log_case` has Args only on |
| Code change has no effect | Deploy a **new version** of the web app |
