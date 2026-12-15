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

  function findMedia(post, body) {
    const scope = mediaScope(post, body);
    const seen = new Set();
    const items = [];

    for (const node of scope.querySelectorAll('img, video')) {
      const quote = node.closest(quoteBlockSelector);
      if (quote && body && !quote.contains(body)) continue;
      if (quote && !body) continue;
      if (node.closest('[data-testid^="UserAvatar-Container-"], a[href$="/photo"]')) continue;

      const raw = node instanceof HTMLVideoElement
        ? node.currentSrc || node.getAttribute('poster') || ''
        : node.currentSrc || node.getAttribute('src') || '';
      if (!raw || raw.startsWith('data:') || raw.startsWith('blob:')) continue;
      if (skipMediaPattern.test(raw)) continue;

      let url;
      try {
        url = upgradeMediaUrl(new URL(raw, location.origin).href);
      } catch {
        continue;
      }
      if (seen.has(url)) continue;
      seen.add(url);
      items.push({ url, alt: node.getAttribute('alt') || '', dataUrl: '' });
    }
    return items;
  }

  // For posts without text, put the button after the attachments block.
  function findMediaAnchor(post, media) {
    if (!media.length) return null;
    const attachments = mediaScope(post, null);
    return attachments && attachments !== post ? attachments : post;
  }

  function escapeHtml(value) {
    return String(value ?? '')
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
    const response = await chrome.runtime.sendMessage({ type: 'xcopy:fetch-image', url });
    if (!response?.ok || !response.data) throw new Error('background fetch failed');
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

  // Inline the pictures when the CDN allows it, otherwise keep the remote link.
  async function resolveImages(images) {
    const budget = { remaining: maxTotalBytes };
    return Promise.all(images.map(async (image) => ({
      ...image,
      dataUrl: await toDataUrl(image.url, budget)
    })));
  }

  function buildHtml(text, images) {
    const paragraphs = text.split(/\n{2,}/).filter(Boolean)
      .map((block) => `<p>${escapeHtml(block).replaceAll('\n', '<br>')}</p>`).join('');
    const pictures = images
      .map((image) => `<p><img src="${escapeHtml(image.dataUrl || image.url)}" alt="${escapeHtml(image.alt)}"></p>`)
      .join('');
    return `<div>${paragraphs}${pictures}</div>`;
  }

  function buildPlainText(text, images) {
    if (!images.length) return text;
    const urls = images.map((image) => image.url).join('\n');
    return text ? `${text}\n\n${urls}` : urls;
  }

  async function writeClipboard(text, images) {
    if (!images.length || typeof ClipboardItem === 'undefined') {
      await navigator.clipboard.writeText(text);
      return { rich: false, embedded: 0 };
    }
    const resolved = await resolveImages(images);
    const embedded = resolved.filter((image) => image.dataUrl).length;
    try {
      await navigator.clipboard.write([new ClipboardItem({
        'text/plain': new Blob([text], { type: 'text/plain' }),
        'text/html': new Blob([buildHtml(text, resolved)], { type: 'text/html' })
      })]);
      return { rich: true, embedded };
    } catch {
      // Rich clipboard is refused, so fall back to plain text with image links.
      await navigator.clipboard.writeText(text);
      return { rich: false, embedded: 0 };
    }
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
      if (body && findShowMore(body)) {
        queuePost(post);
        return;
      }

      const state = states.get(post);
      if (body && state.pendingText !== null && state.pendingText === readText(body)) return;

      const text = body ? readText(body, { expandLinks: true }) : '';
      const images = findMedia(post, body);
      if (!text && !images.length) return;

      clearTimeout(feedbackTimer);
      button.disabled = true;
      button.textContent = images.length ? t('copying_images') : t('copying');
      let feedback = 'success';
      let message = t('copied');
      try {
        const result = await writeClipboard(buildPlainText(text, images), images);
        if (images.length) {
          message = result.rich
            ? (result.embedded ? t('copied_images', images.length) : t('copied_image_links', images.length))
            : t('copied_image_links', images.length);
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
    const media = findMedia(post, body);
    let state = states.get(post);
    if (!body && !media.length) {
      state?.button.remove();
      states.delete(post);
      return;
    }
    if (!state) {
      state = { button: createButton(post), pendingText: null, status: null };
      states.set(post, state);
    }

    const showMore = body ? findShowMore(body) : null;
    const text = body ? readText(body, { showMore }) : '';
    // Some versions of X use a link to the detail page for this control.
    const navigates = showMore?.matches('a[href]:not([href="#"])');
    if (showMore && state.pendingText === null) {
      state.pendingText = text;
    } else if (!showMore && state.pendingText !== text) {
      state.pendingText = null;
    }

    const ready = !navigates && !showMore && state.pendingText === null;
    const canCopy = Boolean(text || media.length);
    const status = navigates ? t('open_post') :
      showMore || state.pendingText !== null ? t('waiting_expansion') :
      !canCopy ? t('empty_body') :
      media.length ? t('copy_full_images') : t('copy_full');
    if (state.status !== status) {
      state.status = status;
      delete state.button.dataset.feedback;
      state.button.disabled = !ready || !canCopy;
      state.button.textContent = status;
    }
    const anchor = body || findMediaAnchor(post, media);
    if (anchor) {
      if (anchor === post) {
        if (state.button.parentElement !== post) post.append(state.button);
      } else if (anchor.nextElementSibling !== state.button) {
        anchor.after(state.button);
      }
    }

    if (showMore && !navigates && !showMore.matches(':disabled, [aria-disabled="true"]') &&
        attemptedExpansions.get(showMore) !== text) {
      attemptedExpansions.set(showMore, text);
      showMore.click();
    }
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
      if (!element || element.closest('.' + buttonClass)) continue;
      queuePost(element.closest(postSelector) || element.closest(bodySelector));
      for (const node of addedNodes) {
        if (node instanceof Element && !node.matches('.' + buttonClass)) inspectAdded(node);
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
