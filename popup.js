const ELEVENLABS_PRICE_PER_MIN_USD = 0.03;
const ELEVENLABS_MODEL_ID = 'eleven_v3';

const btnRead    = document.getElementById('btn-read');
const btnStop    = document.getElementById('btn-stop');
const btnPrev    = document.getElementById('btn-prev');
const btnNext    = document.getElementById('btn-next');
const engineSel  = document.getElementById('engine');
const engineBtns = [...document.querySelectorAll('[data-engine]')];
const rateInput  = document.getElementById('rate');
const pitchInput = document.getElementById('pitch');
const rateVal    = document.getElementById('rate-val');
const pitchVal   = document.getElementById('pitch-val');
const voiceSel   = document.getElementById('voice');
const apiKeyRow  = document.getElementById('api-key-row');
const apiKeyInput= document.getElementById('eleven-api-key');
const btnSaveApi = document.getElementById('btn-save-api');
const pitchRow   = document.getElementById('pitch-row');
const langRow    = document.getElementById('language-row');
const langSel    = document.getElementById('eleven-language');
const statusEl   = document.getElementById('status');
const statTotal  = document.getElementById('stat-total');
const statChars  = document.getElementById('stat-chars');
const statCurrent= document.getElementById('stat-current');
const statTime   = document.getElementById('stat-time');
const statPrice  = document.getElementById('stat-price');
const progressBar= document.getElementById('progress-bar');
const modeBadge  = document.getElementById('mode-badge');
const previewEl  = document.getElementById('preview');
const langBadge  = document.getElementById('lang-badge');

let browserVoices = [];
let elevenVoices = [];
let pageStats = null;
let settings = {};

chrome.storage.local.get([
  'rate',
  'pitch',
  'voice',
  'ttsEngine',
  'elevenlabsApiKey',
  'elevenVoiceId',
  'elevenLanguage',
], (s) => {
  settings = s;
  if (s.rate)  { rateInput.value  = s.rate;  rateVal.textContent  = `${parseFloat(s.rate).toFixed(1)}x`; }
  if (s.pitch) { pitchInput.value = s.pitch; pitchVal.textContent = parseFloat(s.pitch).toFixed(1); }
  engineSel.value = s.ttsEngine || 'browser';
  langSel.value = s.elevenLanguage || 'en';
  settings.elevenLanguage = langSel.value;
  apiKeyInput.value = s.elevenlabsApiKey || '';

  applyEngineUi();
  loadVoicesForEngine();
  fetchStats();
});

engineBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    setEngine(btn.dataset.engine);
    settings.ttsEngine = engineSel.value;
    chrome.storage.local.set({ ttsEngine: engineSel.value });
    applyEngineUi();
    loadVoicesForEngine();
    updateEstimates();
  });
});

rateInput.addEventListener('input', () => {
  const v = parseFloat(rateInput.value);
  rateVal.textContent = `${v.toFixed(1)}x`;
  chrome.storage.local.set({ rate: rateInput.value });
  updateEstimates();
});

pitchInput.addEventListener('input', () => {
  pitchVal.textContent = parseFloat(pitchInput.value).toFixed(1);
  chrome.storage.local.set({ pitch: pitchInput.value });
});

voiceSel.addEventListener('change', () => {
  if (isElevenLabs()) chrome.storage.local.set({ elevenVoiceId: voiceSel.value });
  else chrome.storage.local.set({ voice: voiceSel.value });
});

langSel.addEventListener('change', () => {
  settings.elevenLanguage = langSel.value;
  chrome.storage.local.set({ elevenLanguage: langSel.value });
  renderElevenLabsVoices(settings.elevenVoiceId || '');
  if (voiceSel.value) chrome.storage.local.set({ elevenVoiceId: voiceSel.value });
});

btnSaveApi.addEventListener('click', () => {
  const apiKey = apiKeyInput.value.trim();
  if (!apiKey) {
    setStatus('Enter an ElevenLabs API key first.', 'error');
    return;
  }
  settings.elevenlabsApiKey = apiKey;
  chrome.storage.local.set({ elevenlabsApiKey: apiKey }, () => {
    setStatus('API key saved. Loading voices...', 'active');
    loadElevenLabsVoices(settings.elevenVoiceId || '');
  });
});

function applyEngineUi() {
  const eleven = isElevenLabs();
  engineBtns.forEach((btn) => btn.classList.toggle('active', btn.dataset.engine === engineSel.value));
  apiKeyRow.classList.toggle('hidden', !eleven);
  langRow.classList.toggle('hidden', !eleven);
  pitchRow.classList.toggle('hidden', eleven);
  statPrice.textContent = eleven ? `$${ELEVENLABS_PRICE_PER_MIN_USD.toFixed(2)}` : '—';
}

function setEngine(engine) {
  engineSel.value = engine === 'elevenlabs' ? 'elevenlabs' : 'browser';
  engineBtns.forEach((btn) => btn.classList.toggle('active', btn.dataset.engine === engineSel.value));
}

function loadVoicesForEngine() {
  if (isElevenLabs()) loadElevenLabsVoices(settings.elevenVoiceId || '');
  else loadBrowserVoices(settings.voice || '');
}

function loadBrowserVoices(preferred) {
  voiceSel.disabled = false;
  withTab((tab) => {
    chrome.scripting.executeScript(
      {
        target: { tabId: tab.id },
        func: () => new Promise((resolve) => {
          const voices = speechSynthesis.getVoices();
          if (voices.length > 0) {
            resolve(voices.map(v => ({ name: v.name, lang: v.lang })));
          } else {
            speechSynthesis.onvoiceschanged = () => {
              speechSynthesis.onvoiceschanged = null;
              resolve(speechSynthesis.getVoices().map(v => ({ name: v.name, lang: v.lang })));
            };
          }
        }),
      },
      (results) => {
        if (chrome.runtime.lastError || !results?.[0]?.result) return;
        browserVoices = results[0].result;
        voiceSel.innerHTML = '';
        browserVoices.forEach(v => {
          const opt = document.createElement('option');
          opt.value = v.name;
          opt.textContent = `${v.name} (${v.lang})`;
          if (v.name === preferred) opt.selected = true;
          voiceSel.appendChild(opt);
        });
      }
    );
  });
}

function loadElevenLabsVoices(preferred) {
  const apiKey = apiKeyInput.value.trim() || settings.elevenlabsApiKey || '';
  voiceSel.innerHTML = '';
  voiceSel.disabled = true;

  if (!apiKey) {
    const opt = document.createElement('option');
    opt.textContent = 'Save API key to load voices';
    opt.value = '';
    voiceSel.appendChild(opt);
    setStatus('Add your ElevenLabs API key to use ElevenLabs.', 'error');
    return;
  }

  chrome.runtime.sendMessage({ action: 'elevenlabsVoices', apiKey }, (resp) => {
    if (chrome.runtime.lastError || resp?.status !== 'ok') {
      setStatus(resp?.error || 'Could not load ElevenLabs voices.', 'error');
      return;
    }
    elevenVoices = resp.voices || [];
    renderElevenLabsVoices(preferred);
    if (voiceSel.value) chrome.storage.local.set({ elevenVoiceId: voiceSel.value });
    setStatus('ElevenLabs ready.', '');
  });
}

function renderElevenLabsVoices(preferred) {
  const language = langSel.value || 'en';
  const filtered = elevenVoices.filter((voice) => voiceMatchesLanguage(voice, language));
  const voices = filtered.length ? filtered : elevenVoices;

  voiceSel.disabled = false;
  voiceSel.innerHTML = '';
  voices.forEach((v) => {
    const opt = document.createElement('option');
    opt.value = v.id;
    opt.textContent = v.name;
    if (v.id === preferred) opt.selected = true;
    voiceSel.appendChild(opt);
  });
  if (!voiceSel.value && voices[0]) voiceSel.value = voices[0].id;
  settings.elevenVoiceId = voiceSel.value;
}

function voiceMatchesLanguage(voice, language) {
  const values = [
    ...(voice.languages || []),
    voice.labels?.language,
    voice.labels?.locale,
    voice.labels?.accent,
  ].filter(Boolean).map((v) => String(v).toLowerCase());

  if (!values.length) return true;
  const aliases = {
    en: ['en', 'eng', 'english', 'american', 'british'],
    he: ['he', 'heb', 'hebrew'],
    es: ['es', 'spa', 'spanish'],
    fr: ['fr', 'fre', 'french'],
    de: ['de', 'ger', 'german'],
    it: ['it', 'ita', 'italian'],
    pt: ['pt', 'por', 'portuguese'],
    ar: ['ar', 'ara', 'arabic'],
  };
  const terms = aliases[language] || [language];
  return values.some((value) => terms.some((term) => value === term || value.includes(term)));
}

function autoSelectVoice(lang) {
  if (isElevenLabs()) {
    if (!langSel.value) langSel.value = 'en';
    return;
  }

  if (!browserVoices.length) return;
  chrome.storage.local.get(['voice'], (s) => {
    if (s.voice) return;
    const prefix = (lang === 'he' || lang === 'mixed') ? 'he' : 'en';
    const match  = browserVoices.find(v => v.lang.toLowerCase().startsWith(prefix))
                || browserVoices.find(v => v.lang.toLowerCase().startsWith('en'));
    if (match) voiceSel.value = match.name;
  });
}

function fetchStats() {
  withTab((tab) => {
    if (!tab) return;
    chrome.tabs.sendMessage(tab.id, { action: 'stats' }, (resp) => {
      if (chrome.runtime.lastError || !resp) {
        setStatus('Cannot read this page - try a regular web page.', 'error');
        previewEl.placeholder = 'Not available on this page.';
        return;
      }

      pageStats = resp;

      if (resp.selectionMode) {
        modeBadge.textContent = 'Selection';
        modeBadge.className = 'selected';
        statTotal.textContent = '1';
      } else {
        modeBadge.textContent = 'Page';
        modeBadge.className = 'page';
        statTotal.textContent = resp.total;
      }

      statChars.textContent   = fmtNum(resp.chars);
      statCurrent.textContent = '-';
      updateEstimates();

      previewEl.value = resp.preview || '';
      if (!resp.preview) previewEl.placeholder = 'No readable text found.';
      previewEl.style.direction = (resp.lang === 'he' || resp.lang === 'mixed') ? 'rtl' : 'ltr';

      if (resp.lang) {
        const labels = { en: 'English', he: 'Hebrew', mixed: 'Mixed' };
        langBadge.textContent = labels[resp.lang] || resp.lang;
        langBadge.style.display = '';
        const colors = {
          en:    { color: '#64b5f6', border: '#1565c0' },
          he:    { color: '#81c784', border: '#2e7d32' },
          mixed: { color: '#ffb74d', border: '#e65100' },
        };
        const lc = colors[resp.lang] || colors.en;
        langBadge.style.color = lc.color;
        langBadge.style.borderColor = lc.border;
        autoSelectVoice(resp.lang);
      }

      if (!isElevenLabs() || apiKeyInput.value.trim()) setStatus('Ready', '');
    });
  });
}

function updateEstimates() {
  if (!pageStats) return;
  const rate = parseFloat(rateInput.value);
  const mins = estimatedMinutes(pageStats.chars, rate);
  statTime.textContent = mins < 1 ? '<1 min' : `${Math.round(mins)} min`;
  statPrice.textContent = isElevenLabs() ? `$${ELEVENLABS_PRICE_PER_MIN_USD.toFixed(2)}` : '-';
}

function estimatedMinutes(chars, rate) {
  return (chars / 4.5) / (130 * rate);
}

function fmtNum(n) {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

function syncPlayingState() {
  withTab((tab) => {
    if (!tab) return;
    chrome.tabs.sendMessage(tab.id, { action: 'getState' }, (resp) => {
      if (chrome.runtime.lastError || !resp) return;
      if (resp.speaking) {
        setPlaying(true);
        setStatus('Reading...', 'active');
        if (resp.index != null && resp.total != null) {
          statCurrent.textContent = `${resp.index + 1} / ${resp.total}`;
          const pct = resp.total > 1 ? (resp.index / (resp.total - 1)) * 100 : 100;
          progressBar.style.width = pct.toFixed(1) + '%';
        }
      }
    });
  });
}
syncPlayingState();

btnRead.addEventListener('click', () => {
  if (isElevenLabs() && !apiKeyInput.value.trim()) {
    setStatus('Add your ElevenLabs API key first.', 'error');
    apiKeyInput.focus();
    return;
  }

  withTab((tab) => {
    chrome.tabs.sendMessage(tab.id, { action: 'read', opts: getOpts() }, (resp) => {
      if (chrome.runtime.lastError) {
        setStatus('Cannot connect - reload the page and try again.', 'error');
        return;
      }
      if (resp?.status === 'started') {
        setPlaying(true);
        setStatus('Reading...', 'active');
      } else if (resp?.status === 'no_text') {
        setStatus('No readable text found on this page.', 'error');
      } else if (resp?.status === 'missing_api_key') {
        setStatus('Add your ElevenLabs API key first.', 'error');
      } else if (resp?.status === 'missing_voice') {
        setStatus('Choose an ElevenLabs voice first.', 'error');
      }
    });
  });
});

btnStop.addEventListener('click', () => {
  withTab((tab) => {
    chrome.tabs.sendMessage(tab.id, { action: 'stop' }, () => {
      if (chrome.runtime.lastError) return;
      setPlaying(false);
      setStatus('Stopped.', '');
    });
  });
});

btnPrev.addEventListener('click', () => {
  withTab((tab) => { chrome.tabs.sendMessage(tab.id, { action: 'prev' }); });
});

btnNext.addEventListener('click', () => {
  withTab((tab) => { chrome.tabs.sendMessage(tab.id, { action: 'next' }); });
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.action === 'progress') {
    const { index, total } = msg;
    statCurrent.textContent = `${index + 1} / ${total}`;
    const pct = total > 1 ? (index / (total - 1)) * 100 : 100;
    progressBar.style.width = pct.toFixed(1) + '%';
  }
  if (msg.action === 'done') {
    setPlaying(false);
    statCurrent.textContent = 'Done';
    progressBar.style.width = '100%';
    setStatus('Done.', '');
  }
  if (msg.action === 'readitError') {
    setPlaying(false);
    setStatus(msg.error || 'Reading failed.', 'error');
  }
});

function setPlaying(on) {
  btnRead.disabled = on;
  btnStop.disabled = !on;
  btnPrev.disabled = !on;
  btnNext.disabled = !on;
}

function setStatus(text, cls) {
  statusEl.textContent = text;
  statusEl.className = `status ${cls}`;
}

function getOpts() {
  return {
    engine: engineSel.value,
    rate: parseFloat(rateInput.value),
    pitch: parseFloat(pitchInput.value),
    voice: voiceSel.value,
    elevenlabsApiKey: apiKeyInput.value.trim(),
    elevenVoiceId: voiceSel.value,
    elevenLanguage: langSel.value,
    elevenModelId: ELEVENLABS_MODEL_ID,
  };
}

function isElevenLabs() {
  return engineSel.value === 'elevenlabs';
}

function withTab(cb) {
  chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => { if (tab) cb(tab); });
}
