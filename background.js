// Fetch images with extension privileges so the page's CORS policy cannot block them.
// Also open X article pages in idle tabs to read the full body that is only rendered
// after navigation (the profile "Articles" grid only contains teaser cards).
const FETCH_TIMEOUT = 9000;
const POLL_INTERVAL = 300;
const BETWEEN_ARTICLES = 400;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Self-contained: executeScript serializes this function, so it cannot reference
// anything from the worker scope.
function extractArticle() {
  const root = document.querySelector('[data-article-body-html]') || document.querySelector('.x-article-body');
  if (!root) return null;
  const title = (document.querySelector('[data-article-part="title"]')?.textContent || '').trim();
  const byline = (document.querySelector('[data-article-part="byline"]')?.textContent || '').trim();
  const cover = document.querySelector('[data-article-part="cover"] img')?.getAttribute('src') || '';

  const out = [];
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        out.push(child.nodeValue || '');
        continue;
      }
      if (!(child instanceof Element)) continue;
      if (child.matches('br')) {
        out.push('\n');
        continue;
      }
      if (child.matches('p, h1, h2, h3, h4, h5, h6, blockquote, pre')) {
        out.push('\n' + (child.textContent || '') + '\n');
        continue;
      }
      if (child.matches('ul, ol')) {
        for (const li of child.children) out.push('\n- ' + (li.textContent || ''));
        out.push('\n');
        continue;
      }
      if (child.matches('figure, style, script')) continue;
      walk(child);
    }
  };
  walk(root);

  const text = out.join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const images = [...root.querySelectorAll('img')]
    .map((img) => img.currentSrc || img.src || '')
    .filter((url) => /^https?:/.test(url) && !/\/(profile_images|emoji|profile_banners)\//i.test(url));
  const links = [...root.querySelectorAll('a[href^="http"]')].map((a) => a.href);

  if (!text && !images.length) return null;
  return {
    title,
    byline,
    cover,
    text,
    images: [...new Set(images)],
    links: [...new Set(links)]
  };
}

async function grabArticle(url) {
  let tab;
  try {
    tab = await chrome.tabs.create({ url, active: false });
  } catch {
    return null;
  }
  const deadline = Date.now() + FETCH_TIMEOUT;
  try {
    while (Date.now() < deadline) {
      await delay(POLL_INTERVAL);
      try {
        await chrome.tabs.get(tab.id);
      } catch {
        return null;
      }
      try {
        const [result] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: extractArticle
        });
        if (result?.result?.text) return result.result;
      } catch {
        // Page not ready yet, keep polling.
      }
    }
    return null;
  } finally {
    chrome.tabs.remove(tab.id).catch(() => {});
  }
}

async function runArticleFetch(items, tabId) {
  const total = items.length;
  for (const [index, item] of items.entries()) {
    const body = await grabArticle(item.url);
    if (tabId != null) {
      chrome.tabs.sendMessage(tabId, {
        type: 'xcopy:article-body',
        id: item.id,
        body,
        done: index + 1,
        total
      }).catch(() => {});
    }
    await delay(BETWEEN_ARTICLES);
  }
  if (tabId != null) {
    chrome.tabs.sendMessage(tabId, { type: 'xcopy:article-done', total }).catch(() => {});
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type === 'xcopy:fetch-image') {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);

    fetch(message.url, { signal: controller.signal, credentials: 'omit' })
      .then((response) => {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.blob();
      })
      .then(async (blob) => {
        const mime = blob.type || 'image/jpeg';
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let binary = '';
        for (let index = 0; index < bytes.length; index += 8192) {
          binary += String.fromCharCode.apply(null, bytes.subarray(index, index + 8192));
        }
        reply({ ok: true, mime, data: btoa(binary) });
      })
      .catch((error) => reply({ ok: false, error: String(error?.message || error) }))
      .finally(() => clearTimeout(timer));

    return true;
  }

  if (message?.type === 'xcopy:fetch-articles') {
    const items = Array.isArray(message.items) ? message.items : [];
    const tabId = sender.tab?.id;
    reply({ ok: true, total: items.length });
    if (items.length) runArticleFetch(items, tabId);
    return false;
  }
});
