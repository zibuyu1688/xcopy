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

Click **Copy full text** or **Copy full text and images** beneath the post. The extension automatically expands inline **Show more** controls and copies full link destinations when X exposes them. If X only exposes a `t.co` URL, the extension copies that link. If **Show more** opens a detail page, open the post before copying.

Rich-text editors can receive text and images. Plain-text editors receive the post and image URLs.

## Export a profile and posts

1. Open an X profile and select the tab you want to export, such as **Posts**, **Replies**, or **Articles**.
2. Open the extension and set the collection mode and date range. Start collection to scroll until X stops loading results, or limit it to the loaded content or a fixed number of scrolls.
3. Preview the results and download as Excel-compatible `.xls` or JSON. You can also copy JSON or stop collection and export the results gathered so far.

Exports include available profile information, post text, links, timestamps, engagement counts, and media URLs. The Articles tab opens article detail pages in background tabs to read the full text, then closes those tabs. Items whose full text could not be loaded are marked incomplete. Results are limited to content X makes available to the active browser session.

## Build both packages

Run `python3 package.py` to generate the Chinese and English ZIP archives in `downloads/`.
