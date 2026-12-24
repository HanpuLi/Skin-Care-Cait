# Architecture (v2)

The app is a static PWA made of native ES modules. There is no build step: `index.html` is a shell with mount points, and `js/app.js` is the only entry script. The previous single-file version is kept read-only in `legacy/` (as `.txt`, so Pages never serves it as a page); it is neither loaded nor cached.

```
index.html            shell: header, four tab panels, tab bar, sheet root
js/app.js             boot, routing (#/tonight | #/advisor | #/record | #/products), Firebase hookup, SW registration
js/clock.js           local dates; a day rolls over at 03:00
js/store.js           storage keys, the only localStorage read/write path, sync envelope, recovery copies
js/sync.js            Firestore sync, conflict and recovery UI, the one-window Web Lock
js/firebase-config.js public Firebase client configuration (not a credential; see SECURITY.md)
js/model/*.js         records: profile, products, journal, week (shower interval and shave habit), regimen, photos, world
js/engine/*.js        pure rules: gate, redline, ladder, rules, schedule, needs, score, assess, regimen
js/ai/*.js            advisor: HTTP client, context snapshot, applying advisor changes through the gate; push.js = reminders (Web Push)
js/ui/*.js            one module per screen plus shared sheets and shots.js (taking many photos); each exports id, title, render(app), mount(root, app)
css/tokens.css        paper-and-ink design tokens, light and dark
css/base.css          reset, layout, typography, tab bar, toast
css/components.css    buttons, chips, segmented controls, fields, switches, sheets, folds
css/screens/*.css     per-screen styles
sw.js                 offline cache, cache-first for one version at a time; its file list must match js/ and css/ exactly,
                      and CACHE_NAME must be bumped whenever any precached file changes (the page, js/, css/, fonts,
                      manifest, icons; engine-unit reads the list from sw.js and checks both)
```

## Layers and rules

1. **Nothing touches storage or the DOM at import time.** Every module only defines functions. `js/app.js` calls `startWithLock()` (`js/sync.js`), and only after the same-origin Web Lock `skincare-account-storage` is held does `boot()` open the store. A second window shows a notice and changes nothing. The lock name is the same as the previous version, so old and new windows also exclude each other.

2. **One storage path.** All persistent records go through `store.lg(key)` / `store.ls(key, value, origin)` from `createStore()`. Keys live in `K` (synced) and `LOCAL_KEYS` (device only). `CLOUD_KEYS` is the list of synced keys and must stay identical to the previous version; QA compares it with `legacy/`.

   `ls` takes an origin:
   - `'user'` (default): a person changed something. The envelope revision goes up and an upload is scheduled.
   - `'derived'`: a record that follows from what the person did (for example, marking yesterday's prescribed step as used in minimal mode). The revision goes up.
   - `'system'`: startup maintenance (migrations, a regenerated routine, today's plan). Written locally only, never uploaded on its own, so it cannot overwrite an account from another device.

3. **The engine is pure.** `js/model/world.js` `buildWorld(store, {today})` reads every key once into a plain object `W`; every function in `js/engine/` takes `W` and returns data. Results are memoised per `W` (a `WeakMap`), and hypotheticals use `derive(W, patch)` instead of mutating globals. `buildWorld` is also the single place where minimal-mode history is absorbed (`absorbPrescribedHistory`), before anything reads the journal.

4. **One safety gate.** `engine/gate.js` `safetyGate(W)` decides what tonight may contain (acid cap, strong actives, retinol, oils, masks), and `gateBlocks(product, gate, W)` explains why a product is blocked. It also honours the starting state given during setup: "redness or stinging now" stops acids, masks and retinol for the first three nights after setup; "seeing a doctor / on medication" keeps tonight to cleansing, moisturiser, repair and eye cream until the person turns it off in settings (only when the v2 setup or settings wrote it, recorded as `careAt`; a value left by the v1 setup does not tighten the plan, so both versions keep computing the same night). The offline schedule (`engine/schedule.js`), the advisor's tonight changes, routine changes and whole plans (`ai/apply.js`) all pass through the same two functions. `engine/redline.js` decides when to suggest seeing a clinician. It counts only the status tags a person logged, not face-map spots or photo analysis results.

5. **Advisor changes apply directly and can be undone.** `ai/apply.js` validates each change against the gate, applies what passes, explains what was blocked, and stores enough to undo. Routine changes become a new routine version (`model/regimen.js`); undo is itself a version. The local-change notice (`shopLocalChange`) is fired only from these local entry points (apply / undo / restore and the `local*` shelf changes), never from sync, startup maintenance or automatic routine regeneration. QA checks this statically and by counting calls. It has two listeners, registered in `js/app.js`: the "should I buy something" runner (`ui/products.js` `ensureShopRunner`) and tonight's re-plan (`ui/tonight.js` `localChange`). Both debounce and skip the call when their signature has not changed.

6. **Startup failures stay visible.** `index.html` has a small classic-script watchdog: if the module graph never starts (a file failed to load or link), it shows "this version did not load completely" with a reload button after 8 seconds (1.5 seconds after a load error). `startWithLock` marks `<html data-boot="locking">` as soon as the modules run, and an exception inside `boot()` is caught there (the lock stays held and a "startup error, reload" sheet is shown) instead of escaping into the Web Lock callback. A screen whose `render`/`mount` throws shows a per-screen error card; the other screens keep working.

7. **Account switches reset screen state.** Each screen module may export `resetForUser()`; `js/app.js` calls them from the sync hook `clearLocalExtras` together with the advisor's local cache. Advisor requests remember `store.state.owner` before they start and drop the result if the account changed while waiting.

8. **Screens render from `W`.** A screen module gets `app` (`store`, `sync`, `ai`, `photos`, `today`, `world()`, `show`, `renderAll`, `signIn`, `signOut`). It builds its HTML in `render(app)` and binds events in `mount(root, app)`. It writes through model functions, then calls `app.renderAll()`. No inline event handlers and no globals on `window`.

## Automatic advisor requests

Nothing is sent to the advisor automatically (tonight's plan, feedback after logging, the first routine after setup, the weekly review, the "should I buy something" runner) until this account has seen the "what the advisor sees" notice on this device (`sk_aiprivacy1`, `ui/advisor.js` `dataNoticeSeen` / `openDataNotice`). Until then tonight uses the offline schedule and offers a "take a look first" link. Requests have time limits (`ai/client.js`); a streamed answer that ends without its `done` event is marked partial and is not stored as a complete answer.

## Tonight written by the advisor

`ui/tonight.js` asks the advisor (`/api/tonight`) for tonight's steps and runs the answer through `gateTonightPlan` before showing it. If the advisor is unavailable (offline, not invited, signed out, quota, error) the page uses the offline schedule from `engine/schedule.js` and says so.

- Cache: device-only key `sk_ai_tonight1` = `{uid, date, sig, data | err, quota, down, at, model, why}`. It is in `LOCAL_KEYS`, not in `CLOUD_KEYS`, so each device keeps its own copy and nothing is synced.
- `sig` = `date | shower | shave | minimal mode | routine version id | shelfSignature`. The first four parts are the premise of the advisor's answer. If only the last two change (a new routine version or a shelf change), the cached answer is gated again against the current state and kept, with a note and a "let the advisor re-plan" button. If the premise changes, the page falls back to the offline schedule until the advisor is asked again.
- When it calls: once on a new day, only while the page is visible (`document.hidden` is false); after a local change (this page's shave buttons, the shower block, "let the advisor re-plan", or `app.tonightChanged(why)` / the local-change notice from other screens), debounced, and only if `sig` changed; never because of a synced change or an automatic routine regeneration; never after tonight is marked done.
- Steps the person already ticked, and steps already logged today, are facts: the gate does not move them into "not tonight".
- In minimal mode the advisor's active steps are aligned with today's plan (`sk_planday1`), because tomorrow's presumed history follows that plan: actives outside the plan are not shown, and planned actives the advisor left out stay as steps with the advisor's reason, so only her "not done tonight" marks them as skipped.
- What tonight's page shows is computed in one place, `ai/apply.js` `shownTonight(W, aiData)` (tonight changes → gate → ticked steps put back → minimal-mode alignment → "something on the whole face" check, which adds a moisturiser if the advisor left none, or raises the safety notice). The chat and feedback context, `change_tonight` validation and the "next seven nights" cell for today all use the same function (`app.shownTonight()`), so the advisor talks about, and changes, the list she is looking at. Safety notices are recomputed for the shown steps (`engine/schedule.js` `stepWarnings`).
- If she has already ticked steps when a new advisor version arrives (late, or re-planned), the page keeps the list she is following and offers "swap in".

Other device-only keys added in v2: `sk_aiprivacy1` (`{uid, at}`: the data notice shown the first time this account opens the advisor screen on this device; same format as v1) and the photo-analysis switch, which is a profile field (`photoAnalysis`, synced): unset means on only for the owner account, other accounts must turn it on themselves.

## Tonight: per-step actions

`ui/tonight-step.js` (opened from the "adjust" button at the right of every product step on `ui/tonight.js`; the row itself is still the tick checkbox) changes one step, only through existing paths:

- **Step sheet.** How to use / why, "not tonight", "swap for one on the shelf", "let the advisor pick" (`/api/swap`, reason used_up / uncomfortable / dont_want plus an optional line), "ask the advisor" (prefills the chat, never sends). Every change is written to the same tonight revision line as the advisor's (`sk_tnai1`, `ai/apply.js` `applyTonight`), so undo / redo are one mechanism. Her own changes carry `by: 'user'` on the op: the revision bar says "你改了今晚" (neutral rule, not the advisor's `--rev`), `withOverride` / the offline schedule word the reasons as "你". An advisor pick is the advisor's change (no `by`).
- **The gate is not duplicated.** Candidates (same role, on the shelf, usable at night) must pass `validateTonight` (the check the advisor's tonight changes use) and then `shownTonight` is run on a derived world with the hypothetical op (`derive(W, {tnai})`), so the whole pipeline (override, `gateTonightPlan`, kept ticks, minimal-mode alignment, moisturiser cover) decides whether the product really gets a step. After a change is applied the shown plan is checked once more and the change is undone on the spot if it did not take. Ticked steps and a finished night cannot be edited. With the medical red line on there is no acid step and no acid candidate.
- "Let the advisor pick" and "ask the advisor" are hidden when `app.ai.access() !== 'on'` (signed out, not invited); "not tonight" and the shelf swap work offline. The first request asks for the "what the advisor sees" notice like every other request.
- The "ask one thing" panel (`/api/quick`) was removed from tonight's page in 2.3.0: the advisor tab is the conversation. The client endpoint stays.

## Shower: every N days

Showers are scheduled by interval, not by weekday (2.3.0). Everything lives in the synced profile (`sk_profile1`), so there is no new cloud key: `showerEvery` (1..7, every N days), `showerSince` (the interval applies from this date; earlier days still read `sk_wk1` / `sk_preset1`), `showerMarks` (`{date: true|false}`, explicit "showered / skipped", highest priority, trimmed after 90 days). `model/week.js` `showerDay(w, date)` simulates day by day from `showerSince` (pure, deterministic, cached per world object); a scheduled night counts as showered unless marked otherwise. Changing the interval freezes the last 30 days into marks first, so history does not move. `migrateShowerInterval` runs in startup maintenance as `'system'` and only while `showerEvery` is unset (weekly n showers → every round(7/n) days, starting tomorrow; with an empty weekly habit it uses the density of shower days tapped in `sk_wk1` over the last 3 and next 2 weeks; `showerFrom` keeps the old weekly count so the UI can say the interval was converted). Because a `'system'` write is not pushed, every cloud snapshot overwrites the profile with the unmigrated copy until some pushed write happens, and maintenance migrates again; the first `showerSince` is therefore kept in the device-only key `sk_shmig1` (`{uid, since}`) and reused, so it does not move one day later on every open. Shaving keeps the weekly habit.

The only UI is `ui/shower.js`: a short block on tonight's page (`showerCardHtml` / `bindShowerCard`) and the page `#/tonight/shower` (interval stepper and a four-week calendar). A change that affects tonight writes `sk_tn1` and calls `app.tonightChanged(why)`. `engine/schedule.js` `tonight()` takes tonight's shower from the schedule (marks included) once an interval is set.

## Reminders (Web Push)

`js/ai/push.js` subscribes this device and uploads a few facts to the advisor service (`/api/push`, `/api/push/sub`, `/api/push/unsub`, `/api/push/prefs`, `/api/push/test`, `/api/state`); the service's `push.py tick` decides every 30 minutes and sends at most one notification per person per run. Off by default.

- Settings live in the profile as `profile.push = {on, qs, qe, max, at}` (synced with the account; no new cloud key; `skinSignature` ignores it). Quiet hours default to 23:00–08:00, at most 1 a day.
- Facts (`pushFacts(W, {plan, photoOn, shop, uid})`, pure, unit-tested in engine-unit): `today, mode, done, night` (the tonight page's night type), `key` (one product name, omitted while the medical notice or care state is on), `times` (last 14 "done tonight" clock times), `photo, lastPhoto, redline, redStart, shopNow` (short ids of "needed now" items). Nothing else: no context snapshot, no HRT, no skin tags, no notes. Uploaded only while on and signed in with the advisor enabled, when the facts' signature changes (checked from `renderAll` and the once-a-minute day check), and once when the app opens.
- What the service sends: tonight's plan at her usual time (median of the last 14 "done tonight" times, at least 3, otherwise 21:30; not sent in full mode once done; in minimal mode it only says what is planned); a photo nudge and new "needed now" shopping items are folded into that message; the medical notice once per 7 days with fixed neutral text. Lock-screen text never names a condition, medication or HRT.
- Notification clicks: `sw.js` posts `{type: 'sk-open', tab}` to an open window (the app calls `show(tab)`) or opens `./index.html#/<tab>`.
- iPhone needs the app added to the home screen (iOS 16.4+); the settings section says so.

## Shell

The design target is a real phone screen (390 × 844). The page header (date and seal) is `position: sticky` at the top, the content scrolls under it with the document's own scrolling, and the tab bar is fixed at the bottom. There is no separate overflow container, so iOS keeps its native behaviours (tap the status bar to scroll up, Safari's toolbar collapsing, the keyboard pushing inputs into view). Because the four tabs share the document scroll, `show(id)` remembers each tab's scroll position and restores it (a tab not visited yet starts at the top).

The Firebase SDK is not loaded by `index.html`; `js/app.js` inserts the three compat scripts after the first screen is drawn (the service worker caches them). If they cannot load, the app keeps working on local data and says that the sign-in service could not load, rather than "not signed in".

## Data flow

```
user action ─▶ model fn ─▶ store.ls(..., 'user') ─▶ envelope rev+1 ─▶ sync.schedulePush ─▶ Firestore transaction
                                                    │
cloud snapshot ─▶ sync.onCloudSnapshot ─▶ store (applyingCloud) ─▶ hooks.reloadFromStore / renderAll
                                                    │
render ─▶ buildWorld(store) ─▶ engine(W) ─▶ ui/*.js
```

Startup: lock, open envelope, migrate older keys, seed profile, then `'system'` maintenance (habit sources, shelf migrations, status cleanup, new-day tonight state, routine, today's plan), then render, then Firebase and the service worker.

## Data compatibility

- Same keys, same value shapes, same sync envelope (`sk_sync_v1:<uid>`), same recovery copies (up to four per account on a device) and same Firestore document layout as the previous version. A device running the old version and one running v2 can share an account.
- The routine fingerprint (`REGIMEN_ENGINE = 'e4'`, `skinSignature`, `shelfSignature`) is unchanged, so the two versions do not keep regenerating each other's routine.
- New optional fields: journal `skipped` (steps a person marked as not done), `spots` (face-map zones), `photoAssess` (cleaned photo analysis result); tonight-change undo records may carry `noteAdded`. Older readers ignore them.
- Photos of the same day beyond the first per angle are stored as `front2`, `left2` ... and close-ups as `near`, `near2` ... (`model/photos.js` `add`, which never overwrites). `front` stays the one compared with next time.
- Photos (IndexedDB, device only) are keyed by the envelope owner (`store.state.owner`), the same owner as the records, not by the currently signed-in Firebase user; photos saved under `local__` before sign-in move to the account when it claims the local records.
- Engine change on purpose (not in v1): on a shave night the advisor's "add a clay mask" is refused and a mask is dropped from that night's slot, like acid and retinol. It only affects nights where a mask would otherwise be placed next to shaving.

## Advisor service

`js/ai/client.js` talks to the advisor service with the signed-in user's Firebase ID token. Endpoints used: chat (streaming), quick, plan, review, note, feedback, swap, vision, tonight, assess, shop, memory. `js/ai/context.js` builds the snapshot sent with a request: profile (including `showerEvery`), products, recent logs (with spots and photo results), acid history (this week's acid nights and recent dates), the next seven nights' shower/shave schedule, low and emptied products, and the offline ladder and gate. Fields that only apply to some users are included only when that user has turned them on.

### Many photos at once (2.6.0)

Adding products and the face photo analysis both take up to `MAX_SHOTS` = 10 photos per request (`js/ui/shots.js`; the service has the same limit). iOS hands back one photo per system-camera call, so both screens let her keep shooting ("one more") next to a multi-select from the photo library. Each photo is re-encoded to at most 1280 px and 1,000,000 characters of data URL, so ten photos plus the previous front photo (about 11 MB) fit the service's 16 MB body limit. Photos over the limit or unreadable ones are reported, never dropped silently. Requests get 10 extra seconds per extra photo.

- **Products** (`ui/products.js` `openScan` / `runScan`): `/api/vision {context, images, mode: 'read_label'}` → `{products[{name, role, traits[], photos[1-based], note}], unused[], note}`. One product may have several photos and one request may hold several products; the service merges photos of the same product. Each product is shown and saved only after she confirms it; "save all" writes one routine version, not one per product. A shelf product matched without readable ingredients is left untouched. Unsent and failed photos stay in memory (`scan`), never on disk, until they are recognised, discarded, or the account changes.
- **Face** (`ui/capture.js`): `/api/assess {context, images, labels[正脸|左脸|右脸|近照], previous?, previous_date?, previous_image?}`. At least one front photo is required. Only the first front photo is compared with the previous one; close-ups do not count as "worse". Unanalysed photos are kept in `DRAFT` (memory) and offered again when the screen is reopened.

The "should I buy something" answer (`/api/shop`, rendered by `ui/products.js`) is a ranking: which category to buy still follows the routine's gaps and the safety gate, but within a category the advisor ranks 3 to 5 models it has checked (UK, online and offline, no budget or brand limit, judged only on how good the product is for this face), first is best, with one `basis` line per item. The request may take a few minutes (up to 14 web searches), so the client allows it 240 seconds.

## Tests

```sh
npm run test:sync      # sync envelope and lock, no browser (imports js/store.js + js/sync.js)
npm run test:engine    # gate, redline, ladder, schedule, needs, routine versions, advisor apply/context, file table
node t/shower-unit.mjs # shower interval: simulation, marks, interval changes, migration, tonight mirror (no browser)
npm run test:rules     # Firestore security rules and round trip, needs Java for the emulator
node t/run.mjs         # everything that runs on this machine, one after another (needs Google Chrome; about 10 to 15 minutes)
```

`t/run.mjs` runs the two unit suites, the migrated whole-page scenarios `t/s-*.mjs`, and these headless Chrome suites as separate processes:

```sh
node t/v2-boot.mjs        # shell loads, four tabs switch, deep links, lock, dark mode, 0 console errors
node t/v2-a-tonight.mjs   # tonight: advisor-written plan, cache and gate, offline fallback, minimal mode, safety notices
node t/v2-a-record.mjs    # record: quick note, skin sheet, face map, advisor feedback, HRT
node t/v2-a-capture.mjs   # photo analysis: per-account switch, camera fallbacks, many photos, failures keep photos, confirm before writing
node t/v2-b-advisor.mjs   # advisor: chat, revision lines, routine versions, next seven nights (#/advisor/week), guide
node t/v2-b-products.mjs  # shelf, run out / bought again / running low, add, photographing products (many at once), "should I buy something"
node t/v2-b-settings.mjs  # settings: mode, habits, photo consent, owner options, backup and data notes
node t/v2-b-oobe.mjs      # new-user setup and the one-time "what changed" note
node t/v1-parity.mjs      # the previous version and v2 compute the same tonight, schedule, routine and plan on the same data
```

All of them use fake advisor and Firebase stand-ins inside the page; nothing calls the real advisor service.

`t/v1-parity.mjs` guards the transition period, when one account may be open in both versions. Both versions write the routine and today's plan as `'system'` records only when they change, so any difference in what they compute would make them overwrite each other. If the engine is changed on purpose, document it here and bump `REGIMEN_ENGINE`.

`t/s-*.mjs` were whole-page tests written against the previous single file. They now run against v2: they wait for `<html data-boot="ok">`, read records from the account's envelope in `localStorage` instead of globals, and click the real DOM. Assertions about rules moved into `t/engine-unit.mjs`; assertions that the v2 suites already cover point to them in each file's header; the few that no longer apply (for example the step timer, which the v2 design does not have) are listed with the reason at the top of `t/run.mjs`.

## Where new UI goes

- A screen: `js/ui/<screen>.js` and `css/screens/<screen>.css`. Add the files to `sw.js` (QA fails otherwise).
- Shared sheets, alerts and toasts: `js/ui/sheets.js`.
- Rules: `js/engine/`. If a screen needs a new decision, add a pure function there with a unit test, not logic in the screen.
- Text shown to people is Chinese; source has no emoji.
