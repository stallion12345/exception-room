# Exception Room

**An early-warning system for produce losses, built on Jira.**

Staff at a cooperative, aggregator or farm report small problems on produce lots: "bags feel warm", "the truck is six hours late", "the buyer rejected two crates". On their own these are ordinary. Exception Room stays **quiet** until reports about one lot agree with each other, then opens an **incident**, says **why** in plain words, shows the size of the lot, the estimated shelf life left, an owner and an escalation timer, lists a short general handling checklist, and (if you choose a Jira project) creates a **Jira issue** for it. It **helps teams act in time on corroborated warnings**.

Built for Codegeist 2026. It is a Forge app (UI Kit, Jira global page) that uses Forge storage, the Jira REST API and a Forge scheduled trigger. It makes no calls outside Atlassian.

> **All data in this app is synthetic demo data.** It is **decision support, not prediction**: it surfaces what people observed, it does not measure the produce or predict spoilage, and it does not claim to prevent any loss. The thresholds and shelf-life figures are **illustrative defaults, not field-calibrated**, and shelf life is always an **estimate**. See [Known limits](#known-limits).

---

## What you need

- A **Jira Cloud site** where you are a **site admin**. Atlassian only lets site admins install an app from a link.
- That is all. Confluence and Rovo are not needed.
- For the Jira-issue part (recommended): a Jira project on the site. Forge demo sites already come with seeded data.

## 1. Install

1. Open the installation link in your browser: **`<PASTE THE INSTALLATION LINK HERE>`**
2. On the installation screen, choose your Jira site and **Jira**, then install. The screen lists the permissions the app asks for: it stores its own data, and reads and writes Jira work (so it can create and update the issues for incidents).
3. In Jira, open the **Apps** menu in the top navigation and choose **Exception Room**. (On a development install the name carries a "(DEVELOPMENT)" suffix; a production install does not.)

If you cannot find it: confirm the install finished, refresh the page (Ctrl+Shift+R), and check you installed it on **Jira** (not Confluence).

## 2. Five-step guided test (about 5 minutes)

**Step 1. Set up Jira (recommended, 1 minute).**
Without this the app still works and shows every incident on its dashboard. With it, every incident also becomes a real Jira issue, which Step 5 shows.
1. On the first screen press **Open Jira settings** (in the blue "Recommended: get a Jira issue for every incident" message) and choose a project. The first project in your site is already selected; pick another one if you prefer.
2. Press **Verify Jira access**. The app does one harmless read of that project, and checks that its duplicate protection works. If it fails, the message tells you what to change (usually: give the Exception Room app access to the project in Jira's project settings, or choose another project).
3. Press **Save Jira settings**, then **Back to dashboard**.
4. Press **Reload demo data** (or **Load demo data** if the first screen is still empty), so that the incidents it creates get Jira issues.

The app discovers a standard issue type in the project itself (it prefers "Task"), so no other setup is needed. If Jira asks you to allow the app to act on your behalf, allow it.

**Step 2. Read the alerts and the silence.**
The demo data is seven made-up produce lots with made-up people and reports, timed relative to the moment you load it. (It is not created at install time, because shelf life is measured in days and you may test weeks after installing.) You should see a summary row: **3 need attention**, **1700 kg under active incidents**, **4 quiet**.
- Under **Needs attention** you should see lots **L1, L4 and L7**. Each card shows a plain-language reason, **N kg in this lot**, the estimated shelf life ("est. 68 h of shelf life left"), the owner and escalation time, the Jira issue key (if you did Step 1), and a **Suggested next steps** checklist of three general handling steps, labelled "General handling checklist, not agronomic advice. Confirm with your extension officer." Example reason for L1: "3 'heat' reports from 2 observers in 24 h; est. 68 h of shelf life left, so 3 are enough to act."
- The kilograms are the size of the lots that open incidents cover. They are not a measurement of exposure and not a confirmed loss.
- Under **Quiet lots** you should see L2, L3, L5 and L6, each with a **Quiet because** sentence and a **Shelf life (est.)** column. Silence is the point: L3 has three reports but about three different problems, and L5's reports are older than 24 hours.

**Step 3. L2 stays quiet, then flips with a second observer.**
- L2 has three "delay" reports, but all from the same observer. The app waits for a second one.
- In **Add a report**, on the **Storage or transport problem** tab, choose **Lot L2**, **Problem: Delay**, **Observed by: Amina**, and press **Add storage or transport report**.
- L2 moves up to **Needs attention**. (Try the same with the name "Musa" instead: it stays quiet, because Musa is already the observer. Pressing the button twice quickly does not count as two reports.)

**Step 4. The provenance pair: L6 vs L7.**
- L6 and L7 are the same produce with the same two **damage** reports. L7 is an alert and L6 is quiet. The difference is the plot each came from: plot **P1** has three earlier field reports of pest damage from two observers. In the app's pairing table pest damage is a plausible amplifier of damage problems, so L7's damage bar is one report lower. L7's reason ends with "Upstream: ... are a plausible amplifier of 'damage' problems, so one fewer report was needed. This is a hypothesis, not a prediction." That names the pair, and the **Plots and field evidence** table shows P1 as **Flagged**.
- Move L6 by adding a **Damage** report observed by Amina: that is three damage reports from three observers, enough without any field history.
- Or flag P2 yourself. Open the **Field problem (before harvest)** tab and choose **Plot: P2**, **Problem: Pest damage**, **When it was seen: 5 days ago**, **Observed by: Amina**, and press **Add field report**. P2 then has 2 pest damage reports from 2 observers before L6's harvest, becomes **Flagged**, and L6 moves up to **Needs attention** with the same "Upstream" sentence.
- Three things to know. First, a field report only counts if it was seen in the 7 days **before** the lot was harvested. L6 was harvested about 4 days ago, so "Today" or "4 days ago" is recorded but changes nothing. Second, a flagged plot lowers the bar only for the storage problems it is paired with: flag P2 for **Wet harvest** and the plot shows **Flagged** but L6 stays quiet, because wet harvest is paired with moisture, not damage. Third, a **Heat** report on L6 does not help either: pest damage is not paired with heat. That is the rule working, not a bug.

**Step 5. Acknowledge an incident and see the Jira issue.**
- On the L1 card press **Acknowledge L1**. Its note changes to "Acknowledged by Regional agronomist" and it will not be escalated.
- If you did Step 1, L1 shows a Jira issue key such as "Jira issue EX-12". Open that issue in Jira: it has the reason, the lot quantity, the owner, the escalate-by time, the same labelled handling checklist, and now a comment saying it was acknowledged.
- Press **Resolve L7**. The L7 issue gets a comment, and is moved to a Done status if the project's workflow has a simple one. Otherwise only the comment is added.
- If you skipped Step 1, you still see the acknowledgement on the dashboard. Do Step 1 now, and issues are created for the incidents that are open.

**Optional, if you can wait.** An incident that nobody acknowledges is escalated automatically by a scheduled check that runs once an hour, even when nobody has the page open. L4 has the least time left, so it escalates first: its timer is about 1.2 hours, and the hourly check then picks it up, so allow up to about 2 hours. The card then says "Escalated to Program manager" and its Jira issue gets a comment. (If you open the page after the timer has passed, the same check runs immediately and you see it at once.)

## If something looks empty or wrong

| What you see | What it means and what to do |
|---|---|
| "No produce lots to watch yet" | The demo data is not loaded. Press **Load demo data**. |
| Everything is quiet, or alerts are missing | Demo reports are timed from the moment you loaded them, and they age out after 24 hours (and a lot's estimated shelf life is only days). Press **Reload demo data**. |
| No Jira issue keys, and a blue "Recommended: get a Jira issue for every incident" message | Jira settings are not saved yet. Follow Step 1. |
| A "Jira problem: ..." line on a card | Jira refused or failed something. The line says what to do (usually project access). The incident is kept and the app retries by itself on the next page load or scheduled check. |
| "No Jira projects to choose from" | Your account cannot see any project. Create one in Jira, then reopen Jira settings. |
| A message "That did not work" after adding a report | The form was incomplete or too long. The message says which field. |
| "The dashboard could not load" | Usually temporary. Press the button to try again. |
| The app is not in the Apps menu | The install may not have finished, or it was installed in Confluence. Install it on Jira and refresh the page. |

## Known limits

- **Synthetic data only.** Every lot, name and report in the demo is made up. Apart from the demo data, the app only reads your Jira project list, the chosen project's issue types and workflow transitions, and the issues it creates itself.
- **This is decision support from human observations, not measurement or prediction.** The app points at lots where reports from different people agree. It does not predict spoilage or loss, it does not prevent losses, a quiet lot is not a guarantee, and it never says what is wrong with the produce.
- **Quantities are covered by incidents, not confirmed loss.** The kilograms are the size of the lots under open incidents. They are not a measurement of exposure.
- **Shelf life is an estimate.** The shelf-life figures (tomato 168 h, leafy greens 72 h, dry maize 4,320 h) are illustrative defaults, not field-calibrated, and the app always shows them as estimates ("est.").
- **The upstream-to-storage table is a hypothesis for a small set of pairs, defined by me, not validated.** Pest damage and rough handling are paired with damage and rejection; wet harvest with moisture; possible disease signs with damage, moisture and rejection; late harvest with nothing.
- **Defaults, not calibrated numbers.** The 24-hour report window, the 4/3/2 reports needed at 60% and 25% shelf life left, the 7-day field window and "one report fewer" for paired field problems are defaults that live in the code. They are not field-calibrated and not yet adjustable in the app.
- **"Suggested next steps" is a general handling checklist, not agronomic advice.** It only lists handling actions, three per problem, and its wording is a draft. It has no chemicals, doses, treatments or diagnoses. Anything agronomic is a question for an agronomist or extension officer.
- **Observer names are typed text.** The app ignores case and extra spaces, so "Amina" and "amina " are the same person, but one person can type two different names and the app cannot tell.
- **Field reports** carry a self-reported "seen" time (up to 7 days back). They flag a corroborated problem on a plot and raise vigilance. They do not name a disease, say what to do, or predict spoilage.
- **Alerts come from fixed rules.** Whether an alert fires is decided by deterministic code, never by AI.
- **Escalation is a state change plus a Jira comment; nothing is sent to anyone.** There is no email, SMS or chat message. (Jira may notify people who watch an issue, under your own Jira notification settings.)
- **Escalation can be up to about an hour late.** The scheduled re-check runs once an hour (Forge's `hour` interval). A dashboard load also re-checks.
- **Storage is one shared record** with last-write-wins and a cap of 300 reports. Two people clicking at the same instant can lose one update. Duplicate Jira issues are guarded against separately with a claim that fails if it already exists.
- **No separate admin check.** Anyone who can open the app can use all of its buttons, including clearing the demo data and choosing the Jira project.
- **Reloading the demo data creates new Jira issues** for the new incidents. Issues from earlier loads stay in your project; delete them in Jira if you want a tidy list.
- **Jira results depend on your project.** If a project requires extra fields for new issues, or the app has no access, issue creation fails with a plain explanation. The dashboard keeps working.
- This is a demonstration of an idea, not measured accuracy.

## Roadmap, not built

- Severity and duration on reports.
- Evidence photos and measurements.
- Temperature and humidity inputs.
- Separating evidence confidence, deterioration risk and urgency.
- A verification request for a single credible critical report.
- Recorded interventions and outcomes.
- Crop- and variety-specific shelf-life estimates.
- Agronomist-reviewed response guidance.

## What it uses

Forge UI Kit (Jira global page), Forge key-value storage, the Jira Cloud REST API (create issue, comment, transition, search projects), and a Forge scheduled trigger. Permissions requested: `storage:app`, `read:jira-work`, `write:jira-work`. No external services, API keys or secrets.

## For developers

```
npm install
node src/domain/run-all-tests.mjs   # all local suites, no network needed
forge lint
forge deploy -e production
```
The decision logic lives in plain JavaScript under `src/domain/` and is tested with `node` only. See `docs/spec.md` for the exact rules and `docs/submission-checklist.md` for the release checklist.
