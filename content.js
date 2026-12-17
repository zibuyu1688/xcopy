(() => {
  const t = (key, ...values) => chrome.i18n.getMessage(key, values.map(String));
  const postSelector = 'article, [role="article"], [data-testid="tweet"]';
  const bodySelector = '[data-testid="tweetText"], div[dir="auto"]:is(.text-body, .text-lead).whitespace-pre-wrap.letterforms-chirp';
  const quoteSelector = 'blockquote, [data-testid="quoteTweet"], [data-testid="quotedTweet"], [role="link"]';
  const moreSelector = 'button, [role="button"], [data-testid="tweet-text-show-more-link"]';
  const moreLabels = new Set(['show more', '显示更多', '顯示更多', '展开全文', '展開全文']);
  const mediaHintSelector = 'div[id$="-attachments"], a[data-engagement-action="media"], [data-testid="tweetPhoto"]';
  const quoteBlockSelector = 'blockquote, [data-testid="quoteTweet"], [data-testid="quotedTweet"]';
  const skipMediaPattern = /\/(profile_images|profile_banners|emoji|twemoji)\//i;
  const fetchTimeout = 3000;
  const maxImageBytes = 1_500_000;
  const maxTotalBytes = 6_000_000;
  const buttonClass = 'xcopy-post-button';
  const states = new WeakMap();
  const attemptedExpansions = new WeakMap();
  const queuedPosts = new Set();
  let frame = 0;

  function findBody(post) {
    if (post.matches(bodySelector) && !post.closest(postSelector)) return post;
    return [...post.querySelectorAll(bodySelector)].find((body) => {
      const quote = body.closest(quoteSelector);
      return body.closest(postSelector) === post && !(quote && post.contains(quote));
    });
  }

  function findShowMore(body) {
    return [...body.querySelectorAll(moreSelector)].find((control) =>
      control.dataset.testid === 'tweet-text-show-more-link' ||
      moreLabels.has(control.textContent.trim().toLowerCase())
    );
  }


  function findPostShowMore(post, body) {
    const inside = body ? findShowMore(body) : null;
    if (inside) return inside;
    const nodes = [...post.querySelectorAll('a, button, [role="button"], [data-testid="tweet-text-show-more-link"]')];
    return nodes.find((control) => {
      if (control.closest(postSelector) !== post) return false;
      if (control.closest('.' + buttonClass + ', .xcopy-actions, .xcopy-ai-panel, .xcopy-ai-button')) return false;
      const quote = control.closest(quoteBlockSelector);
      if (quote && post.contains(quote)) return false;
      const label = (control.innerText || control.textContent || '').trim().toLowerCase();
      return control.dataset.testid === 'tweet-text-show-more-link' || moreLabels.has(label);
    }) || null;
  }

  function statusOf(post) {
    const links = [...post.querySelectorAll('a[href*="/status/"]')].filter((link) => {
      if (link.closest(postSelector) !== post) return false;
      const quote = link.closest(quoteBlockSelector);
      return !(quote && post.contains(quote));
    });
    const link = links.find((item) => item.querySelector('time')) ||
      links.find((item) => /^\/[A-Za-z0-9_]+\/status\/\d+\/?$/.test(item.pathname));
    const match = link?.pathname.match(/\/status\/(\d+)/);
    if (!match) return null;
    return { id: match[1], url: link.origin + '/i/status/' + match[1] };
  }

  function unescapeJs(source) {
    let out = '';
    for (let i = 0; i < source.length; i++) {
      const ch = source[i];
      if (ch !== '\\' || i + 1 >= source.length) {
        out += ch;
        continue;
      }
      const next = source[i + 1];
      if (next === '"' || next === '\\' || next === '/') {
        out += next;
        i++;
        continue;
      }
      if (next === 'n') { out += '\\n'; i++; continue; }
      if (next === 'r') { out += '\\r'; i++; continue; }
      if (next === 't') { out += '\\t'; i++; continue; }
      if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(source.slice(i + 2, i + 6))) {
        out += String.fromCharCode(parseInt(source.slice(i + 2, i + 6), 16));
        i += 5;
        continue;
      }
      out += ch;
    }
    return out;
  }

  function readJsonObject(source, start) {
    if (source[start] !== '{') return null;
    let depth = 0;
    let inString = false;
    let escape = false;
    for (let i = start; i < source.length; i++) {
      const ch = source[i];
      if (inString) {
        if (escape) escape = false;
        else if (ch === '\\') escape = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          try {
            return JSON.parse(source.slice(start, i + 1));
          } catch {
            return null;
          }
        }
      }
    }
    return null;
  }

  function expandNoteUrls(text, urls) {
    let out = text;
    for (const item of urls || []) {
      if (item?.url && item?.expanded_url) out = out.split(item.url).join(item.expanded_url);
    }
    return out;
  }

  function extractFullText(html, id) {
    const source = unescapeJs(html);
    const marker = btoa('TweetResults:' + id) + '","rest_id":"' + id + '","result":';
    let start = 0;
    let best = '';
    while (true) {
      const at = source.indexOf(marker, start);
      if (at < 0) break;
      const obj = readJsonObject(source, at + marker.length);
      start = at + marker.length;
      if (!obj) continue;
      const note = obj?.note_tweet?.note_tweet_results?.result;
      const noteText = note?.text || '';
      const full = obj?.details?.full_text || obj?.legacy?.full_text || '';
      const chosen = noteText || full;
      const urls = noteText
        ? (note?.entity_set?.urls || [])
        : (obj?.details?.url_entities || obj?.legacy?.entities?.urls || []);
      const expanded = expandNoteUrls(chosen, urls).trim();
      if (expanded.length > best.length) best = expanded;
    }
    return best;
  }

  function compact(value) {
    return String(value || '').replace(/\s+/g, '');
  }

  function looksLikeSamePost(visible, full) {
    const headSource = compact(visible).replace(/…+$/g, '');
    const target = compact(full);
    if (!headSource) return Boolean(target);
    const head = headSource.slice(0, Math.min(18, headSource.length));
    return target.startsWith(head) || target.includes(head);
  }

  async function fetchFullText(post) {
    const status = statusOf(post);
    if (!status) return '';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(status.url, { credentials: 'include', signal: controller.signal });
      if (!response.ok) return '';
      return extractFullText(await response.text(), status.id);
    } catch {
      return '';
    } finally {
      clearTimeout(timer);
    }
  }

  function navigatesAway(control) {
    const link = control.matches('a[href]') ? control : control.closest('a[href]');
    if (!link) return false;
    const href = link.getAttribute('href') || '';
    return Boolean(href && href !== '#' && !href.startsWith('javascript:'));
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function expandAndRead(post, body) {
    const control = findPostShowMore(post, body);
    if (!control || navigatesAway(control) || control.matches(':disabled, [aria-disabled="true"]')) return '';
    const before = body ? readText(body, { expandLinks: true }) : '';
    const clickable = control.closest('button, [role="button"], a') || control;
    clickable.click();
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      await delay(120);
      const nextBody = findBody(post) || body;
      const now = nextBody ? readText(nextBody, { expandLinks: true }) : '';
      const still = findPostShowMore(post, nextBody);
      if (now && (compact(now) !== compact(before) || !still) && compact(now).length >= compact(before).length) {
        return now;
      }
    }
    const nextBody = findBody(post) || body;
    return nextBody ? readText(nextBody, { expandLinks: true }) : before;
  }

  function copyableUrl(link) {
    if (link.protocol !== 'https:' && link.protocol !== 'http:') return '';

    const title = link.title.trim();
    if (/^https?:\/\/\S+$/i.test(title) && URL.canParse(title)) return title;
    if (link.hostname === 't.co' || /(?:…|\.{3})$/.test(link.textContent.trim())) {
      return link.href;
    }
    return '';
  }

  function readText(body, { showMore, expandLinks = false } = {}) {
    let text = '';

    function lineBreak() {
      if (text && !text.endsWith('\n')) text += '\n';
    }

    function append(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        text += node.data;
        return;
      }
      if (!(node instanceof Element) || node === showMore ||
          node.matches('button, [role="button"], [hidden], [aria-hidden="true"]')) return;

      if (node.matches('br')) {
        text += '\n';
        return;
      }
      if (node.matches('img')) {
        text += node.getAttribute('alt') || '';
        return;
      }
      if (expandLinks && node.matches('a[href]')) {
        const url = copyableUrl(node);
        if (url) {
          text += url;
          return;
        }
      }

      const block = node.matches('div, p, li');
      if (block) lineBreak();
      for (const child of node.childNodes) append(child);
      if (block) lineBreak();
    }

    for (const child of body.childNodes) append(child);
    return text.trim();
  }

  // X puts attachments next to the text block, so the media root has to be widened
  // beyond the body element before the images can be found.
  function mediaScope(post, body) {
    const belongs = (item) => {
      const owner = item.closest(postSelector);
      return owner ? owner === post : true;
    };
    for (let node = body?.parentElement || post, depth = 0;
         node && node !== document.body && depth < 4;
         node = node.parentElement, depth += 1) {
      const attachments = [...node.querySelectorAll('div[id$="-attachments"]')]
        .find((item) => belongs(item) && !item.closest(quoteBlockSelector));
      if (attachments) return attachments;
      if (node === post) break;
    }
    return post;
  }

  function upgradeMediaUrl(url) {
    if (!/^https?:\/\/pbs\.twimg\.com\/media\//i.test(url)) return url;
    const parsed = new URL(url);
    const name = parsed.searchParams.get('name');
    if (name && name !== 'large') parsed.searchParams.set('name', 'large');
    return parsed.href;
  }

  function absoluteUrl(raw) {
    if (!raw) return '';
    try {
      return new URL(raw, location.origin).href;
    } catch {
      return '';
    }
  }

  function isHttpUrl(url) {
    return /^https?:\/\//i.test(url || '');
  }

  function isPlayableVideoUrl(url) {
    if (!isHttpUrl(url) || /^(blob:|data:)/i.test(url)) return false;
    try {
      const parsed = new URL(url);
      if (/(^|\.)video\.twimg\.com$/i.test(parsed.hostname)) return true;
      if (/\.(mp4|m3u8)(?:$|\?)/i.test(parsed.pathname)) return true;
      return false;
    } catch {
      return false;
    }
  }

  function videoResolutionScore(url) {
    const match = String(url).match(/\/([0-9]{2,5})x([0-9]{2,5})\//);
    if (!match) return 0;
    return Number(match[1]) * Number(match[2]);
  }

  function preferBestVideoUrl(urls) {
    const unique = [...new Set(urls.filter(isPlayableVideoUrl))];
    if (!unique.length) return '';
    const mp4 = unique.filter((url) => /\.mp4(?:$|\?)/i.test(url));
    const pool = mp4.length ? mp4 : unique;
    return pool.slice().sort((a, b) => videoResolutionScore(b) - videoResolutionScore(a))[0] || '';
  }

  function findVideoUrlsByMediaId(mediaId) {
    if (!mediaId) return [];
    const html = (document.documentElement && document.documentElement.innerHTML) || '';
    const found = [];
    const needle = 'https://video.twimg.com/';
    let start = 0;
    while (true) {
      const at = html.indexOf(needle, start);
      if (at < 0) break;
      let end = at;
      while (end < html.length) {
        const ch = html[end];
        if (ch === '"' || ch === "'" || ch === '<' || ch === '>' || /\s/.test(ch)) break;
        end += 1;
      }
      const url = html.slice(at, end).replace(/&amp;/g, '&');
      if (url.includes(mediaId)) found.push(url);
      start = at + needle.length;
    }
    return found;
  }

  function findVideoUrl(video) {
    const candidates = [];
    const push = (value) => {
      const url = absoluteUrl(value);
      if (url) candidates.push(url);
    };
    push(video.currentSrc);
    push(video.src);
    push(video.getAttribute('src'));
    for (const source of video.querySelectorAll('source')) {
      push(source.src);
      push(source.getAttribute('src'));
    }
    const direct = preferBestVideoUrl(candidates);
    if (direct) return direct;

    const poster = absoluteUrl(video.getAttribute('poster') || '');
    const idMatch = poster.match(/\/(?:ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb)\/(\d+)/i);
    if (idMatch) {
      const fromPage = preferBestVideoUrl(findVideoUrlsByMediaId(idMatch[1]));
      if (fromPage) return fromPage;
    }
    return '';
  }
  function imageUrlFrom(node) {
    const raw = node.currentSrc || node.getAttribute('src') || '';
    if (!raw || raw.startsWith('data:') || raw.startsWith('blob:')) return '';
    if (skipMediaPattern.test(raw)) return '';
    const url = absoluteUrl(raw);
    if (!isHttpUrl(url)) return '';
    return upgradeMediaUrl(url);
  }

  function findArticleRoot(post) {
    return post.querySelector('[data-article-body-html], .x-article-body') ||
      post.querySelector('[data-article-part="body"]') ||
      null;
  }

  function findArticleTitle(post) {
    const node = post.querySelector('[data-article-part="title"]');
    return ((node && node.textContent) || '').trim();
  }

  function findArticleCover(post) {
    const img = post.querySelector('[data-article-part="cover"] img');
    if (!img) return null;
    const url = imageUrlFrom(img);
    if (!url) return null;
    return { url: url, alt: img.getAttribute('alt') || 'Article cover image' };
  }

  function pushTextBlock(blocks, value) {
    const text = String(value || '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!text) return;
    const last = blocks[blocks.length - 1];
    if (last && last.type === 'text') last.text += '\n\n' + text;
    else blocks.push({ type: 'text', text: text });
  }

  function collectArticleBlocks(post) {
    const root = findArticleRoot(post);
    if (!root) return null;

    const blocks = [];
    const seen = new Set();
    const title = findArticleTitle(post);
    if (title) pushTextBlock(blocks, title);

    const cover = findArticleCover(post);
    if (cover && !seen.has(cover.url)) {
      seen.add(cover.url);
      blocks.push({ type: 'image', url: cover.url, alt: cover.alt });
    }

    const body = root.matches('[data-article-body-html], .x-article-body')
      ? root
      : (root.querySelector('[data-article-body-html], .x-article-body') || root);

    const handleElement = (el) => {
      if (!(el instanceof Element)) return;
      if (el.closest('.' + buttonClass + ', .xcopy-actions, .xcopy-ai-panel, .xcopy-ai-button')) return;
      if (el.matches('style, script, noscript, template')) return;

      if (el.matches('figure')) {
        const video = el.querySelector('video');
        if (video) {
          const url = findVideoUrl(video);
          if (url && !seen.has(url)) {
            seen.add(url);
            blocks.push({ type: 'video', url: url });
          }
          return;
        }
        const img = el.querySelector('img');
        if (img) {
          const url = imageUrlFrom(img);
          if (url && !seen.has(url)) {
            seen.add(url);
            blocks.push({ type: 'image', url: url, alt: img.getAttribute('alt') || '' });
          }
        }
        return;
      }

      if (el.matches('video')) {
        const url = findVideoUrl(el);
        if (url && !seen.has(url)) {
          seen.add(url);
          blocks.push({ type: 'video', url: url });
        }
        return;
      }

      if (el.matches('img')) {
        const url = imageUrlFrom(el);
        if (url && !seen.has(url)) {
          seen.add(url);
          blocks.push({ type: 'image', url: url, alt: el.getAttribute('alt') || '' });
        }
        return;
      }

      if (el.matches('p, h1, h2, h3, h4, h5, h6, blockquote, pre')) {
        pushTextBlock(blocks, el.textContent || '');
        return;
      }

      if (el.matches('ul, ol')) {
        for (const li of el.children) {
          if (li.matches('li')) pushTextBlock(blocks, '- ' + (li.textContent || '').trim());
        }
        return;
      }

      if (el.matches('li')) {
        pushTextBlock(blocks, '- ' + (el.textContent || '').trim());
        return;
      }

      for (const child of el.children) handleElement(child);
    };

    handleElement(body);

    if (!blocks.some((block) => block.type === 'text')) {
      const fallback = (body.textContent || '').replace(/\s+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
      if (fallback) pushTextBlock(blocks, fallback);
    }

    return blocks.length ? blocks : null;
  }

  function findMedia(post, body) {
    const scope = mediaScope(post, body);
    const seen = new Set();
    const images = [];
    const videos = [];

    for (const node of scope.querySelectorAll('img, video')) {
      if (node.closest('.' + buttonClass + ', .xcopy-actions, .xcopy-ai-panel, .xcopy-ai-button')) continue;
      if (node.closest('[data-article-part="body"], [data-article-body-html], .x-article-body')) continue;
      const quote = node.closest(quoteBlockSelector);
      if (quote && body && !quote.contains(body)) continue;
      if (quote && !body) continue;
      if (node.closest('[data-testid^="UserAvatar-Container-"], a[href$="/photo"]')) continue;

      if (node instanceof HTMLVideoElement) {
        const url = findVideoUrl(node);
        if (!url || seen.has(url)) continue;
        seen.add(url);
        videos.push({ url: url });
        continue;
      }

      const url = imageUrlFrom(node);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      images.push({ url: url, alt: node.getAttribute('alt') || '', dataUrl: '' });
    }
    return { images: images, videos: videos };
  }

  function findMediaAnchor(post, media) {
    const count = ((media && media.images && media.images.length) || 0) + ((media && media.videos && media.videos.length) || 0);
    if (!count) return null;
    const attachments = mediaScope(post, null);
    return attachments && attachments !== post ? attachments : post;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  }

  function blobToDataUrl(blob, budget) {
    if (!blob.type.startsWith('image/')) return Promise.resolve('');
    if (blob.size > maxImageBytes || blob.size > budget.remaining) return Promise.resolve('');
    budget.remaining -= blob.size;
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => resolve('');
      reader.readAsDataURL(blob);
    });
  }

  async function fetchViaBackground(url) {
    const response = await chrome.runtime.sendMessage({ type: 'xcopy:fetch-image', url: url });
    if (!response || !response.ok || !response.data) throw new Error('background fetch failed');
    const binary = atob(response.data);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new Blob([bytes], { type: response.mime || 'image/jpeg' });
  }

  async function toDataUrl(url, budget) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), fetchTimeout);
    try {
      let blob;
      try {
        blob = await fetchViaBackground(url);
      } catch {
        const response = await fetch(url, { mode: 'cors', credentials: 'omit', signal: controller.signal });
        if (!response.ok) return '';
        blob = await response.blob();
      }
      return await blobToDataUrl(blob, budget);
    } catch {
      return '';
    } finally {
      clearTimeout(timer);
    }
  }

  async function resolveImages(images) {
    const budget = { remaining: maxTotalBytes };
    return Promise.all(images.map(async (image) => ({
      ...image,
      dataUrl: await toDataUrl(image.url, budget)
    })));
  }

  function blocksFromPost(text, images, videos) {
    const blocks = [];
    if (text) blocks.push({ type: 'text', text: text });
    for (const image of images || []) blocks.push({ type: 'image', url: image.url, alt: image.alt || '' });
    for (const video of videos || []) {
      if (video && video.url) blocks.push({ type: 'video', url: video.url });
    }
    return blocks;
  }

  function buildHtml(blocks, resolvedImages) {
    const dataUrls = new Map((resolvedImages || []).map((image) => [image.url, image.dataUrl || '']));
    const parts = [];
    for (const block of blocks || []) {
      if (block.type === 'text') {
        for (const paragraph of String(block.text || '').split(/\n{2,}/).filter(Boolean)) {
          parts.push('<p>' + escapeHtml(paragraph).replaceAll('\n', '<br>') + '</p>');
        }
        continue;
      }
      if (block.type === 'image') {
        const dataUrl = dataUrls.get(block.url) || '';
        if (!dataUrl) continue;
        parts.push('<p><img src="' + escapeHtml(dataUrl) + '" alt="' + escapeHtml(block.alt || '') + '"></p>');
        continue;
      }
      if (block.type === 'video' && block.url) {
        parts.push('<p>' + escapeHtml(block.url) + '</p>');
      }
    }
    return '<div>' + parts.join('') + '</div>';
  }

  function buildPlainText(blocks) {
    const parts = [];
    for (const block of blocks || []) {
      if (block.type === 'text' && block.text) parts.push(block.text);
      else if (block.type === 'video' && block.url) parts.push(block.url);
    }
    return parts.join('\n\n');
  }

  async function writeClipboard(blocks) {
    const list = Array.isArray(blocks) ? blocks : [];
    const images = list.filter((block) => block.type === 'image');
    const plain = buildPlainText(list);
    if (!images.length || typeof ClipboardItem === 'undefined') {
      await navigator.clipboard.writeText(plain);
      return { rich: false, embedded: 0, videos: list.filter((block) => block.type === 'video').length };
    }
    const resolved = await resolveImages(images.map((image) => ({
      url: image.url,
      alt: image.alt || '',
      dataUrl: ''
    })));
    const embedded = resolved.filter((image) => image.dataUrl).length;
    try {
      await navigator.clipboard.write([new ClipboardItem({
        'text/plain': new Blob([plain], { type: 'text/plain' }),
        'text/html': new Blob([buildHtml(list, resolved)], { type: 'text/html' })
      })]);
      return {
        rich: true,
        embedded: embedded,
        videos: list.filter((block) => block.type === 'video').length
      };
    } catch {
      await navigator.clipboard.writeText(plain);
      return { rich: false, embedded: 0, videos: list.filter((block) => block.type === 'video').length };
    }
  }

  async function resolvePostText(post) {
    const articleBlocks = collectArticleBlocks(post);
    if (articleBlocks) {
      return buildPlainText(articleBlocks.filter((block) => block.type === 'text')).trim();
    }

    const body = findBody(post);
    const visible = body ? readText(body, { expandLinks: true }) : '';
    if (!visible) return '';
    let text = visible;
    const showMore = findPostShowMore(post, body);
    try {
      const full = await fetchFullText(post);
      const fullFits = full && looksLikeSamePost(visible, full);
      if (fullFits && (compact(full).length > compact(visible).length || !showMore)) {
        text = full;
      } else if (showMore) {
        const expanded = await expandAndRead(post, body);
        if (expanded && compact(expanded).length > compact(visible).length) text = expanded;
        else if (fullFits) text = full;
      } else if (fullFits) {
        text = full;
      }
    } catch {
      // Keep the visible text when full-text lookup fails.
    }
    return text.trim();
  }

  function uiLocale() {
    try {
      return chrome.i18n.getUILanguage().replace('-', '_');
    } catch {
      return 'zh_CN';
    }
  }

  function closeAiPanel(state) {
    state.panel?.remove();
    state.panel = null;
  }

  function placeActions(post, state, body, media) {
    const articleRoot = findArticleRoot(post);
    const anchor = body || articleRoot || findMediaAnchor(post, media) || post;
    if (!anchor) return;
    if (anchor === post) {
      if (state.actions.parentElement !== post) post.append(state.actions);
    } else if (anchor.nextElementSibling !== state.actions) {
      anchor.after(state.actions);
    }
    if (state.panel && state.panel.previousElementSibling !== state.actions) {
      state.actions.after(state.panel);
    }
  }

  function showAiStatus(state, message, { settingsLink = false } = {}) {
    closeAiPanel(state);
    const panel = document.createElement('div');
    panel.className = 'xcopy-ai-panel';
    const header = document.createElement('div');
    header.className = 'xcopy-ai-panel-header';
    header.innerHTML = `<span>${t('ai_reply')}</span>`;
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'xcopy-ai-panel-close';
    close.textContent = t('ai_reply_close');
    close.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      closeAiPanel(state);
    });
    header.append(close);
    const status = document.createElement('p');
    status.className = 'xcopy-ai-panel-status';
    if (settingsLink) {
      status.append(document.createTextNode(message + ' '));
      const link = document.createElement('a');
      link.href = '#';
      link.textContent = t('ai_reply_open_settings');
      link.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        chrome.runtime.sendMessage({ type: 'xcopy:open-options' }).catch(() => {});
      });
      status.append(link);
    } else {
      status.textContent = message;
    }
    panel.append(header, status);
    state.panel = panel;
    state.actions.after(panel);
  }

  function showAiReplies(state, post, replies) {
    closeAiPanel(state);
    const panel = document.createElement('div');
    panel.className = 'xcopy-ai-panel';
    const header = document.createElement('div');
    header.className = 'xcopy-ai-panel-header';
    const title = document.createElement('span');
    title.textContent = t('ai_reply_pick');
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'xcopy-ai-panel-close';
    close.textContent = t('ai_reply_close');
    close.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      closeAiPanel(state);
    });
    header.append(title, close);
    const list = document.createElement('ul');
    list.className = 'xcopy-ai-panel-list';
    for (const reply of replies) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'xcopy-ai-option';
      button.textContent = reply;
      button.addEventListener('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        button.disabled = true;
        try {
          await navigator.clipboard.writeText(reply);
          const filled = await fillReplyComposer(post, reply);
          showAiStatus(state, filled ? t('ai_reply_filled') : t('ai_reply_copied_only'));
          state.aiButton.dataset.feedback = 'success';
          state.aiButton.textContent = filled ? t('ai_reply_filled') : t('ai_reply_copied');
          setTimeout(() => {
            if (!state.aiButton.isConnected) return;
            delete state.aiButton.dataset.feedback;
            state.aiButton.textContent = t('ai_reply');
          }, 1600);
        } catch {
          showAiStatus(state, t('ai_reply_error'));
        }
      });
      item.append(button);
      list.append(item);
    }
    panel.append(header, list);
    state.panel = panel;
    state.actions.after(panel);
  }

  function findReplyTrigger(post) {
    const nodes = [...post.querySelectorAll('[data-testid="reply"], button, [role="button"], a')];
    return nodes.find((node) => {
      if (node.closest(postSelector) !== post) return false;
      if (node.closest('.xcopy-actions, .xcopy-ai-panel')) return false;
      if (node.dataset.testid === 'reply') return true;
      const label = ((node.getAttribute('aria-label') || '') + ' ' + (node.textContent || '')).toLowerCase();
      return /\breply\b|回复|回覆|コメント/.test(label);
    }) || null;
  }

  function findComposerEditor() {
    const selectors = [
      '[data-testid="tweetTextarea_0"]',
      '[data-testid="tweetTextarea_1"]',
      'div[role="textbox"][contenteditable="true"]',
      'div.public-DraftEditor-content[contenteditable="true"]'
    ];
    const dialogs = [...document.querySelectorAll('[role="dialog"], [data-testid="mask"], [aria-modal="true"]')];
    const scopes = dialogs.length ? dialogs : [document];
    for (const scope of scopes) {
      for (const selector of selectors) {
        const editor = scope.querySelector(selector);
        if (editor && editor.isContentEditable !== false) return editor;
      }
    }
    return document.querySelector(selectors.join(','));
  }

  async function waitForComposer(timeout = 2500) {
    const startAt = Date.now();
    while (Date.now() - startAt < timeout) {
      const editor = findComposerEditor();
      if (editor) return editor;
      await delay(120);
    }
    return null;
  }

  function setEditorText(editor, text) {
    editor.focus();
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(editor);
    selection?.removeAllRanges();
    selection?.addRange(range);
    let ok = false;
    try {
      ok = document.execCommand('insertText', false, text);
    } catch {
      ok = false;
    }
    if (!ok) {
      editor.textContent = text;
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    } else {
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    }
  }

  async function fillReplyComposer(post, text) {
    // Open X's reply composer only. Never click Post / Reply send.
    const trigger = findReplyTrigger(post);
    if (trigger) {
      trigger.click();
    }
    const editor = await waitForComposer();
    if (!editor) return false;
    setEditorText(editor, text);
    return true;
  }

  function createAiButton(post) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'xcopy-ai-button';
    button.textContent = t('ai_reply');
    let feedbackTimer;

    button.addEventListener('click', async (event) => {
      event.preventDefault();
      event.stopPropagation();
      const state = states.get(post);
      if (!state) return;
      clearTimeout(feedbackTimer);
      button.disabled = true;
      button.textContent = t('ai_reply_generating');
      showAiStatus(state, t('ai_reply_generating'));
      try {
        const text = await resolvePostText(post);
        if (!text) {
          showAiStatus(state, t('empty_body'));
          button.dataset.feedback = 'error';
          button.textContent = t('empty_body');
          return;
        }
        const response = await chrome.runtime.sendMessage({
          type: 'xcopy:ai-reply',
          text,
          locale: uiLocale()
        });
        if (!response?.ok) {
          const needSettings = response?.needSettings || String(response?.error || '').startsWith('MISSING_API_KEY');
          showAiStatus(
            state,
            needSettings ? t('ai_reply_need_settings') : (response?.error || t('ai_reply_error')),
            { settingsLink: needSettings }
          );
          button.dataset.feedback = 'error';
          button.textContent = needSettings ? t('ai_reply_need_settings') : t('ai_reply_error');
          return;
        }
        const replies = Array.isArray(response.replies) ? response.replies.filter(Boolean) : [];
        if (!replies.length) {
          showAiStatus(state, t('ai_reply_empty'));
          button.dataset.feedback = 'error';
          button.textContent = t('ai_reply_empty');
          return;
        }
        showAiReplies(state, post, replies);
        button.dataset.feedback = 'success';
        button.textContent = t('ai_reply');
      } catch (error) {
        showAiStatus(state, t('ai_reply_error'));
        button.dataset.feedback = 'error';
        button.textContent = t('ai_reply_error');
      } finally {
        if (button.isConnected) {
          button.disabled = false;
          feedbackTimer = setTimeout(() => {
            delete button.dataset.feedback;
            if (button.isConnected) button.textContent = t('ai_reply');
          }, button.dataset.feedback === 'success' ? 1200 : 3000);
        }
      }
    });
    return button;
  }

  function createButton(post) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = buttonClass;
    let feedbackTimer;

    button.addEventListener('click', async (event) => {
      event.preventDefault();
      event.stopPropagation();
      const body = findBody(post);
      const state = states.get(post);
      const articleBlocks = collectArticleBlocks(post);
      const media = articleBlocks ? { images: [], videos: [] } : findMedia(post, body);
      const visible = body ? readText(body, { expandLinks: true }) : '';
      if (!articleBlocks && !visible && !media.images.length && !media.videos.length) return;

      let text = visible;
      const showMore = findPostShowMore(post, body);
      const mediaCount = articleBlocks
        ? articleBlocks.filter((block) => block.type === 'image' || block.type === 'video').length
        : media.images.length + media.videos.length;

      clearTimeout(feedbackTimer);
      button.disabled = true;
      button.textContent = mediaCount ? t('copying_images') : t('copying');
      let feedback = 'success';
      let message = t('copied');
      try {
        let blocks = articleBlocks;
        if (!blocks) {
          const full = await fetchFullText(post);
          const fullFits = full && looksLikeSamePost(visible, full);
          if (fullFits && (compact(full).length > compact(visible).length || !showMore)) {
            text = full;
          } else if (showMore) {
            const expanded = await expandAndRead(post, body);
            if (expanded && compact(expanded).length > compact(visible).length) text = expanded;
            else if (fullFits) text = full;
          } else if (fullFits) {
            text = full;
          }
          blocks = blocksFromPost(text, media.images, media.videos);
        }
        if (!blocks.length) throw new Error('empty');
        const result = await writeClipboard(blocks);
        const imageCount = blocks.filter((block) => block.type === 'image').length;
        const videoCount = result.videos || blocks.filter((block) => block.type === 'video').length;
        if (result.embedded) {
          message = videoCount
            ? t('copied_images_videos', String(result.embedded), String(videoCount))
            : t('copied_images', result.embedded);
        } else if (videoCount) {
          message = t('copied_videos', String(videoCount));
        } else if (imageCount) {
          message = t('copied');
        }
      } catch {
        feedback = 'error';
        message = t('copy_error');
      }
      if (!button.isConnected) return;
      button.disabled = false;
      button.dataset.feedback = feedback;
      button.textContent = message;
      feedbackTimer = setTimeout(() => {
        delete button.dataset.feedback;
        if (button.isConnected) button.textContent = state.status || t('copy_full');
      }, feedback === 'success' ? 1600 : 3000);
    });
    return button;
  }

  function updatePost(post) {
    const body = findBody(post);
    const articleBlocks = collectArticleBlocks(post);
    const media = articleBlocks ? { images: [], videos: [] } : findMedia(post, body);
    const mediaCount = articleBlocks
      ? articleBlocks.filter((block) => block.type === 'image' || block.type === 'video').length
      : media.images.length + media.videos.length;
    let state = states.get(post);
    if (!body && !articleBlocks && !mediaCount) {
      state?.actions?.remove();
      state?.panel?.remove();
      states.delete(post);
      return;
    }
    if (!state) {
      const button = createButton(post);
      const aiButton = createAiButton(post);
      const actions = document.createElement('div');
      actions.className = 'xcopy-actions';
      actions.append(button, aiButton);
      state = { button, aiButton, actions, panel: null, pendingText: null, status: null };
      states.set(post, state);
    }

    const showMore = body ? findShowMore(body) : null;
    const text = articleBlocks
      ? buildPlainText(articleBlocks.filter((block) => block.type === 'text'))
      : (body ? readText(body, { showMore }) : '');
    const canCopy = Boolean(text || mediaCount);
    const status = !canCopy ? t('empty_body') :
      mediaCount ? t('copy_full_images') : t('copy_full');
    if (state.status !== status) {
      state.status = status;
      delete state.button.dataset.feedback;
      state.button.disabled = !canCopy;
      state.button.textContent = status;
    }
    state.aiButton.disabled = !canCopy;
    placeActions(post, state, body, media);
  }

  function queuePost(post) {
    if (!post) return;
    queuedPosts.add(post);
    if (!frame) {
      frame = requestAnimationFrame(() => {
        const posts = [...queuedPosts];
        queuedPosts.clear();
        frame = 0;
        for (const post of posts) {
          if (post.isConnected) updatePost(post);
        }
      });
    }
  }

  function inspectAdded(element) {
    if (element.matches(postSelector)) queuePost(element);
    for (const post of element.querySelectorAll(postSelector)) queuePost(post);
    if (element.matches(bodySelector) && !element.closest(postSelector)) queuePost(element);
    for (const body of element.querySelectorAll(bodySelector)) {
      if (!body.closest(postSelector) || states.has(body)) queuePost(body);
    }
  }

  const observer = new MutationObserver((mutations) => {
    for (const { target, addedNodes } of mutations) {
      const element = target instanceof Element ? target : target.parentElement;
      if (!element || element.closest('.' + buttonClass + ', .xcopy-actions, .xcopy-ai-panel, .xcopy-ai-button')) continue;
      queuePost(element.closest(postSelector) || element.closest(bodySelector));
      for (const node of addedNodes) {
        if (node instanceof Element && !node.matches('.' + buttonClass + ', .xcopy-actions, .xcopy-ai-panel, .xcopy-ai-button')) inspectAdded(node);
      }
    }
  });

  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  inspectAdded(document.body);

  globalThis.xcopyPosts = {
    postSelector,
    findBody,
    findShowMore,
    copyableUrl,
    readText,
    isExpanding(post) {
      return states.get(post)?.pendingText != null;
    }
  };

  chrome.runtime.onMessage.addListener((request, _sender, reply) => {
    if (request?.type === 'xcopy:status') reply({ active: true });
  });
})();
