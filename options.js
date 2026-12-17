(() => {
  const t = (key) => chrome.i18n.getMessage(key) || key;
  const $ = (id) => document.getElementById(id);
  const AI = self.XCopyAI;

  let settings = AI.normalizeAiSettings(null);
  let editingProvider = 'minimax';

  function applyI18n() {
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const msg = t(el.dataset.i18n);
      if (msg) el.textContent = msg;
    });
    document.title = t('ai_settings_title') || 'x copy';
  }

  function fillProviderSelect() {
    const sel = $('provider');
    sel.innerHTML = '';
    Object.keys(AI.API_PROVIDERS).forEach((id) => {
      const opt = document.createElement('option');
      opt.value = id;
      opt.textContent = AI.API_PROVIDERS[id].label;
      sel.append(opt);
    });
  }

  function renderProvider(id) {
    const p = AI.API_PROVIDERS[id];
    const cfg = settings.apiConfigs[id] || AI.defaultApiConfigs()[id];
    editingProvider = id;
    $('provider').value = id;
    $('apiKey').value = cfg.apiKey || '';
    $('baseUrl').value = cfg.baseUrl || p.baseUrl;
    $('model').value = cfg.model || p.model;
    $('provider-note').textContent = p.note || '';
    const link = $('key-link');
    link.href = p.keyUrl || '#';
    const list = $('model-list');
    list.innerHTML = '';
    (p.models || []).forEach((name) => {
      const opt = document.createElement('option');
      opt.value = name;
      list.append(opt);
    });
  }

  function readFormIntoSettings() {
    const id = editingProvider;
    settings.activeProvider = id;
    settings.apiConfigs[id] = {
      apiKey: $('apiKey').value.trim(),
      baseUrl: $('baseUrl').value.trim(),
      model: $('model').value.trim()
    };
    settings = AI.normalizeAiSettings(settings);
  }

  async function load() {
    applyI18n();
    fillProviderSelect();
    const stored = await chrome.storage.local.get('aiReplySettings');
    settings = AI.normalizeAiSettings(stored.aiReplySettings || null);
    renderProvider(settings.activeProvider);
  }

  async function save() {
    readFormIntoSettings();
    await chrome.storage.local.set({ aiReplySettings: settings });
    const status = $('status');
    status.textContent = t('ai_saved');
    status.dataset.ok = '1';
    setTimeout(() => { status.textContent = ''; }, 2000);
  }

  $('provider').addEventListener('change', () => {
    readFormIntoSettings();
    renderProvider($('provider').value);
  });
  $('save').addEventListener('click', () => { save().catch(() => {
    const status = $('status');
    status.textContent = t('ai_save_error');
    status.dataset.ok = '0';
  }); });

  load().catch((error) => {
    $('status').textContent = String(error?.message || error);
    $('status').dataset.ok = '0';
  });
})();
