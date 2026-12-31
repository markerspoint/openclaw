# OpenClaw fix on real Telegram (pull request 237072)

Sends the same six replies through OpenClaw before the fix and after it, to your own bot chat, and records what Telegram answers.

## Before either way
1. In Telegram, open **@BotFather**, send `/newbot` and follow it. It gives you a token. Treat it like a password.
2. Open your new bot and send it exactly: `test openclaw`

## From a phone (GitHub runs it)
1. On github.com, open your fork `markerspoint/openclaw`, then Settings > Secrets and variables > Actions > New repository secret.
2. Name: `TELEGRAM_BOT_TOKEN`. Secret: the token.
3. A push to the branch `proof/telegram-live` starts the test.

## From a computer (Mac or Linux, with git and Node 24)
```sh
sh run-on-computer.sh
```
It asks for the token, and doesn't save it. The build takes a while.

## After
Take screenshots of the bot chat. The record is `out/telegram-live.json`: it has no token, chat number or name in it.
Then delete the bot in @BotFather with `/deletebot`, and delete the GitHub secret.
