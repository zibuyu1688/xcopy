# x copy

[中文说明](README.md) · [Download English](downloads/xcopy-en.zip?raw=true) · [下载中文版](downloads/xcopy-zh-CN.zip?raw=true)

Copy full X posts, images, and links, or export a creator's profile, posts, and articles.

Author [@SigmundZhou](https://x.com/SigmundZhou) · Blog [scys.ai](https://scys.ai/)

## Usage notice

This extension is provided for learning and discussion only. Follow applicable laws, platform rules, and the permissions granted by content owners. Do not use this extension for any illegal purpose.

## Install

1. Download and unzip the package for your preferred language. Each package uses its own interface language.
2. Open `chrome://extensions` in Chrome, turn on **Developer mode**, and click **Load unpacked**.
3. Select the extracted folder containing `manifest.json`, then refresh any open X pages.

## Copy a post

Click **Copy full text** or **Copy full text and images** beneath the post. If the post is still collapsed behind **Show more**, the extension first reads the full post text without expanding it. If that full text cannot be read, it expands **Show more** and then copies. It copies full link destinations when X exposes them. If X only exposes a `t.co` URL, the extension copies that link.

Rich-text editors can receive text and embedded images. Plain-text paste keeps the text only (no image URLs). Videos copy as playable URLs when available, otherwise they are skipped. X Articles copy the title, body, images, and video URLs in reading order.

## AI reply

1. Open **AI reply settings** (link at the bottom of the popup, or Extensions → Details → Extension options). Choose ChatGPT / OpenAI, MiniMax, DeepSeek, or Gemini and enter the API key. Keys stay on this machine only.
2. Click **AI reply** under a post. The extension reads the full post text with the same logic as copy (including Show more) and generates about 3–5 reply options.
3. Pick one option: it is copied to the clipboard and, when possible, filled into X’s reply composer. It never clicks send, like, follow, or DM.

Defaults: MiniMax `https://api.minimaxi.com/v1` / `MiniMax-M4`; OpenAI `https://api.openai.com/v1` / `gpt-4o-mini`; DeepSeek `https://api.deepseek.com/v1` / `deepseek-chat`; Gemini `https://generativelanguage.googleapis.com/v1beta` / `gemini-4-hydrogen`. Model and base URL are editable in settings.

## Export a profile and posts

1. Open an X profile and select the tab you want to export, such as **Posts**, **Replies**, or **Articles**.
2. Open the extension and set the collection mode and date range. Start collection to scroll until X stops loading results, or limit it to the loaded content or a fixed number of scrolls.
3. Preview the results and download as Excel-compatible `.xls` or JSON. You can also copy JSON or stop collection and export the results gathered so far.

Exports include available profile information, post text, links, timestamps, engagement counts, and media URLs. The Articles tab opens article detail pages in background tabs to read the full text, then closes those tabs. Items whose full text could not be loaded are marked incomplete. Results are limited to content X makes available to the active browser session.

## Build both packages

Run `python3 package.py` to generate the Chinese and English ZIP archives in `downloads/`.
