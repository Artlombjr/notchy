# Notchy

Notchy is a small black "notch" at the top-center of your screen, like the Dynamic Island on a Mac.
It shows the time, the music that is playing, a focus timer and how hard your computer is working.
Move the mouse onto it and it grows into a full panel.

## How to start

Project path: `C:\Users\artur\Projects\Notchy` (moved off OneDrive).

1. Open this folder.
2. Double-click **Start Notchy.vbs**.
3. A small black pill appears at the top of your screen (no window, no black console box).

If nothing happens, see "Troubleshooting" below.

## What each part does

**The small pill (normal state)**
- Left: the clock.
- Right: a timer if the Pomodoro is running, otherwise a music equalizer if something is playing, otherwise a calendar
  countdown like `in 12 min · Design review` when an event starts within 15 minutes, otherwise your battery.
- A small yellow dot under the pill means "look at this": your memory (RAM) is almost full, or your battery is low.

**Hover to open the panel**
- **Now playing**: song title, artist and cover art, with previous / play-pause / next buttons.
- **Focus (Pomodoro)**: 25 minutes of focus, 5 minute break, and a 15 minute break after every 4 focus rounds.
  Buttons: Start / Pause, Reset, Skip. The next phase starts by itself and a soft chime plays.
  Click the little gear to change the minutes. The circles show how many rounds you finished in this cycle.
- **System**: RAM, CPU and battery with colored bars (green is fine, amber is busy, red is a problem),
  plus the 3 apps using the most memory. Handy when your computer feels slow.
- Top-right icons switch pages: **Calendar**, **Claude usage**, **Today** (to-dos and notes), **Shelf** (files) and **Notifications**.

**Shelf**: drag files onto the pill. They are parked there (Notchy only remembers where they are, it does not copy them).
Drag them back out into any folder or app. Click the x to remove one, or "Clear" to empty the shelf.

**Notifications**: Windows notifications pop up inside the notch and the last 30 are kept on the Notifications page.

**Small pop-ups ("peeks")**: the pill briefly grows by itself for a new notification, a new song, plugging in / unplugging
the charger, low battery (20% and 10%), the end of a Pomodoro phase and when RAM goes over 85%.

When an app is full-screen (a movie, a game, a full-screen browser video) Notchy hides itself and comes back afterwards. A window that is exactly as big as the screen and has no title bar counts as full-screen too.

## Volume and brightness popups

When you change the volume or the screen brightness (keyboard keys, the Windows quick settings, anything), the pill briefly
grows into a small bar with an icon (speaker or sun), a level bar and the number. It goes away about 1.5 seconds after the
last change. If a notification or another pop-up was waiting, it shows right after the popup.

You can also use the popup:
- **Click or drag** on the bar to set the level.
- **Mouse wheel** over the popup changes it in small steps (2 at a time).
- **Click the speaker icon** to mute or un-mute (a gray bar means muted).
- While the mouse is on the popup it stays open.

The same two sliders (volume and brightness) are in the **System** card of the open panel. Scroll over them or drag them the same way.
The brightness slider only appears on a laptop's built-in screen (Windows does not allow changing an external monitor this way),
and it will not go below 1% so you can never make the screen black by accident.

**Turn them off:** open the panel, click the little gear on the Focus card and use the switches **Volume popup** and **Brightness popup**.

Note: Windows shows its own volume popup too, and there is no supported way to switch it off on Windows 11. So when you press a
volume key you will see both for a moment. Notchy does not try to hide the Windows one.

## Google Calendar

The **Calendar** page (calendar icon) shows today and the next 6 days from the calendars you have ticked in Google Calendar,
and lets you add events. It needs a one-time setup (about 5 minutes) because Google wants every app to have its own "key".
Notchy shows these same steps on the Calendar page until it is connected.

**One-time setup**
1. **Create a project.** Open https://console.cloud.google.com/ and sign in with your Gmail. Click the project box at the top,
   choose *New project*, name it "Notchy" and click *Create*.
2. **Turn on the Calendar API.** Open https://console.cloud.google.com/apis/library/calendar-json.googleapis.com, make sure the
   Notchy project is selected at the top and click *Enable*.
3. **Consent screen.** Open https://console.cloud.google.com/apis/credentials/consent (Google may call it "Google Auth Platform").
   Choose *External*, type an app name (Notchy) and your email. Under *Test users* add your own Gmail address.
   Tip: in "Testing" mode Google makes you sign in again every 7 days. To avoid that, click *Publish app*. Google will then
   show an "unverified app" warning when you sign in; that is fine for personal use (click *Advanced*, then *Go to Notchy*).
4. **Create the key.** Open https://console.cloud.google.com/apis/credentials, click *Create credentials*, *OAuth client ID*,
   choose Application type **Desktop app**, click *Create*, then **Download JSON**.
5. **Give the file to Notchy.** In Notchy's Calendar page click **Choose the downloaded file...** and pick the file you downloaded.
   (Or copy it yourself to `%APPDATA%\notchy\google-client.json`.)
6. **Sign in.** Click **Sign in with Google**. Your browser opens, you pick your account and click Allow (leave both Calendar boxes
   ticked), then the page says "You can close this tab and go back to Notchy".

**Using it**
- The list is grouped by day (Today, Tomorrow, Mon 30 Nov), with a colored dot per calendar, the time (or "All day"), the title and
  the place. Click an event to open it in Google Calendar. Events that already ended today look dimmed.
- It refreshes every 5 minutes, when you open the page (if the list is older than a minute) and after you add an event. If the
  internet is down it shows the last list with "Offline - showing last update".
- **+ New event**: title, date, start and end time (or *All day*), which calendar (only ones you can add to) and an optional place.
  Press Enter to save or Esc to cancel. While the form is open Notchy lets you type (it stays open even if the mouse leaves).
  Editing or deleting events is not in Notchy: click the event to do that in Google.
- The pill shows `in 12 min · Title` when an event starts within 15 minutes, and pops open once 10 minutes before and once at the start.

**What Notchy can access**: it can read your calendar list (names and colors) and the events of the calendars you ticked, and it
can create events (permissions `calendar.events` and `calendar.calendarlist.readonly`). It cannot read your mail, Drive or contacts.
Everything goes directly between your PC and Google; nothing goes through any other server.
Your sign-in is saved in `%APPDATA%\notchy\`: encrypted as `google-token.bin` (Windows DPAPI via Electron safeStorage) and mirrored to `google-token.json` so a Chromium encryption-key reset cannot force you to reconnect. Notchy restores the saved token automatically on launch; if Google has revoked it you get a clear “sign in again” message instead of a silent failure.
The key file you downloaded stays in `%APPDATA%\notchy\google-client.json`.

**How to disconnect**: open the Calendar page and click **Sign out** (it deletes the saved sign-in and tells Google to cancel it).
To also remove Notchy's access in Google: https://myaccount.google.com/permissions , choose Notchy, *Delete all connections*.
To remove the key file, delete `google-client.json` from `%APPDATA%\notchy`.

If something goes wrong: "Calendar API is not switched on" means step 2 was not finished; "Google did not let you in" usually means
your Gmail is not a test user (step 3); signing in again every week means the app is still in Testing (click *Publish app*).

## Today: to-dos and notes

The **Today** page (check-mark icon) has two parts: a to-do list for the day and a notes box.
- **To-dos**: type a task and press Enter. Click the circle to tick it (done tasks are struck through and move to the bottom), the x deletes it.
  Unfinished tasks from earlier days move to today by themselves with a small "from Tue" tag. **Clear done** removes the finished ones.
  The header shows "x of y done" and the tab icon shows how many are still open.
- **Notes**: a free text box for the day, saved automatically about half a second after you stop typing. The small arrows go to other days; **Today** jumps back.
- Notchy normally cannot take typing (so it never steals your keyboard focus). While you click into the to-do box or the notes it becomes
  typeable and stays open; when you click elsewhere or press Esc it goes back to normal.
- Saved in `%APPDATA%\notchy\today.json` (notes are kept 90 days). It is written safely (temp file, then rename), so a crash cannot lose it.

## Battery saver

Notchy tries to use as little memory, processor and battery as possible. **Battery saver** makes it even slower and sleepier:

- Open the panel, click the gear on the Focus card, and under **Battery saver** click the button to choose
  **Auto** (the default: saving only while the laptop runs on battery), **Always** or **Off**.
- While it is on: the helper checks volume, brightness, music and the active window half as often, system numbers refresh
  every 20 s (3 s while the panel is open), Google Calendar is read every 10 minutes instead of 5, and the pill checks the mouse
  less often while it is far from the notch (opening by hover still feels the same).
- Whenever the pill is idle, Notchy's processes run in Windows **efficiency mode** (the leaf icon in Task Manager) and, every few minutes,
  hand unused memory back to Windows. Both are switched off the moment you hover over the pill.

## Thin line over full windows

When a maximized window (a browser like Brave, Chrome, Edge or Firefox, or any app that fills the screen) is in front, the black
pill would sit on top of your browser tabs and block clicks there. So Notchy shrinks the pill to a **thin black line** (about 90 wide
and 4 tall, glued to the top edge) while that window is in front:

- The line is **click-through**: clicks go straight to the tab underneath.
- To open the full panel, **rest the mouse on the line for about a third of a second**. Quickly moving across it does nothing.
  Move away and it shrinks back to the line.
- Pop-ups (notifications, calendar reminders, timer end, volume and brightness) still appear as usual, then go back to the line.
- Full-screen apps and videos still hide Notchy completely, as before.
- Turn it off in the panel: gear icon on the Focus card > **Pill > Thin line mode**. Then the normal pill always stays.

## AI usage page

Click the sparkle icon in the panel (Claude usage).

- **Claude**: your Claude Pro limits, as bars: **5-hour** and **This week** (percent used and "resets in ..."). Green is under 60%, amber
  under 85%, red above. The pill also pops open once when the 5-hour limit passes 80% and once at 95%.
  The numbers come from a small file, `C:\Users\<you>\.claude\usage\claude-plan.json`, which Claude refreshes **the last time a Claude session
  updated your dashboard (about every 6 hours of active use)**, so the numbers can be a bit behind. The "Updated ... ago" line shows how old they are
  (amber after 12 hours). If a limit has already reset since then, it shows "reset - waiting for update". Without that file the page says
  that Claude usage appears after a Claude session refreshes your dashboard.
- A limit without a reset time (for example a 5-hour window that has not started yet) just shows its percent, without a countdown.
- The page no longer shows time spent in an app. The code that adds up the time spent in an app is still
  there but switched off: add a line to `TRACKED_APPS` (top of the "AI usage" part of `main.js`), for example
  `{ name: 'Cursor', process: 'Cursor' }`, to track an app again. While the list is empty, Notchy does no tracking and writes no file.

## Show notifications only in Notchy

Notchy shows every Windows notification in the notch and keeps the last 30 on the Notifications page.
Windows also shows its own pop-up in the bottom-right corner. Windows has **no safe, supported way for a program to hide
those pop-ups** (we tested the per-app "banner" setting in the registry: Windows ignores it unless you change it in Settings
yourself), so Notchy does not hack it. Instead:

1. The first time Notchy starts it shows a small tip ("Silence Windows popups") and opens the **Notifications** page of the panel.
2. Click **Open settings** there (or right-click the tray icon > **Open Windows notification settings**) and turn on
   **Do not disturb**. Windows then stops its pop-ups but still collects every notification.
3. Notchy still sees them and shows them in the notch.

Good to know:
- Notifications are never lost: they stay in the Windows notification center (**Win+N**) as usual.
- If you quit Notchy, nothing is left changed. Notchy does not touch any Windows setting. To get the Windows pop-ups back, turn
  Do not disturb off again.
- The switch **Show notifications only in Notchy** (tray menu, or the gear on the Focus card > **Popups > Notify only here**) is on by default.
  Turn it off if you do not want the tip or the "Open settings" button.

## How to quit

Right-click the Notchy icon in the system tray (bottom-right, you may need to click the small arrow ^) and choose **Quit**.
The same menu can **Hide / Show** Notchy.

## Start with Windows

Notchy starts with Windows by default. It drops a shortcut named **Notchy.lnk** into your user Startup folder that runs `Start Notchy.vbs` (same silent launch as double-clicking).

**Toggle**
- Tray: right-click the Notchy icon → **Start with Windows** (on/off).
- Or set `"openAtLogin": false` in `%APPDATA%\notchy\settings.json` and restart Notchy (it removes the Startup shortcut). Set it back to `true` to re-enable.

The shortcut path is `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Notchy.lnk`. Unticking the tray box deletes that file. You can still quit Notchy anytime; it only launches again at the next Windows sign-in.

## Troubleshooting

- **Nothing happens when I double-click.** Open a terminal in this folder and run `npm install` once, then try again.
- **Music does not show.** Notchy uses a helper script (`helpers\winbridge.ps1`). Without it the music and notification parts are hidden.
  Notchy retries every 10 seconds. Make sure the file exists and that the player (Spotify, browser, etc.) shows media controls in Windows.
- **Notifications say "Windows didn't let Notchy read notifications".** Open Windows **Settings > Privacy & security > Notifications**
  and allow desktop apps to access notifications, then quit and start Notchy again.
- **The pill is hidden.** Right-click the tray icon and choose Show Notchy, or check for a full-screen app.
- **Your settings and shelf** are saved in `%APPDATA%\notchy` (`settings.json`, `shelf.json`, `today.json`, `alerts.json` and the Google files).

## For developers (light on memory and CPU)

Notchy is built to stay small, because the laptop is often short on memory. What it does:
- Google Calendar runs inside Notchy too (`helpers/gcal.js`, Node's fetch and crypto, no extra packages). It does nothing at all until you
  connect it; afterwards it makes a few small requests every 5 minutes.
- Software drawing (hardware acceleration off) and the network service inside the main process: fewer and lighter processes.
- The helper (`winbridge.ps1`) hardly polls: Windows tells it when the volume changes (Core Audio callback), and every other job
  (front window, brightness, music, a quick look at the notification database file) runs on one shared 2 s grid
  (4 s in battery mode), so a single wake-up does all of them. (A file watcher on the notification database was tried: Windows does not
  raise change events for it, so it was dropped.) Brightness is checked every 2 s only while there was keyboard or mouse
  input in the last 30 s, otherwise every 10 s. The helper itself runs in efficiency mode at a slightly lower priority.
  New helper commands (sent by `main.js`): `power battery|ac`, `eco 0|1 <pids>` (efficiency mode for those processes), `trim <pids>`.
- The mouse check in `main.js` is every 300 ms (500 ms in battery saver) while the cursor is far away, 40-50 ms when it is near the
  notch, and 100 ms while the panel is open. `NOTCHY_EXP=fwd` makes the window report mouse moves while click-through, so the check speeds up at once.
- The list of biggest apps (`tasklist`) is only read while the panel is open; system stats run every 2 s open, 10 s closed.
- The clock wakes up once a minute, the timer only while it is running, the calendar check once a minute only while an event is near,
  and the page has no other timers while the pill is collapsed (the equalizer animation pauses when the panel or a popup is shown).
- Memory switches for testing: `NOTCHY_SW="name=value;name2"` adds Chromium switches; `NOTCHY_ECO=none|bridge|all` chooses which processes get
  efficiency mode.
- Measuring switches (only for testing): environment variable `NOTCHY_EXP` with `gpu` (turn hardware acceleration back on),
  `nonetin`. Calendar testing aids: `NOTCHY_FAKE_CAL=1` (fake calendars and events, no network), `NOTCHY_FAKE_CAL_SOON=<minutes>`
  (when the fake "next event" starts), `NOTCHY_FORCE_TAB=calendar`.
- The thin-line mode, the full-screen check and the (optional) app-time tracking use one extra cheap check in the helper once per second (foreground window, idle time, locked screen:
  a few Win32 calls, only a line is printed when something changes). The window stays click-through in line mode; the cursor poll just
  waits for 300 ms of resting on the line. More testing aids: `NOTCHY_FORCE_THIN=1`, `NOTCHY_FORCE_SETTINGS=1`, `NOTCHY_DEBUG=<file>` (logs
  state changes), `NOTCHY_FAKE_FG="<process>"` (pretends that app is in front, 60x speed, writes `usage-time.test.json`; needs the app in `TRACKED_APPS`),
  `NOTCHY_CLAUDE_FILE=<file>`, and `NOTCHY_EXP=nothin` (never shrink).
- A smaller compiled version of `winbridge.ps1` (C#) was tried and worked, but Windows' Smart App Control on this PC blocks
  freshly built unsigned programs, so it was dropped and `winbridge.ps1` stays.
