# Ensemble

A Windows desktop app where several AIs work as one team. You chat with one **lead**. It plans the work and hands parts to **helper AIs**, which you see as blocks joined by arrows.

![The chat with the lead on the left, the team map on the right](docs/team-map.png)

A personal experiment in running orchestrated workflows, shared as it is.

## What it does
- **Blocks:** a block is an account, a model, what it is good at, and who takes over. Add as many as you like, also several with the same account. Drag them, change them, delete them.
- **Lead and backup lead:** replace the lead at any time; the chat and the open work move along. The backup lead steps in when the lead's allowance is nearly used up.
- **Work carries on:** when a block reaches its limit, its work goes to the next block with a handover note, or waits for the reset.
- **File rules:** the AIs work in your Downloads folder. Risky actions show an Allow / Deny card. Files in `Downloads\PRODUCTS` are never overwritten.
- **Also in it:** saved history, usage meters, a Google Flow window the AIs can operate, a phone page, and older side-by-side layouts.
- **On the phone:** one chat with the lead, every AI with its job and usage, and buttons to choose the lead and the backup lead. Adding and deleting AIs is done on the PC.

## Start
You need Windows 10 or 11, [Node.js](https://nodejs.org) (LTS) and, for the browser parts, Google Chrome.
1. Download this repository and unpack it.
2. Double-click `Start Ensemble.cmd`. The first start installs what it needs, which takes a few minutes.
3. Click the lead block, choose **Add key** and paste an API key from the [Claude Console](https://platform.claude.com). Delete the blocks you don't need, or choose **Add an AI** for other accounts.

## Which AIs

| AI | How it connects | State |
|---|---|---|
| Claude | your Anthropic API key, billed per use | **not tried with a working key**; a missing or wrong key shows a clear message |
| Gemini | Google's Antigravity CLI (`agy`): install it from Google and run `agy login` | tested |
| Free models | your own free key (Google AI Studio, Groq, Cerebras, OpenRouter, Mistral), or Ollama on your PC | tested |
| Codex | ChatGPT plan, through OpenAI's `codex` program; read-only helper | **not tried with a real account** |
| OpenAI, Grok, Muse, OpenRouter, others | API key, OpenAI chat format, billed per use | **not tried with real keys** |

**Check the terms of every service you connect.** You use your own accounts and are responsible for how you use them. Claude works with an API key only, because Anthropic does not allow other apps to offer Claude.ai sign-in. Not affiliated with any of these companies.

## Your data
- The app has no server of its own. Your messages go to the AI services you connect.
- Sign-ins, keys and chats stay on your PC in `C:\Users\<you>\.ensemble` (keys you add on the map are encrypted for your Windows user). **Never share this folder.** The AIs are refused access to it.
- Your Claude Code skills, agents and hooks (`C:\Users\<you>\.claude`) are used by the Claude blocks too.
- The phone page is off until you switch it on. "From anywhere" uses Tailscale Funnel, which gives the page a public address; only phones you paired get in.

## Good to know
- Claude in Chrome and claude.ai connectors need a Claude.ai sign-in, so they are not available here.
- In the older layouts, "Max" and "Pro" are only names for your first and second Claude key.

## Options
- Another work folder instead of Downloads: set the environment variable `ENSEMBLE_FOLDER`.
- Fast web page reading (`web_read`) needs `obscura.exe` in `tools\obscura`; it is not included.
- The modes *Production* and *New product* appear when you have your own base workflow in `PRODUCTS\_BASE_WORKFLOW` (with a `CLAUDE.md`).

## Tests
No account needed; they use stand-in AIs.
```
node test/blocks.test.mjs                        (every test/*.test.mjs runs like this)
npx electron . --e2e <folder> --mode blocks      (clicks through the team map)
npx electron . --e2e <folder>                    (clicks through the older layout)
```

## Credits
Electron and Anthropic's Claude Agent SDK. The Tune loop follows the idea of [Harness²](https://github.com/google-research/harness2) (Apache 2.0) and some layout ideas come from [T3 Code](https://github.com/pingdotgg/t3code) (MIT); no code was taken from either. Fonts: Inter and JetBrains Mono (OFL, licence in `src/renderer/fonts`).

MIT licence, see `LICENSE`.
