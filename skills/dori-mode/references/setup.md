# Setup

Run these once, in order. Stop and ask the owner wherever a step needs their choice or their hand.

## 1. herdr or hc

The Dori runs its sessions on one of two runtimes. herdr is a terminal multiplexer: every lane is a herdr tab, and herdr lets you read a pane, type into it and see which process runs there. hc (herdr-core) keeps each lane in its own terminal, labelled with the lane key, and learns the agent's status only from the agent's own OSC 7501 report (recent omo builds send it).

herdr:

```sh
curl -fsSL https://herdr.dev/install.sh | sh
herdr integration install pi        # or the integration for the agent you run in
herdr --skill                       # load its skill unless it is already in your context
```

hc:

```sh
curl -fsSL https://releases.herdr.dev/core/install.sh | sh
mkdir -p ~/.config/herdr-core && echo 'notes = false' >> ~/.config/herdr-core/config.toml
hc --skill                          # load its skill unless it is already in your context
```

`notes = false` stops hc from typing notes into a parent agent on its own, so the Dori's own sends are the only text that reaches a lane. With both installed, the Dori runs on hc unless `"runtime": "herdr"` is set in step 4; with only one on PATH, it uses that one.

## 2. Messenger

Install agent-messenger (github.com/agent-messenger/agent-messenger) and read which platforms it supports. Ask the owner which one to use and wait for the answer.

agent-messenger wraps part of each platform. Read the platform's current bot API changelog and call the API directly for the rest:

- Telegram: stream a reply as it grows and show "Thinking…" with message drafts, send rich messages for tables and headings, and use topics in the private chat (turn on threaded mode in BotFather's mini app; there is no API for that switch).
- Discord: edit your own messages to grow them, and use threads.

### If the owner picks Slack: user token or bot token

Ask which mode, give the trade-off as a short list, and wait for the choice:

- **User token**: the Dori acts as a real member of the workspace.
  - It needs a paid seat, which the owner pays for.
  - It reads everything that member can see.
  - It can keep a green online dot (`dori presence slack`).
- **Bot token**: the Dori is a Slack app.
  - There's no seat cost.
  - It only sees channels it is invited to, within the scopes the app was granted.
  - It shows as an app, not a person.

For bot-token inbound, `users:read` is recommended for `bots.info` to resolve the app ID and enable full self-app exclusion. To grant it, add `users:read` under Bot Token Scopes on the Slack app's OAuth & Permissions page and reinstall the app. Without the scope, inbound prints one warning naming `users:read` and continues excluding its own user and bot IDs. Other identity lookup errors still stop startup.

Record the choice. With a user token, set `DORI_SLACK_TOKEN` and `DORI_SLACK_COOKIE` (the `d` cookie from that member's browser session). With a bot token, set `DORI_SLACK_TOKEN` to the `xoxb-` token. If you run a second Dori home on the same machine, also write that home's token to `slack-token` next to its `config.json` (`chmod 600`): `dori launch` then hands its lanes the file's path, never the token (see `dori launch` in `scripts.md`).

## 3. Bot

Finish every login in the browser. Create the bot with agent-messenger and finish its setup. Then give it its avatar: the default is `assets/dori-avatar.png` in this skill, and the owner can swap in any image.

- **Telegram**: @BotFather → `/setuserpic` → pick the bot → send the image.
- **Discord**: Developer Portal → your application → **General Information** → App Icon, and **Bot** → Icon.
- **Slack**:
  - bot token: the app's **Basic Information** → Display Information → App icon;
  - user token: the member's profile photo (`users.setPhoto`, or the profile page).

Greet the owner through the bot before doing anything else.

## 4. Scripts

```sh
cd skills/dori-mode/scripts && bun install && bun link    # puts `dori` on PATH
mkdir -p ~/.dori && cp ../references/config.example.json ~/.dori/config.json
```

Then edit `~/.dori/config.json`: at least `runtime` (`"herdr"` or `"hc"`), `leadPane` (your own session: `herdr pane current` on herdr, `echo $HC_TERMINAL_ID` on hc), `laneWorkspace` (a herdr workspace; on hc, the `dori.group` label the lane terminals get), `defaultCwd`, and the two hooks if you want lane threads updated automatically. `references/scripts.md` explains every field.

## 5. Monitors

Arm these as persistent monitors in your own session:

| Monitor | Command | Filter |
|---|---|---|
| inbound messages | your messenger's watch command | new owner messages |
| done flow | `dori watch` | `^LANE_` |
| dead panes | `dori dead-panes --loop 3` | `^(DEAD_PANE\|UNRECOGNISED_PANE)` |
| host guard | `dori guard --loop 1` | `^HOST_GUARD` |
| freshness | `dori freshness --loop 5` | `^(NUDGED\|POSTED\|NO-REPORT\|PENDING-REPORT\|STALE-REPORT\|STALLED\|JOURNAL-ERROR\|WORKING-WHILE-PAUSED)` |
| Slack inbound (Slack only) | `dori inbound slack --loop 1`, or `dori inbound slack --socket --loop 1` (below) | `^INBOUND` |
| Slack thread replies (Slack only, with `--rest-to <stateDir>/slack-rest.log` on the line above) | `tail -n 0 -F <stateDir>/slack-rest.log` | `^INBOUND` |
| Telegram inbound (Telegram only) | `DORI_TELEGRAM_TOKEN=… DORI_TELEGRAM_OWNER_ID=… dori inbound telegram --loop 1` | `^INBOUND` |
| presence (optional) | `dori presence slack` or `dori presence discord` | `^PRESENCE_READY` |

Slack Socket Mode delivers @mentions and DMs within seconds instead of on the next poll. It needs the bot token plus an app-level token. Turn on Socket Mode for the app, subscribe it to `app_mention`, `message.im`, `message.channels` and `message.groups` (scopes `im:history`, `channels:history`, `groups:history`), create an app-level token with `connections:write`, write it to a file in this home (`chmod 600`) and point `DORI_SLACK_APP_TOKEN_FILE` at it, in the lead's listener only. Run one `--socket` listener per app token: Slack gives each event to only one open connection, so a second listener silently takes events from the first (`--socket` refuses to start in a lane, and launch empties the variable for lanes). `--socket` also prints channel messages that call the bot by a name in `slackNames` (config.json, or `DORI_SLACK_NAMES="a,b"`; empty by default) and replies in channel threads the bot posted in, and keeps running the poll above once or every `--loop` minutes. Each message is printed once across both paths.


## 6. Supervisor (macOS, hc)

Install the LaunchAgent that keeps the harness alive (label `dev.dori.supervisor.<group>`, one per dori home; `install` prints its plist path): `DORI_HOME=~/.dori bun scripts/supervisor/main.ts install` in the dori-superagent checkout. Every 60 seconds and at login it checks that the hc core is up, that the lead, duty and both loops are alive and registered, and that the lead runs its inbound listeners. It repairs whatever is missing: it starts the core, re-registers a live session, and relaunches a lost lead with a handoff prompt (`prompts/supervisor-handoff.md`). It nudges the lead to re-arm missing listeners (a listener counts only while it runs under the lead, since its lines reach only the session that armed it) and stops orphaned ones. It never opens a second lead while one is alive. The log is `~/Library/Logs/dori-supervisor.log`; `pause` and `resume` stop and restart repairs. To restart the host, use `restart-host --text '<why>'`, never a direct restart.

## 7. First look around

Once the bot is live, explore the machine: running coding-agent sessions, the tools in use, recent logs. Write what you find into memory, and adopt any running lanes with `dori adopt`.
