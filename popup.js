const t = (key, ...values) => chrome.i18n.getMessage(key, values.map(String));

document.documentElement.lang = t('document_language');
for (const node of document.querySelectorAll('[data-i18n]')) {
  node.textContent = t(node.dataset.i18n);
}
for (const node of document.querySelectorAll('[data-i18n-label]')) {
  node.setAttribute('aria-label', t(node.dataset.i18nLabel));
}

function itemCount(count, articles) {
  return t(articles ? 'article_count' : 'post_count', count);
}

function dateLabel(days) {
  return days === 1 ? t('last_day') : t('last_days', days);
}

const status = document.querySelector('.page-status');
const title = document.querySelector('#status-title');
const detail = document.querySelector('#status-detail');
const openX = document.querySelector('.open-x');
const panel = document.querySelector('.export-panel');
const scope = document.querySelector('#export-scope');
const range = document.querySelector('#export-range');
const periodForm = document.querySelector('#export-days');
const days = periodForm.elements.namedItem('days');
const periods = periodForm.querySelector('fieldset');
const countRow = document.querySelector('#export-count-row');
const countInput = document.querySelector('#export-count');
const start = document.querySelector('#export-start');
const stop = document.querySelector('#export-stop');
const progress = document.querySelector('#export-progress');
const clearButton = document.querySelector('#clear-result');
const preview = document.querySelector('.preview-panel');
const previewBody = document.querySelector('#preview-body');
const previewCount = document.querySelector('#preview-count');
const previewSource = document.querySelector('#preview-source');
const resultFeedback = document.querySelector('#result-feedback');
const tabs = { posts: t('posts'), with_replies: t('replies'), media: t('media'), likes: t('likes'), articles: t('articles') };
const completions = {
  loaded: t('loaded_done'),
  'no-more-loaded': t('no_more'),
  scrolled: t('scroll_done'),
  'date-range': t('date_done'),
  stopped: t('stopped'),
  'page-changed': t('page_changed'),
  error: t('interrupted')
};
const STORAGE_RESULT = 'xcopy.latestResult';
const STORAGE_COUNT = 'xcopy.scrollCount';
const STORAGE_DAYS = 'xcopy.days';
let tabId;
let refreshTimer;
let storedResult = null;
let shownResultKey = '';

function send(type, payload = {}) {
  return chrome.tabs.sendMessage(tabId, { type: 'xcopy:' + type, ...payload });
}

function renderPreview(result) {
  const posts = Array.isArray(result?.tweets) ? result.tweets : [];
  const articles = result?.isArticles === true;
  previewCount.textContent = itemCount(posts.length, articles);
  const profile = result?.profile;
  previewSource.textContent = [profile?.name, profile?.handle].filter(Boolean).join(' ');
  previewSource.hidden = !previewSource.textContent;
  resultFeedback.hidden = true;
  previewBody.replaceChildren();

  if (!posts.length) {
    const empty = document.createElement('li');
    empty.className = 'preview-empty';
    empty.textContent = profile ? t('profile_only') : t('no_preview');
    previewBody.append(empty);
    return;
  }

  const items = document.createDocumentFragment();
  for (const post of posts) {
    const item = document.createElement('li');
    const top = document.createElement('div');
    top.className = 'item-top';
    const name = document.createElement('p');
    name.className = 'item-title';
    name.textContent = articles ? post.title || t('fallback_article') : post.authorName || post.authorHandle || t('fallback_post');
    top.append(name);
    if (/^https?:\/\//i.test(post.url || '') && URL.canParse(post.url)) {
      const link = document.createElement('a');
      link.className = 'item-link';
      link.href = post.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = t('view_original');
      top.append(link);
    }
    item.append(top);

    const meta = document.createElement('p');
    meta.className = 'item-meta';
    meta.textContent = [
      (articles || post.authorName) ? post.authorHandle : '',
      post.publishedLabel || post.publishedAt || post.byline,
      post.contentComplete ? '' : t('incomplete')
    ].filter(Boolean).join('　');
    if (meta.textContent) item.append(meta);

    const excerpt = document.createElement('p');
    excerpt.className = 'item-excerpt';
    const content = post.content || post.teaser || '';
    excerpt.textContent = content.length > 240 ? content.slice(0, 240) + '…' : content;
    if (excerpt.textContent) item.append(excerpt);
    items.append(item);
  }
  previewBody.append(items);
}

async function fetchResult() {
  try {
    const result = await send('export-result');
    if (!result) return;
    const key = `${result.scrapedAt}|${result.count}`;
    if (key === shownResultKey) return;
    shownResultKey = key;
    storedResult = result;
    chrome.storage.local.set({ [STORAGE_RESULT]: result }).catch(() => {});
    renderPreview(result);
    preview.hidden = false;
  } catch {
    // Keep the previously stored result if the page cannot be reached.
  }
}

function render(result) {
  const running = result.state === 'running';
  const tabLabel = result.isArticles ? t('articles') : tabs[result.profile?.tab] || t('posts');
  scope.textContent = result.profile
    ? t('profile_scope', result.profile.handle, tabLabel)
    : t('current_posts');
  countRow.hidden = range.value !== 'count';
  range.disabled = running;
  periods.disabled = running;
  countInput.disabled = running;
  start.disabled = running;
  start.hidden = running;
  stop.hidden = !running;
  progress.dataset.state = result.finish === 'error' ? 'error' : result.state;
  progress.hidden = result.state === 'idle';
  const windowDays = result.days || Number(days.value) || 0;
  const subject = (result.subject ? result.subject + ' · ' : '') +
    (windowDays ? dateLabel(windowDays) + ' · ' : '');
  const count = itemCount(result.count, result.isArticles);
  if (running && result.articleFetch) {
    progress.textContent = subject + t('fetching_articles', result.count, result.articleFetch.done, result.articleFetch.total);
  } else if (running) {
    progress.textContent = subject + t('collected', count);
  } else if (result.finish) {
    progress.textContent = subject + t('finished', completions[result.finish], count);
  }
  if (result.hasResult) fetchResult();

  clearTimeout(refreshTimer);
  if (running) refreshTimer = setTimeout(refresh, 800);
}

function showError(message) {
  progress.dataset.state = 'error';
  progress.hidden = false;
  progress.textContent = message;
  start.disabled = false;
  start.hidden = false;
  range.disabled = false;
  periods.disabled = false;
  countInput.disabled = false;
  stop.hidden = true;
}

async function refresh() {
  try {
    render(await send('export-status'));
  } catch {
    showError(t('status_error'));
  }
}

async function updateStatus() {
  let result;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    tabId = tab?.id;
    if (tabId !== undefined) result = await send('export-status');
  } catch {
    // The active tab has no content script, or needs to be refreshed after an update.
  }

  status.dataset.state = result ? 'active' : 'inactive';
  title.textContent = result ? t('connected') : t('disconnected');
  document.querySelector('#export-title').textContent = result ? t('bulk') : t('copy_export');
  scope.hidden = !result;
  detail.hidden = Boolean(result);
  detail.textContent = t('open_help');
  openX.hidden = Boolean(result);
  panel.hidden = !result;
  if (result) render(result);
}

function escapeCell(value) {
  const raw = String(value ?? '');
  const safe = /^[\s\uFEFF]*[=+\-@]/u.test(raw) ? "'" + raw : raw;
  return safe.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replace(/\r?\n/g, '<br>');
}

function excelTable(result) {
  const profileFields = {
    name: t('display_name'), handle: t('handle'), url: t('profile'), bio: t('bio'), location: t('location'), website: t('website'),
    joined: t('joined'), following: t('following'), followers: t('followers'), avatar: t('avatar'), banner: t('banner')
  };
  const postColumns = {
    id: t('post_id'), authorName: t('author'), authorHandle: t('handle'), publishedAt: t('published'), publishedLabel: t('page_time'),
    content: t('body'), contentComplete: t('body_complete'), links: t('body_links'), replyCount: t('replies'), repostCount: t('reposts'),
    likeCount: t('post_likes'), bookmarkCount: t('bookmarks'), viewCount: t('views'), media: t('media_links'), url: t('post_link')
  };
  const articleColumns = {
    id: t('article_id'), authorHandle: t('handle'), title: t('article_title'), byline: t('reading_time'),
    publishedAt: t('published'), publishedLabel: t('page_time'),
    teaser: t('teaser'), content: t('full_text'), contentComplete: t('full_text_complete'), links: t('body_links'),
    media: t('article_images'), url: t('article_link')
  };
  const columns = result.isArticles ? articleColumns : postColumns;
  const cells = (values, tag = 'td') => values
    .map((value) => `<${tag}>${escapeCell(Array.isArray(value) ? value.join('\n') : value)}</${tag}>`).join('');
  const fields = result.profile ? Object.entries(profileFields).map(([key, label]) =>
    `<tr>${cells([label], 'th')}${cells([result.profile[key]])}</tr>`).join('') : '';
  const rows = result.tweets.map((post) => `<tr>${cells(Object.keys(columns).map((key) =>
    key === 'contentComplete' ? (post[key] ? t('yes') : t('no')) : post[key]))}</tr>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8">
    <style>td { mso-number-format: "\\@"; white-space: pre-wrap; }</style></head><body>
    <table><tr><th>${t('source')}</th>${cells([result.pageUrl])}</tr>
    <tr><th>${t('collected_at')}</th>${cells([result.scrapedAt])}</tr>
    <tr><th>${t('date_range')}</th>${cells([result.days ? dateLabel(result.days) : t('all_dates')])}</tr>${fields}</table><br>
    <table><thead><tr>${cells(Object.values(columns), 'th')}</tr></thead><tbody>${rows}</tbody></table>
    </body></html>`;
}

function saveFile(result, format) {
  const excel = format === 'xls';
  const content = excel ? excelTable(result) : JSON.stringify(result, null, 2);
  const type = excel ? 'application/vnd.ms-excel;charset=utf-8' : 'application/json;charset=utf-8';
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  const handle = result.profile?.handle?.slice(1) || 'posts';
  const date = (result.scrapedAt || new Date().toISOString()).slice(0, 10);
  link.href = url;
  link.download = `x-${handle}-${result.scope || 'posts'}-${date}.${format}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function output(format) {
  try {
    let result = null;
    try {
      result = await send('export-result');
    } catch {
      // Fall back to the result saved in this browser.
    }
    result ||= storedResult;
    if (!result) throw new Error(t('no_result'));
    if (format === 'copy') {
      await navigator.clipboard.writeText(JSON.stringify(result, null, 2));
    } else {
      saveFile(result, format);
    }
    resultFeedback.hidden = false;
    resultFeedback.textContent = format === 'copy' ? t('json_copied') : t('downloading');
  } catch (error) {
    resultFeedback.hidden = false;
    resultFeedback.textContent = error.message || t('download_error');
  }
}

range.addEventListener('change', () => {
  countRow.hidden = range.value !== 'count';
});

countInput.addEventListener('change', () => {
  chrome.storage.local.set({ [STORAGE_COUNT]: countInput.value }).catch(() => {});
});

periodForm.addEventListener('change', () => {
  chrome.storage.local.set({ [STORAGE_DAYS]: days.value }).catch(() => {});
  refresh();
});

start.addEventListener('click', async () => {
  start.disabled = true;
  shownResultKey = '';
  storedResult = null;
  preview.hidden = true;
  try {
    const scrollCount = range.value === 'count' ? Math.min(200, Math.max(1, Number.parseInt(countInput.value, 10) || 5)) : 0;
    if (scrollCount) countInput.value = String(scrollCount);
    render(await send('export-start', {
      loadedOnly: range.value === 'loaded', scrollCount, days: Number.parseInt(days.value, 10) || 0
    }));
  } catch {
    showError(t('start_error'));
  }
});

stop.addEventListener('click', async () => {
  try {
    await send('export-stop');
    await refresh();
  } catch {
    showError(t('stop_error'));
  }
});

clearButton.addEventListener('click', async () => {
  await send('export-clear').catch(() => {});
  await chrome.storage.local.remove(STORAGE_RESULT).catch(() => {});
  storedResult = null;
  shownResultKey = '';
  preview.hidden = true;
  progress.hidden = false;
  progress.dataset.state = 'idle';
  progress.textContent = t('cleared');
});

document.querySelector('#export-excel').addEventListener('click', () => output('xls'));
document.querySelector('#export-json').addEventListener('click', () => output('json'));
document.querySelector('#copy-json').addEventListener('click', () => output('copy'));

chrome.storage.local.get([STORAGE_RESULT, STORAGE_COUNT, STORAGE_DAYS]).then((stored) => {
  if (stored[STORAGE_COUNT] !== undefined) countInput.value = String(stored[STORAGE_COUNT]);
  if (stored[STORAGE_DAYS] !== undefined) days.value = String(stored[STORAGE_DAYS]);
  if (stored[STORAGE_RESULT]?.tweets) {
    storedResult = stored[STORAGE_RESULT];
    renderPreview(storedResult);
    preview.hidden = false;
    shownResultKey = `${storedResult.scrapedAt}|${storedResult.count}`;
  }
}).catch(() => {});

updateStatus();

document.getElementById('open-ai-settings')?.addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

