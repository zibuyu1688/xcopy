(() => {
  const { postSelector, findBody, findShowMore, copyableUrl, readText, isExpanding } = globalThis.xcopyPosts;
  const pollInterval = 500;
  const idleLimit = 16;
  const handlePattern = /^[a-z\d_]{1,15}$/i;
  const reservedPaths = new Set(['home', 'explore', 'search', 'notifications', 'messages', 'settings',
    'i', 'compose', 'intent', 'share', 'login', 'logout', 'signup', 'tos', 'privacy', 'download', 'jobs']);
  const activity = { replyCount: 'reply', repostCount: 'retweet, unretweet', likeCount: 'like, unlike',
    bookmarkCount: 'bookmark, removeBookmark', viewCount: 'analytics' };
  // X/Twitter status and article IDs are snowflakes: the high 42 bits are milliseconds
  // since 2010-11-04. Decoding them gives an exact time even when the UI only shows "5h".
  const snowflakeEpoch = 1288834974657n;
  const dayMs = 86400000;
  const dateScopedTabs = new Set(['posts', 'with_replies', 'media', 'articles']);
  let job;

  function text(element) {
    return element?.textContent.trim() || '';
  }

  function publishedTime(id) {
    if (!/^\d{15,20}$/.test(id || '')) return 0;
    try {
      const ms = Number((BigInt(id) >> 22n) + snowflakeEpoch);
      return Number.isFinite(ms) && ms > 0 ? ms : 0;
    } catch {
      return 0;
    }
  }

  function publishedLabel(ms) {
    return ms ? new Date(ms).toISOString() : '';
  }

  function itemTime(item) {
    const fromField = Date.parse(item?.publishedAt || '');
    return Number.isFinite(fromField) ? fromField : publishedTime(item?.id);
  }

  function withinRange(item, target) {
    if (!target?.maxAgeMs) return true;
    const ms = itemTime(item);
    return !ms || ms >= target.cutoff;
  }

  function webUrl(value) {
    if (!value || !URL.canParse(value, location.origin)) return '';
    const url = new URL(value, location.origin);
    return /^(https?):$/.test(url.protocol) ? url.href : '';
  }

  function profilePage() {
    const [handle, tab, extra] = location.pathname.split('/').filter(Boolean);
    if (!handlePattern.test(handle || '') || reservedPaths.has(handle.toLowerCase()) || extra ||
        (tab && !['with_replies', 'media', 'likes', 'articles'].includes(tab))) return null;
    return { handle, tab: tab || 'posts', url: new URL('/' + handle, location.origin).href };
  }

  function articleCard(link) {
    let node = link;
    for (let depth = 0; node && node !== document.body && depth < 5; depth += 1) {
      if (node.querySelector?.('img[alt*="Article cover" i]')) return node;
      node = node.parentElement;
    }
    return link.parentElement || link;
  }

  function readArticleCard(card, article) {
    const cover = card.querySelector('img[alt*="Article cover" i]') || card.querySelector('img');
    const titleNode = card.querySelector('h1, h2, h3, [data-article-part="title"]');
    let byline = '';
    for (const node of card.querySelectorAll('span, div')) {
      const value = text(node);
      if (value && value.length < 40 && /\b\d+\s*min\b/i.test(value)) {
        byline = value;
        break;
      }
    }
    const teaser = [...card.querySelectorAll('p, [dir="auto"]')]
      .map(text)
      .find((value) => value && value !== titleNode && !value.startsWith('@') && !/\bmin\b/i.test(value)) || '';
    return {
      id: article.id,
      url: article.url,
      type: 'article',
      authorHandle: '@' + article.handle,
      authorName: '',
      title: text(titleNode),
      byline,
      teaser,
      cover: webUrl(cover?.currentSrc || cover?.getAttribute('src') || ''),
      publishedAt: article.publishedAt || '',
      content: '',
      contentComplete: false,
      media: []
    };
  }

  function findStatus(card) {
    const localLinks = [...card.querySelectorAll('a[href*="/status/"]')].filter((a) => a.closest(postSelector) === card);
    const link = localLinks.find((a) => a.querySelector('time') || /-time$/.test(a.id)) ||
      localLinks.find((a) => a.closest('[data-testid="User-Name"]')) ||
      localLinks.find((a) => /^\/[a-z\d_]+\/status\/\d+\/?$/i.test(a.pathname));
    const match = link?.pathname.match(/^\/([a-z\d_]+)\/status\/(\d+)\/?$/i);
    if (!match || !['x.com', 'twitter.com'].includes(link.hostname)) return null;
    return { link, handle: match[1], id: match[2], url: link.origin + link.pathname.replace(/\/$/, '') };
  }

  function metric(card, aliases) {
    const selector = aliases.split(', ').map((id) => `[data-testid="${id}"]`).join(', ');
    const action = aliases.split(', ')[0];
    const element = card.querySelector(selector) ||
      card.querySelector(`[data-engagement-action="${action}"]`) ||
      (action === 'analytics' ? card.querySelector('a[href$="/analytics"]') : null);
    if (!element) return '';
    return text(element.querySelector('[data-testid="app-text-transition-container"]')) || text(element) ||
      element.getAttribute('aria-label')?.match(/\d[\d.,\s]*[KMB万亿]?/i)?.[0].trim() || '';
  }

  function readPost(card, status) {
    const body = findBody(card);
    const showMore = body && findShowMore(body);
    const time = status.link.querySelector('time') || card.querySelector('time');
    const author = card.querySelector('[data-testid="User-Name"]');
    const authorLink = [...card.querySelectorAll('a[href]')].find((link) =>
      link.pathname.toLowerCase() === '/' + status.handle.toLowerCase() &&
      text(link) && !text(link).startsWith('@') && link.closest(postSelector) === card);
    const name = [...(author?.querySelectorAll('span') || [])].map(text)
      .find((value) => value && !value.startsWith('@'));
    const links = body ? [...body.querySelectorAll('a[href]')]
      .filter((a) => a !== showMore)
      .map((a) => copyableUrl(a) || webUrl(a.getAttribute('href'))).filter(Boolean) : [];
    const media = [...card.querySelectorAll('img, video')]
      .filter((item) => item.closest(postSelector) === card)
      .map((item) => item.currentSrc || item.getAttribute('src') || item.getAttribute('poster'))
      .map(webUrl).filter((url) => url && !/\/(profile_images|emoji|profile_banners)\//.test(url));
    const counts = Object.fromEntries(Object.entries(activity).map(([key, id]) => [key, metric(card, id)]));

    return {
      id: status.id,
      url: status.url,
      authorName: name || text(authorLink),
      authorHandle: '@' + status.handle,
      content: body ? readText(body, { showMore, expandLinks: true }) : '',
      contentComplete: !showMore && !isExpanding(card),
      links: [...new Set(links)],
      linksText: [...new Set(links)].join('\n'),
      publishedAt: time?.getAttribute('datetime') || publishedLabel(publishedTime(status.id)),
      publishedLabel: text(time || status.link),
      ...counts,
      media: [...new Set(media)]
    };
  }

  function readProfile(page) {
    if (!page) return null;
    const root = document.querySelector('[data-testid="primaryColumn"]') || document.querySelector('main') || document.body;
    const isHeader = (node) => !node.closest(postSelector) && !node.closest('aside, [role="complementary"]');
    const find = (selector) => [...root.querySelectorAll(selector)].find(isHeader);
    const matchingLink = (...paths) => [...root.querySelectorAll('a[href]')].find((a) =>
      isHeader(a) && paths.some((path) => a.pathname.toLowerCase() === '/' + page.handle.toLowerCase() + '/' + path));
    const nameBlock = find('[data-testid="UserName"], [data-testid="User-Name"], [id$="-user-name"]');
    const name = nameBlock && [...nameBlock.querySelectorAll('span')].map(text).find((value) =>
      value && !value.startsWith('@') && !value.includes('@' + page.handle));
    const heading = find('h2');
    const website = find('[data-testid="UserUrl"]');
    const websiteLink = website?.matches('a[href]') ? website : website?.querySelector('a[href]');
    const avatar = find('[data-testid^="UserAvatar-Container-"] img, a[href$="/photo"] img');
    const banner = find('[data-testid="UserProfileHeader_Items"] img[src*="/profile_banners/"], img[src*="/profile_banners/"]');
    const bio = find('[data-testid="UserDescription"], [id$="-user-description"], [id$="-bio"]');
    const following = matchingLink('following');
    const followers = matchingLink('followers', 'verified_followers');

    return {
      name: name || text(heading) || text(nameBlock).split(/\s*@/)[0] || '',
      handle: '@' + page.handle,
      url: page.url,
      bio: bio ? readText(bio, { expandLinks: true }) : '',
      location: text(find('[data-testid="UserLocation"]')),
      website: websiteLink ? copyableUrl(websiteLink) || webUrl(websiteLink.href) : '',
      joined: text(find('[data-testid="UserJoinDate"]')),
      following: text(following?.querySelector('span')) || text(following),
      followers: text(followers?.querySelector('span')) || text(followers),
      avatar: webUrl(avatar?.currentSrc || avatar?.src),
      banner: webUrl(banner?.currentSrc || banner?.src)
    };
  }

  function collectArticles(target) {
    const seen = new Set();
    const links = [...document.querySelectorAll('a[href*="/article/"]'),
      ...document.querySelectorAll('a[href*="/status/"]')];
    for (const link of links) {
      if (!['x.com', 'twitter.com'].includes(link.hostname)) continue;
      const match = link.pathname.match(/^\/([a-z\d_]+)\/(article|status)\/(\d+)/i);
      if (!match || (target.page && match[1].toLowerCase() !== target.page.handle.toLowerCase())) continue;
      if (seen.has(match[3])) continue;
      seen.add(match[3]);
      const ms = publishedTime(match[3]);
      if (ms) {
        target.lastSeenMs = ms;
        target.lastSeenId = match[3];
      }
      if (target.articles.has(match[3])) continue;
      if (target.maxAgeMs && ms && ms < target.cutoff) continue;
      target.articles.set(match[3], readArticleCard(articleCard(link), {
        id: match[3], handle: match[1], publishedAt: publishedLabel(ms),
        url: link.origin + '/' + match[1] + '/' + match[2].toLowerCase() + '/' + match[3]
      }));
    }
  }

  function collect(target) {
    if (target.page?.tab === 'articles') {
      collectArticles(target);
    } else {
      for (const card of document.querySelectorAll(postSelector)) {
        const status = findStatus(card);
        if (!status || (target.page && status.handle.toLowerCase() !== target.page.handle.toLowerCase())) continue;
        const ms = publishedTime(status.id);
        if (ms) {
          target.lastSeenMs = ms;
          target.lastSeenId = status.id;
        }
        if (target.maxAgeMs && ms && ms < target.cutoff) continue;
        const previous = target.posts.get(status.id);
        if (previous?.contentComplete && previous.content) continue;
        const post = readPost(card, status);
        if (!previous || post.contentComplete || post.content.length > previous.content.length) {
          target.posts.set(status.id, post);
        }
      }
    }
    const profile = readProfile(target.page);
    if (profile) {
      target.profile ||= {};
      for (const [key, value] of Object.entries(profile)) {
        if (value || !(key in target.profile)) target.profile[key] = value;
      }
    }
  }

  function pause() {
    return new Promise((resolve) => setTimeout(resolve, pollInterval));
  }

  function itemCount(target) {
    return target.page?.tab === 'articles' ? target.articles.size : target.posts.size;
  }

  // The timeline is newest-first, so once the last loaded item is older than the
  // cutoff there is nothing more worth scrolling for (pinned posts do not matter).
  function reachedDateBoundary(target) {
    if (!target.maxAgeMs || !dateScopedTabs.has(target.page?.tab || 'posts')) return false;
    return Boolean(target.lastSeenMs && target.lastSeenMs < target.cutoff);
  }

  function listenArticles(target) {
    return new Promise((resolve) => {
      const total = target.articles.size;
      let done = 0;
      let active = true;
      target.articleFetch = { done: 0, total };
      const finish = () => {
        if (!active) return;
        active = false;
        chrome.runtime.onMessage.removeListener(listener);
        delete target.articleFetch;
        resolve();
      };
      const listener = (message) => {
        if (!active) return;
        if (message?.type === 'xcopy:article-body') {
          const article = target.articles.get(message.id);
          if (article && message.body) {
            article.title = message.body.title || article.title;
            article.byline = message.body.byline || article.byline;
            article.cover = message.body.cover || article.cover;
            article.content = message.body.text;
            article.contentComplete = true;
            article.links = message.body.links || [];
            article.media = message.body.images || [];
          }
          done = message.done || done + 1;
          target.articleFetch = { done, total };
        } else if (message?.type === 'xcopy:article-done') {
          finish();
        }
      };
      chrome.runtime.onMessage.addListener(listener);
      const items = [...target.articles.values()]
        .filter((article) => !article.contentComplete)
        .map((article) => ({ id: article.id, url: article.url }));
      if (!items.length) {
        finish();
        return;
      }
      chrome.runtime.sendMessage({ type: 'xcopy:fetch-articles', items }).catch(finish);
      setTimeout(finish, Math.max(20000, items.length * 12000));
    });
  }

  async function run(target) {
    const scroll = document.scrollingElement || document.documentElement;
    const startTop = scroll.scrollTop;
    const startPath = location.pathname;
    const limit = target.scrollCount || 0;
    let scrolled = 0;
    let finish = 'loaded';

    try {
      if (!target.loadedOnly) window.scrollTo({ top: 0, behavior: 'instant' });
      await pause();
      let idle = 0;
      while (location.pathname === startPath) {
        const count = itemCount(target);
        collect(target);
        if (target.stopped) {
          finish = 'stopped';
          break;
        }
        if (target.loadedOnly) break;
        if (reachedDateBoundary(target)) {
          finish = 'date-range';
          break;
        }
        if (limit && scrolled >= limit) {
          finish = 'scrolled';
          break;
        }
        const before = scroll.scrollTop;
        window.scrollBy({ top: Math.max(240, innerHeight * 0.8), behavior: 'instant' });
        if (limit) scrolled += 1;
        await pause();
        idle = scroll.scrollTop <= before + 1 && itemCount(target) === count ? idle + 1 : 0;
        if (idle >= idleLimit) {
          finish = 'no-more-loaded';
          break;
        }
      }

      if (location.pathname === startPath) {
        collect(target);
      } else {
        finish = 'page-changed';
      }
      if (target.page?.tab === 'articles' && target.articles.size) {
        await listenArticles(target);
        target.articleCount = target.articles.size;
      }
      target.finish = finish;
      target.state = 'complete';
      target.scrapedAt = new Date().toISOString();
    } catch {
      target.state = 'error';
      target.finish = 'error';
    } finally {
      if (!target.loadedOnly && location.pathname === startPath) {
        window.scrollTo({ top: startTop, behavior: 'instant' });
      }
    }
  }

  function summary() {
    const page = profilePage();
    const isArticles = job?.page?.tab === 'articles';
    const items = isArticles ? [...(job?.articles?.values() || [])] : [...(job?.posts?.values() || [])];
    const count = items.filter((item) => withinRange(item, job || {})).length;
    return {
      profile: page,
      state: job?.state || 'idle',
      count,
      hasResult: Boolean(job?.state !== 'running' && (count || job?.profile)),
      subject: job?.page ? '@' + job.page.handle : '',
      finish: job?.finish,
      isArticles,
      days: job?.days || 0,
      articleFetch: job?.articleFetch || null
    };
  }

  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    switch (message?.type) {
      case 'xcopy:export-status':
        reply(summary());
        break;
      case 'xcopy:export-start':
        if (job?.state !== 'running') {
          const days = Math.max(0, Number(message.days) || 0);
          job = { posts: new Map(), articles: new Map(), page: profilePage(), pageUrl: location.href,
            loadedOnly: message.loadedOnly === true, scrollCount: Number(message.scrollCount) || 0,
            days, maxAgeMs: days ? days * dayMs : 0, cutoff: days ? Date.now() - days * dayMs : 0,
            profile: null, state: 'running' };
          run(job);
        }
        reply(summary());
        break;
      case 'xcopy:export-stop':
        if (job?.state === 'running') job.stopped = true;
        reply(summary());
        break;
      case 'xcopy:export-clear':
        job = null;
        reply({ ok: true });
        break;
      case 'xcopy:export-result':
        if (!summary().hasResult) {
          reply(null);
          break;
        }
        const isArticles = job.page?.tab === 'articles';
        const items = (isArticles ? [...job.articles.values()] : [...job.posts.values()])
          .filter((item) => withinRange(item, job));
        reply({
          count: items.length,
          scrapedAt: job.scrapedAt || new Date().toISOString(),
          pageUrl: job.pageUrl,
          profile: job.profile,
          scope: job.page?.tab || 'page',
          finish: job.finish,
          isArticles,
          days: job.days || 0,
          tweets: items
        });
        break;
    }
  });
})();
