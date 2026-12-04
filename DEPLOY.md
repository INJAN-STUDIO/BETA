## 8.3 - New soothing unlock effect, 'warp jump': stars drift out of the logo and slowly stream faster, the form melts away, a soft glow, then the chat settles in from just beyond the screen (about 3 seconds). It has its own soft sound (rising air and hum, a deep gentle swell, small sparkles) made live in the phone, so nothing extra downloads, and it follows the Sound setting. Reduced-motion phones skip it

## 8.2 - The loading screen stays until the chat, your theme and the first pictures are really ready (the chat used to open empty and fill in afterwards). The screen says 'Loading your chat…' then 'Almost ready…'; the Unlock button keeps saying what it is doing

## 8.1 - Camera direction for 3D stories: s.view('wide'|'medium'|'close'|'face'|'behind'|'side'|'low'|'top', seconds) frames any model correctly (distances scale with the model's size), moves smoothly, and follows the character when he moves. B.E.T.A. no longer picks raw camera numbers

## 8.0 - Beta3D.stage(): one call builds the whole 3D model scene (renderer, lights, shadows, ground, camera framing, drag/pinch controls, animation loop, animation buttons, debug line). B.E.T.A. no longer writes his own 3D scene around a model, which is what produced the blank previews

## 7.9 - 3D model fix: the preview's security rules now allow blob:/data: fetches, which GLTFLoader uses to read a model's textures (this was the 'Failed to fetch' error)

## 7.8 - 3D models now travel inside the preview page itself (nothing to download, so the locked box can't block it); the helper reads the model itself and gives a precise error for each failure (download, 404, unreadable file, setup)

## 7.7 - 3D previews with a model show a red error box on screen if the loader, the model or the page script fails, so problems can be seen and reported

## 7.6 - 3D model loader now comes from jsDelivr (the cdnjs address didn't exist) and the Beta3D helper fetches it itself if a preview forgot it; preview CSP allows cdn.jsdelivr.net scripts

## 7.5 - Model import now reports the real reason when a download fails (and logs it), so a failure can be diagnosed

## 7.4 - Real 3D models in previews: new import_model tool. The server downloads a free .glb from an approved site, shrinks its textures for phones, keeps it, and serves it at /api/glb/<id>.glb (the phone downloads one small cached file). Previews can load it with GLTFLoader and the built-in Beta3D helper (toon / cel shading, outlines, animations). No new settings needed. Models are kept in the server's temp folder, so a Render restart clears them (B.E.T.A. just imports again).

## 7.3 - Live voice stays in English (language lock), even button row (Interrupt / Hide / Mute / End; Show when hidden), Graphite is the default theme for new users, voice previews retry on 429 and are remembered, new sample sentence for the normal voice preview

## 7.2 - Live voice compact pill tidied (one clean row: orb, status, Open, Mute, End; the voice picker no longer leaks into it)

## 7.1 - Changing the live voice during a call takes effect straight away (reconnects with the new voice and the conversation so far)

## 7.0 - Live voice can search freely and DO things
New live tool `do_task`: the live voice hands a request to the normal B.E.T.A. (same pipeline as typing it: files, pictures, previews, memory...), results show in the chat
and he tells you what happened. Searching no longer needs "search for": he searches when he is unsure or the question is about current facts.
"Hide" collapses the live screen into a small pill so approval cards and results stay tappable; "Open" brings it back. Read-aloud is paused during a live call.

## 6.9 - Live voice picker is grouped Female / Male (Google's own gender list) and offers all 30 voices

## 6.8 - Live voice knows the text chat: the last ~16 turns of the conversation and the long-term memory facts go into its instructions

## 6.7 - Live voice hears better: mic captured at 16 kHz natively (no crude downsampling), browser noise-suppression/echo-cancel off (the mic is already muted while he talks), Nigerian-accent hint, shorter mute tail

## 6.6 - Live voice search is B.E.T.A.'s own tool (Serper, same key as the chat's web_search)
Google's built-in search tool is refused for free live voice ("exceeded your quota"), so live voice now declares a `web_search` function and the page
asks `/api/live/search` (uses SERPER_API_KEY). If Google refuses even that, live connects without search and shows why.

## 6.5 - Live search: tries two spellings of the Google Search tool, then none; shows Google's exact reason if it is refused

## 6.4 - Live prompt no longer says "no tools" (it contradicted the search tool); a notice shows if live had to start without search

## 6.3 - Live voice knows today's date, must rely on search results, and a 🔎 marks answers that really used web search

## 6.2 - Live token allows 4 starts (the app's retry after a rejected setup was using up a 1-use token)

## 6.1 - Live voice can search the web (only when asked); Termux "not running" chip is dim, not red
Live setup now includes Google Search; the prompt tells it to use it only on request. If Google rejects the tool, the app retries without it.

## 6.0 - Reply alerts on by default, lighter Groq requests
App (needs the 5.5+ APK): the first time it opens, it asks Android for notification permission and registers the phone, unless the person already
chose on/off in the menu (that choice is remembered and never overridden). Groq: the long "Previews / Voice-overs / Videos" prompt sections are left out
unless the message is about them, and the tool list now counts against Groq's 8,000 tokens/minute, so fewer "rate limit" failures.

## 5.6 - Live voice chat (experiment)
Menu > "Live voice chat (experiment)". Server makes a short-lived Google token (`/api/live/token`, counts as one message); the phone then
talks to Gemini Live directly. What was said is saved into the chat as text (`/api/live/save`). Model is `LIVE_MODEL` (default
`models/gemini-3.8-live`) - change it on Render if Google renames it. Web-only change: no new APK needed. Not yet tried against real Google.

# B.E.T.A. 5.5 - NEW APK NEEDED (once)

- The invite Share button now opens Android's normal share sheet (WhatsApp, Bluetooth, copy, SMS ...). That part is native, so run
  GitHub -> Actions -> "Build Android APK" -> Run workflow (it also starts by itself when android-extras/ changes) and install the new APK.
  Until then the button copies the full invite message instead.
Version number to look for: 5.5.

# B.E.T.A. 5.4 (server + web only, no new APK)

- **Log out everywhere** (menu, above Lock B.E.T.A.): logs every device out and keeps the account locked until the password is typed again. Lock B.E.T.A. still only logs out this phone.
- **Own key screen:** Save is now the big bottom button, Close moved up; Paste works in the Android app. New-style `AQ.` keys accepted.
- **Invite codes:** a Share button next to Copy (share sheet / WhatsApp).
- **Groq:** retired models (llama-3.3-70b, llama-3.1-8b, qwen3.6 ...) are dropped even if GROQ_MODELS on Render still lists them; the chain is gpt-oss-120b then gpt-oss-20b. If you set GROQ_MODELS / GROQ_EXTRA_MODELS on Render, update or delete them.
- **Notifications** now work for friend accounts too (the on/off item is in their menu; each account keeps its own phones).
- **Files:** attach PDF, Word .docx, .txt and .md (PDF text is read on the server; scanned PDFs go to Gemini). B.E.T.A. can also create .pdf files. Needs `pypdf` (added to requirements.txt).
- **Menu:** the "Models in order" line is gone. **System report** no longer starts by itself; Quick check and Full check can be started at any time.
Version number to look for: 5.4.

# B.E.T.A. 5.3 (server + web only, no new APK)

- Read-aloud and voice-overs now pause naturally at colons, semicolons, long dashes, line breaks and paragraphs.
- Pause / Resume button next to Listen on every reply, and an automatic pause button inside previews that play sound or animate.
- B.E.T.A. can make real voice-overs (Edge voices) for videos/previews, and 3D previews can load Three.js r128 from cdnjs.
Version number to look for: 5.3.

# B.E.T.A. 5.2 - deploy guide

NEW in 5.2:
1. **Share to B.E.T.A.** - in any app (Gallery, Chrome, Telegram, WhatsApp, screenshots...) tap Share and pick B.E.T.A.
   A shared picture (or up to 4), PDF or text is attached to the message box and B.E.T.A. WAITS - type your question and
   press send. Nothing is sent automatically. Big text becomes a file chip, same as Paste.
2. Server update that was never uploaded as its own release: alert log in /api/health and "away" delay (PUSH_AWAY_S=3),
   push tag removed so alerts no longer replace each other.

3. **Fix:** Download buttons (files B.E.T.A. makes, saved pictures) did nothing in the Android app because its web view had
   no download handler. Files now go to your phone's Downloads folder with a notification (needs the new APK).

Version number to look for: 5.2 (APP_VERSION is already bumped in app.py; /api/health should show "5.2").

## What to do for 5.2
1. Copy everything in this zip into the repo (same layout). New folder: `android-extras/` (the share code).
   Changed: app.py, fcm_push.py, system_report.py, static/app.js, build-apk.yml and .github/workflows/build-apk.yml.
2. Push. Render redeploys the server by itself.
3. **A NEW APK IS REQUIRED** (the share target is native Android code, a web refresh is not enough):
   GitHub -> Actions -> "Build Android APK" -> Run workflow -> download `beta-debug-apk`, install over the old app.
   The build now runs `android-extras/apply_share_target.py`, which adds the plugin and the Share entry to the manifest.
   Check the log of the step "Add the share-to-B.E.T.A. feature" says "Share filters added."
4. Test: take a screenshot -> Share -> B.E.T.A. -> the picture appears as a chip -> type a question -> send.

Limits: 4 attachments at once; pictures are shrunk to max 2048px; PDFs / text files up to 3 MB.

(Notes below are from 5.1 and still apply.)

# B.E.T.A. 5.1 - deploy guide

NEW in 5.1: soft sound effects (taps, send, reply arrives, errors, switches, menus opening and closing, copy, mic on/off,
new K-10 mail, theme change, press-and-hold menu). Menu -> "Sound effects" (on/off) and "Sound volume" (Low / Medium / High).
They are made by the phone itself, so there are no sound files. They stay silent while B.E.T.A. reads a reply aloud, while the
app is in the background, and when switched off. Nothing needs setting up on the server for this.

Everything from 5.0 is included in this zip (Firebase alerts, K-10 mail menu, tidier menu, 8 new themes, natural read-aloud).
If you have NOT deployed 5.0 yet, follow the steps below as written (the Firebase part is step 2). If you already deployed
5.0 and Firebase is set up, you only need steps 1, 3 and a hard refresh: just replace the files and push.

Version number to look for: 5.1 (APP_VERSION is already bumped in app.py).

What is new: reply alerts through Firebase (FCM) instead of ntfy, an alert + in-app notice for new K-10 mail, press-and-hold
on a mail message for Resend / Delete, a tidier menu, 8 new colour themes, the loading screen no longer explains the free
server, the Copy button no longer turns into Listen/Stop, and read-aloud now speaks like a person (no code, links, tables,
symbols). APP_VERSION is already 5.0 in app.py.

## 1. Put the files in the repo (same layout as this zip)
- app.py, system_report.py                    -> replace the old ones
- fcm_push.py, speech_text.py                 -> NEW, next to app.py
- static/app.js, style.css, themes.css, index.html -> replace the old ones in `static/`
- capacitor.config.json, android/AndroidManifest.xml -> for the Android app (see step 4)
gemini_status.py is unchanged.

## 2. Firebase (once, free) - needed for the Android app's alerts
1. console.firebase.google.com -> Add project (any name; turn Google Analytics off).
2. Project settings -> General -> Add app -> Android. Package name must be exactly:  com.beta.app
   Download `google-services.json` (keep it private).
3. Project settings -> Service accounts -> Generate new private key. This downloads a JSON file.
4. Render -> your service -> Environment -> add  FIREBASE_SERVICE_ACCOUNT  = the ENTIRE contents of that second JSON file.
   (If pasting multi-line text gives trouble, base64-encode the file and use FIREBASE_SERVICE_ACCOUNT_B64 instead.)
5. Make sure requirements.txt contains `cryptography` (pywebpush already installs it, so it is usually there).

## 3. Commit and push, then check it is live
git add app.py fcm_push.py speech_text.py system_report.py capacitor.config.json static/ android/
git commit -m "B.E.T.A. 5.1: sound effects (plus 5.0: FCM alerts, K-10 mail menu, tidier menu, more themes, natural read-aloud)" && git push
- https://beta-033v.onrender.com/api/health  -> "version":"5.1"
- https://beta-033v.onrender.com/static/app.js -> search: sfx   and   nativePush   and   attachLongPress   and   speakable
- https://beta-033v.onrender.com/static/themes.css -> search: v5.0 MORE THEMES
If a phone still looks old, open https://beta-033v.onrender.com/reset once.

## 4. Rebuild the Android app (alerts and camera live here)
The APK must contain Firebase and the push plugin. In your GitHub Actions workflow (.github/workflows/...), where it builds
the Capacitor app:
  a. Install the plugin next to your other Capacitor plugins:   npm install @capacitor/push-notifications
     (use the same major version as your @capacitor/core)
  b. After the Android project is created/synced and BEFORE the Gradle build, add the Firebase file:
       - name: Add Firebase config
         run: echo '${{ secrets.GOOGLE_SERVICES_JSON }}' > android/app/google-services.json
     and create a repository secret GOOGLE_SERVICES_JSON containing the whole google-services.json from step 2.
     (Capacitor's default Android project already applies the Google services plugin when that file exists.)
  c. Make sure the manifest lines in android/AndroidManifest.xml (camera, notifications, the Replies channel) end up in the
     built app's manifest - how that file reaches the build depends on your workflow.
  d. Run the workflow, install the new APK.
I have not seen your workflow file. If any of this does not fit, send me the file from .github/workflows/ and I will edit it.

## 5. Turn alerts on
Open the app -> Menu -> "Notify me when a reply is ready" -> allow notifications. A test alert arrives a couple of seconds
later. Menu -> System report shows "Reply alerts" with the state (and the reason if an alert ever fails).
New K-10 mail from ALPHA now sends the same kind of alert, and shows a notice and a dot on the menu button while the app is open.

## 6. Good to know
- FCM needs Google Play services on the phone. If the Honor 8X has them removed (de-Googled), the alerts cannot arrive in the
  app. In that case keep NTFY_TOPIC set on Render: ntfy still works quietly in the background as a fallback (it is only used
  when FCM could not deliver, so you never get both). It is no longer shown anywhere in the menu.
- To retire ntfy completely later: delete NTFY_TOPIC (and NTFY_SERVER / NTFY_TOKEN) on Render.
- Web page in a browser (not the app): reply alerts there still use browser Web Push if it is set up.
