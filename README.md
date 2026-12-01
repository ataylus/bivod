<p align="center"><img src="docs/banner.svg" alt="Bivod: wash your Discord history away, from your own browser" width="100%"></p>

Bivod deletes the messages you sent on Discord. It works from the data package Discord gives you, runs in your own browser, and sends one kind of request: delete this message. It never reads or shows what your messages said.

Deleting a Discord account does not delete your messages. They stay up under "Deleted User". Run Bivod first.

<table>
<tr>
<td width="50%" valign="top">

**At a glance**

- Pick exactly which chats to delete, or keep
- Runs in Chrome, Edge, Brave or Firefox, on Windows, Mac or Linux
- Saves progress after every message and picks up after crashes, restarts and outages
- Tells you what it couldn't reach and what to do about it
- Nothing to install, no account, no server

**Contents:** [Steps](#steps) · [After a reload](#after-a-reload-or-restart) · [How long](#how-long-it-takes) · [Safety](#safety) · [Questions](#questions)

</td>
<td width="50%" align="center"><img src="docs/panel.png" alt="The Bivod panel after a pass, listing what was out of reach" width="300"></td>
</tr>
</table>

## What you need

- Discord open and logged in, in **Chrome, Edge, Brave or Firefox**.
- Your Discord **data package** (step 1). Bivod only deletes messages listed in it.

It does not work in the Discord desktop app or on a phone. Safari is untested.

## Steps

### 1. Request your data package

1. Discord → User Settings → **Data & Privacy** → **Request all of my data**.
2. If Discord lets you pick what to include, pick **Account** and **Messages**. Bivod needs both; leaving the rest out keeps the zip small.
3. Discord emails you a link to `package.zip`, usually within a few days. Download it and keep it zipped.

> On a Mac, Safari may unzip it into a folder by itself. If so, right-click that folder → **Compress** and use the new zip.

### 2. Make your ID list

1. **Download Bivod:** green **Code** button at the top of this page → **Download ZIP**.
2. **Extract it:** on Windows right-click the ZIP → **Extract All**; on a Mac double-click it. Open the `bivod-main` folder (if there is a second `bivod-main` inside, open that one).
3. **Open `prepare.html`** in Chrome, Edge, Brave or Firefox. Opening it from inside the ZIP doesn't work.
   - Windows may hide the `.html` ending: pick the `prepare` file with your browser's icon (type "HTML Document"), not `prepare.js` or `prepare-page.js`.
   - On a Mac, double-clicking may open Safari: right-click `prepare.html` → **Open With** → Chrome or Firefox.
4. **Drop `package.zip`** onto the page. It reads the zip on your computer and cannot upload anything; the page blocks all network use.
5. **Choose what to delete.** Everything starts ticked. Untick any chat or server you want to keep. Search finds a chat by name. To delete only one chat or a few, press **Untick all** and tick only those. While the search box has text, **Tick all** and **Untick all** change only the chats it shows.
6. Change the server order if you want some servers done first.
7. Press **Save ID list**. The file is named `ids-` plus the date and time, for example `ids-2026-11-27-193005.json`. If you save again, use the newest file.

<p align="center"><img src="docs/prepare.png" alt="The prepare page with direct messages listed and two chats unticked" width="560"></p>

### 3. Run Bivod in Discord

1. Open https://discord.com/app in the same browser, logged in to the account the package is from.
2. On the prepare page, press **Copy Bivod**.
3. Switch to the Discord tab and open its console:

   | Browser | Windows / Linux | Mac |
   |---|---|---|
   | Chrome, Edge, Brave | `F12`, then the Console tab | `Cmd`+`Option`+`J` |
   | Firefox | `F12`, then the Console tab | `Cmd`+`Option`+`K` |

4. Paste (`Ctrl`+`V`, or `Cmd`+`V` on a Mac) and press `Enter`. If the browser refuses the paste, type `allow pasting`, press `Enter`, and paste again.
5. A Bivod panel appears in the corner. Choose your ID list file and press **Start**.

> Discord shows a big warning in the console about scams. It is about code from strangers; all of Bivod is in `bivod.js` if you want to read it first.

Keep the Discord tab visible and the window not minimised. Browsers slow down hidden tabs, roughly halving the speed. You can press **Pause** at any time and resume later.

### 4. Out of reach and Retry

When the pass reaches 100%, the panel lists what it couldn't reach, grouped by why, with what to do for each group:

| Reason | What to do |
|---|---|
| You left the server | Rejoin it |
| You left the group chat | Ask someone in it to add you back |
| You can no longer see the channel | Ask a server moderator for access |
| Archived thread | Reopen it: sending any message reopens it, or ask a moderator. Delete that message yourself afterwards; it isn't in your list |
| Locked thread | Ask a moderator to unlock it |
| A server moderator refused permission | Ask a moderator to delete them |
| A DM Bivod can no longer reach, or a deleted chat | Nothing you can do; see below |

**See them by name:** press **Save leftovers report**, open `prepare.html`, choose your data package, then choose the report in the page's last step, **After a run**. If you saved more than one report, use the newest (the file name has the date). Chat and DM names are read from your package on your computer and never put in any file.

**Retry:** fix what you can, then press **Retry out-of-reach**. It goes over only those chats, starting where each one stopped. Chats with failed messages are re-tried from their first failed message. Chats still out of reach cost one request each. Retry as often as you like.

**Whatever stays out of reach:** press **Save leftovers report** and send it to Discord through their support site's privacy request form, asking them to delete those messages.

### 5. Verify (optional)

**Verify** sends a delete for every message in the list again and confirms each one is gone. It takes as long as the first pass, so days for a big account; the panel asks for a second press and shows how long. Retry is unavailable while it runs. Each delete is already confirmed when Discord answers it, so you rarely need Verify.

## After a reload or restart

The panel disappears when Discord reloads. Paste Bivod again: it finds your list and progress by itself. If it was running, it resumes after a 15-second countdown; if it was paused, it stays paused.

**Faster in Chrome, Edge or Brave:** save Bivod as a snippet once. `F12` → **Sources** → **Snippets** (it may be hidden behind **»**) → **New snippet**, name it `Bivod`, paste, `Ctrl`+`S` (`Cmd`+`S` on a Mac). After that: open the console, `Ctrl`+`P` (`Cmd`+`P`), type `!Bivod`, `Enter`. Firefox has no snippets; open `prepare.html` again and use **Copy Bivod**.

## How long it takes

About 2 to 2.5 seconds per message, roughly 35,000 to 40,000 a day. 100,000 messages take about 3 days of running; 300,000 took about a week. Bivod sets the pace itself: it speeds up while Discord is quiet and slows down when Discord asks.

**Tested on a real account** with close to 300,000 messages, run to the end over about a week. 96% were deleted, none failed, and the other 4% were out of reach: mostly group chats and servers the account had left, plus some archived threads. It went through a forced Windows Update restart (resumed at the exact message), a 5-hour internet outage, switching Wi-Fi networks, moving to a phone hotspot, and a locked laptop with the lid closed. Discord asked it to slow down for the account only 9 times that week.

## Changing what to delete later

Save a new ID list with different ticks, then press **Pause** in the panel, then **Use a different ID list** and choose the new file. A new list starts from the top. Messages already deleted are counted as **Already gone**, but each still takes one request to check.

## When it finishes

- **Deleted**: removed by this pass. **Already gone**: deleted before, by you, Discord or an earlier pass. Retry out-of-reach and Verify start the counters again from zero, so they count only that pass.
- **Out of reach**: see [step 4](#4-out-of-reach-and-retry).
- **Can't delete**: system notices such as "started a call", which no one can delete.
- Then clear your profile, change your password (this signs out every session), and delete the account if you want to.

## Safety

- **Your login stays in Discord.** Bivod reads Discord's own login from the Discord tab and uses it only for delete requests to discord.com. It is never shown, saved or sent anywhere else.
- **No message text.** The prepare page uses only message IDs, chat names and server names, and nothing leaves your computer. Discord's reply to a delete is empty.
- **Only your list, only your account.** Bivod deletes only the IDs in your ID list, and refuses to run if a different account is logged in.
- **Deleting is permanent.** Deleted messages cannot be brought back.
- **Only use an ID list you made yourself** with `prepare.html` from your own package. If your account moderates a server, Discord lets it delete other people's messages there, so a list made by someone else could delete messages that aren't yours.
- **Keep your files private.** ID lists, progress files and leftovers reports contain no message text, but they show your account ID and which chats you were in, and ID lists also contain the names of your servers (the panel shows them while it works). DM, group chat and channel names are never saved.
- **Clean up afterwards.** Bivod leaves its list and progress in discord.com's storage in your browser, where Discord's own page can see them. When you are completely done, open your browser's settings, search for `cookies` or `site data`, find `discord.com` and delete it. This also logs you out of Discord in that browser.
- **Don't paste code you haven't checked.** Pasting into the console gives that code full control of your Discord account. Only use Bivod downloaded from this repo. All of it is in `bivod.js`, readable in one sitting.
- **It is automation.** Automating a user account is against Discord's Terms of Service, and accounts can be limited for it. Bivod paces itself and backs off whenever Discord asks, but a steady pace for days does not look like a person. Use it on accounts you are cleaning up or retiring.

## Questions

**How do I delete just one DM?** On the prepare page press **Untick all**, type the person's name in the search box, tick that chat, and save. Bivod then deletes only your messages in that DM.

**Does it work in Firefox?** Yes, both the prepare page and Bivod. There are no snippets in Firefox, so you paste Bivod again after a reload.

**Does it work on a Mac?** Yes, in Chrome, Edge, Brave or Firefox. Use the Mac shortcuts above. Open `prepare.html` with Chrome or Firefox, not Safari.

**Can I clean two accounts at once?** Yes, but use a different browser (or browser profile) for each. Logging in to a second account in the same browser can switch the first tab to that account and stop its run. Each account's progress is kept separately either way.

**Can it delete other people's messages?** Not with a list you made: `prepare.html` only lists messages you sent. See [Safety](#safety) for why you should never use someone else's list.

**Can I run it on a phone?** No. Phone browsers have no console.

**Why do I need the data package?** Discord's app doesn't offer a list of everything you've sent. The package does, including old DMs you can no longer find.

<details>
<summary><b>What it survives</b></summary>

| If this happens | Bivod |
|---|---|
| Internet drops | waits as long as it takes, skips nothing |
| Laptop sleeps | carries on when it wakes |
| Browser crashes, power cut, Discord reloads | progress is saved after every message; paste Bivod again and it resumes |
| Discord clears its storage (for example on logout) | restores from a second copy kept elsewhere in the browser |
| All browser data is wiped | backup files go to your Downloads every 5% (at most every 10 minutes, at least every 6 hours); choose your ID list again, then **Restore from a progress file** puts you back to the last backup; messages after it are re-checked and counted as Already gone |
| Discord says slow down | waits as told, then runs a little slower |
| Discord is down for hours | retries for about 45 minutes per message, then stops after 25 failed messages; press Resume when Discord is back, and **Retry out-of-reach** tries anything that failed |
| Discord refuses everything with no wait time | waits 30 minutes, then 1, 2 and 4 hours, one try each, then stops |
| Bivod open in two tabs | only one runs |
| Discord logs you out or asks to verify the account | stops and tells you what to do |

</details>

<details>
<summary><b>Run log format</b></summary>

Bivod keeps a compact log of each run, included in **Save progress**. Timestamps are in seconds; each entry is `[time, type, ...]`:

| Type | Fields |
|---|---|
| `S` start | messages done, delay ms, pass |
| `E` stop | messages done, reason |
| `R` slowdown | Discord's wait (s), scope, new delay ms |
| `N` internet gap | seconds offline |
| `X` Discord error | HTTP status |
| `C` chat out of reach | channel ID, reason |
| `F` message failed | HTTP status, error code |
| `P` sample | done, deleted, already gone, delay ms, ms per message |
| `B` refused, backing off | minutes |
| `O` Discord outage wait | minutes |
| `H` / `V` | tab hidden / visible again |

</details>

<details>
<summary><b>Files and development</b></summary>

| File | What it is |
|---|---|
| `prepare.html`, `prepare-page.js` | the prepare page and its buttons |
| `prepare.js` | reads the data package zip and builds the ID list file |
| `bivod.js` | Bivod itself: the panel you paste into Discord, and the delete engine |
| `test.js`, `test-prepare.js` | tests for `bivod.js` and `prepare.js` |
| `browser-test/` | runs the real panel against a fake Discord |
| `docs/` | the images in this README |

No dependencies, no build step. Needs Node 22 or newer for the tests.

```
node test.js           # engine against a fake Discord, including hostile input and failures
node test-prepare.js   # package reader on a generated zip
```

`browser-test/index.html` runs the real panel against a fake Discord in a browser; see its README. Nothing in the tests talks to Discord.

</details>

## Credits

Built with the help of AI: Claude (Anthropic) wrote most of the code and tests, ran the reviews, and drafted these docs, directed and reviewed by the author.

## License

MIT. See [LICENSE](LICENSE).
