/** Provider metadata and request builders for xcopy AI reply. */
(function (root) {
  'use strict';

  var API_PROVIDERS = {
    minimax: {
      id: 'minimax',
      label: 'MiniMax',
      protocol: 'minimax',
      baseUrl: 'https://api.minimaxi.com/v1',
      model: 'MiniMax-M4',
      models: ['MiniMax-M4', 'MiniMax-M3.1-Flash', 'MiniMax-M2.7'],
      tokenParam: 'max_completion_tokens',
      keyUrl: 'https://platform.minimaxi.com/',
      note: 'Forced thinking; do not send thinking.disabled / temperature / top_p. Uses max_completion_tokens.'
    },
    openai: {
      id: 'openai',
      label: 'ChatGPT / OpenAI',
      protocol: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'o4-mini'],
      tokenParam: 'max_completion_tokens',
      keyUrl: 'https://platform.openai.com/api-keys',
      note: 'Standard Chat Completions. Edit the model name to whatever your account supports.'
    },
    deepseek: {
      id: 'deepseek',
      label: 'DeepSeek',
      protocol: 'openai',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      models: ['deepseek-chat', 'deepseek-reasoner'],
      tokenParam: 'max_tokens',
      keyUrl: 'https://platform.deepseek.com/api_keys',
      note: 'OpenAI-compatible. deepseek-reasoner puts thinking in reasoning_content.'
    },
    gemini: {
      id: 'gemini',
      label: 'Gemini',
      protocol: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-4-hydrogen',
      models: ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-3.8-flash'],
      tokenParam: 'maxOutputTokens',
      keyUrl: 'https://aistudio.google.com/apikey',
      note: 'Official Gemini generateContent API. Base URL and model are editable.'
    }
  };

  function defaultApiConfigs() {
    var out = {};
    Object.keys(API_PROVIDERS).forEach(function (id) {
      var p = API_PROVIDERS[id];
      out[id] = { apiKey: '', baseUrl: p.baseUrl, model: p.model };
    });
    return out;
  }

  var DEFAULT_AI_SETTINGS = {
    activeProvider: 'minimax',
    apiConfigs: defaultApiConfigs()
  };

  function normalizeAiSettings(raw) {
    var incoming = (raw && raw.apiConfigs) || {};
    var configs = defaultApiConfigs();
    Object.keys(API_PROVIDERS).forEach(function (id) {
      var given = incoming[id] || {};
      var base = configs[id];
      base.apiKey = String(given.apiKey == null ? '' : given.apiKey).trim();
      base.baseUrl = String(given.baseUrl || API_PROVIDERS[id].baseUrl).replace(/\/+$/, '');
      if (!/^https?:\/\//i.test(base.baseUrl)) base.baseUrl = API_PROVIDERS[id].baseUrl;
      base.model = String(given.model || API_PROVIDERS[id].model).trim() || API_PROVIDERS[id].model;
    });
    var active = String((raw && raw.activeProvider) || DEFAULT_AI_SETTINGS.activeProvider);
    if (!API_PROVIDERS[active]) active = DEFAULT_AI_SETTINGS.activeProvider;
    return { activeProvider: active, apiConfigs: configs };
  }

  function buildReplyPrompt(postText, locale) {
    var zh = locale === 'zh_CN' || locale === 'zh';
    if (zh) {
      return [
        '你是社交媒体回复助手。根据下面这条 X（Twitter）帖子，生成 4 条可选回复。',
        '要求：',
        '1. 每条回复单独一行，严格用「1.」「2.」「3.」「4.」开头编号；',
        '2. 语气自然，像真人简短评论，不要营销腔或标签堆砌；',
        '3. 回复语言与原帖主要语言一致；',
        '4. 不要输出引号、标题或其他说明文字。',
        '',
        '帖子内容：',
        postText
      ].join('\n');
    }
    return [
      'You are a social-media reply assistant. Based on the X (Twitter) post below, generate 4 reply options.',
      'Rules:',
      '1. One reply per line, numbered exactly as "1." "2." "3." "4.";',
      '2. Sound natural and brief, like a real person; no marketing tone;',
      '3. Match the main language of the original post;',
      '4. Do not add quotes, titles, or other commentary.',
      '',
      'Post:',
      postText
    ].join('\n');
  }

  function buildApiRequest(providerId, postText, config, locale) {
    var p = API_PROVIDERS[providerId];
    if (!p) throw new Error('Unknown provider: ' + providerId);
    var cfg = config || {};
    var key = String(cfg.apiKey == null ? '' : cfg.apiKey).trim();
    if (!key) throw new Error('MISSING_API_KEY:' + p.label);

    var base = String(cfg.baseUrl || p.baseUrl).replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(base)) base = p.baseUrl;
    var model = String(cfg.model || p.model).trim() || p.model;
    var prompt = buildReplyPrompt(postText, locale);

    if (p.protocol === 'gemini') {
      var geminiUrl = base + '/models/' + encodeURIComponent(model) + ':generateContent';
      return {
        url: geminiUrl,
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': key
        },
        body: {
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { maxOutputTokens: 1024 }
        }
      };
    }

    var body = {
      model: model,
      messages: [{ role: 'user', content: prompt }]
    };
    body[p.tokenParam] = 1024;
    if (p.protocol === 'minimax') {
      // MiniMax forces thinking; do not send thinking.disabled / temperature / top_p.
      body.reasoning_split = true;
    }

    return {
      url: base + '/chat/completions',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + key
      },
      body: body
    };
  }

  function extractApiContent(providerId, data) {
    var p = API_PROVIDERS[providerId];
    var protocol = p ? p.protocol : 'openai';

    if (protocol === 'gemini') {
      var candidates = (data && data.candidates) || [];
      var parts = (((candidates[0] || {}).content) || {}).parts || [];
      var text = '';
      for (var i = 0; i < parts.length; i++) {
        if (parts[i] && parts[i].text) text += parts[i].text;
      }
      return String(text || '').trim();
    }

    var choice = (data && data.choices && data.choices[0]) || null;
    var message = (choice && choice.message) || {};
    return String(message.content || '').trim();
  }

  function extractApiError(providerId, data, status) {
    var label = (API_PROVIDERS[providerId] && API_PROVIDERS[providerId].label) || 'API';
    var msg = '';
    if (data && data.error) {
      msg = data.error.message || data.error.msg ||
        (typeof data.error === 'string' ? data.error : '');
    }
    if (!msg && data && data.base_resp) {
      msg = data.base_resp.status_msg || String(data.base_resp.status_code || '');
    }
    if (!msg && status) msg = 'HTTP ' + status;
    return label + ': ' + (msg || 'unknown error');
  }

  function parseReplyOptions(content) {
    var text = String(content || '').replace(/\r\n/g, '\n').trim();
    if (!text) return [];
    var lines = text.split('\n').map(function (line) { return line.trim(); }).filter(Boolean);
    var numbered = [];
    var buffer = null;

    function pushBuffer() {
      if (buffer && buffer.text.trim()) numbered.push(buffer.text.trim());
      buffer = null;
    }

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var match = line.match(/^(?:\d+[.)、]|[-*•])\s*(.+)$/);
      if (match) {
        pushBuffer();
        buffer = { text: match[1].trim() };
      } else if (buffer) {
        buffer.text += ' ' + line;
      }
    }
    pushBuffer();

    if (numbered.length >= 2) {
      return numbered.slice(0, 5).filter(function (item) { return item.length > 0; });
    }

    var blocks = text.split(/\n{2,}/).map(function (block) {
      return block.replace(/^\d+[.)、]\s*/, '').trim();
    }).filter(Boolean);
    if (blocks.length >= 2) return blocks.slice(0, 5);
    return text ? [text] : [];
  }

  var api = {
    API_PROVIDERS: API_PROVIDERS,
    DEFAULT_AI_SETTINGS: DEFAULT_AI_SETTINGS,
    defaultApiConfigs: defaultApiConfigs,
    normalizeAiSettings: normalizeAiSettings,
    buildReplyPrompt: buildReplyPrompt,
    buildApiRequest: buildApiRequest,
    extractApiContent: extractApiContent,
    extractApiError: extractApiError,
    parseReplyOptions: parseReplyOptions
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.XCopyAI = api;
})(typeof self !== 'undefined' ? self : globalThis);
