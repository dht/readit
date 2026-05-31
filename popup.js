const btnRead    = document.getElementById('btn-read');
const btnStop    = document.getElementById('btn-stop');
const btnPrev    = document.getElementById('btn-prev');
const btnNext    = document.getElementById('btn-next');
const rateInput  = document.getElementById('rate');
const pitchInput = document.getElementById('pitch');
const rateVal    = document.getElementById('rate-val');
const pitchVal   = document.getElementById('pitch-val');
const voiceSel   = document.getElementById('voice');
const statusEl   = document.getElementById('status');
const statTotal  = document.getElementById('stat-total');
const statChars  = document.getElementById('stat-chars');
const statCurrent= document.getElementById('stat-current');
const statTime   = document.getElementById('stat-time');
const progressBar= document.getElementById('progress-bar');
const modeBadge  = document.getElementById('mode-badge');
const previewEl  = document.getElementById('preview');
const langBadge  = document.getElementById('lang-badge');

// ── Settings persistence ──────────────────────────────────────────────────────
chrome.storage.local.get(['rate','pitch','voice'], (s) => {
  if (s.rate)  { rateInput.value  = s.rate;  rateVal.textContent  = `${parseFloat(s.rate).toFixed(1)}x`; }
  if (s.pitch) { pitchInput.value = s.pitch; pitchVal.textContent = parseFloat(s.pitch).toFixed(1); }
  loadVoices(s.voice || '');
  fetchStats();
});

rateInput.addEventListener('input', () => {
  const v = parseFloat(rateInput.value);
  rateVal.textContent = `${v.toFixed(1)}x`;
  chrome.storage.local.set({ rate: rateInput.value });
  updateEstTime();
});
pitchInput.addEventListener('input', () => {
  pitchVal.textContent = parseFloat(pitchInput.value).toFixed(1);
  chrome.storage.local.set({ pitch: pitchInput.value });
});
voiceSel.addEventListener('change', () => chrome.storage.local.set({ voice: voiceSel.value }));

// ── Voice loader ──────────────────────────────────────────────────────────────
let voiceList = [];

function loadVoices(preferred) {
  withTab((tab) => {
    // Ask the content script to return voices; if getVoices() is empty on first
    // call (common in Chrome), wait for onvoiceschanged inside the page context.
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
        voiceList = results[0].result;
        voiceSel.innerHTML = '';
        voiceList.forEach(v => {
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

function autoSelectVoice(lang) {
  if (!voiceList.length) return;
  chrome.storage.local.get(['voice'], (s) => {
    if (s.voice) return;
    // For mixed content prefer Hebrew voice so the Hebrew portions sound right
    const prefix = (lang === 'he' || lang === 'mixed') ? 'he' : 'en';
    const match  = voiceList.find(v => v.lang.toLowerCase().startsWith(prefix))
                || voiceList.find(v => v.lang.toLowerCase().startsWith('en'));
    if (match) voiceSel.value = match.name;
  });
}

// ── Page stats + preview ──────────────────────────────────────────────────────
let pageStats = null;

function fetchStats() {
  withTab((tab) => {
    if (!tab) return;
    chrome.tabs.sendMessage(tab.id, { action: 'stats' }, (resp) => {
      if (chrome.runtime.lastError || !resp) {
        setStatus('Cannot read this page — try a regular web page.', 'error');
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
      statCurrent.textContent = '—';
      updateEstTime();

      previewEl.value = resp.preview || '';
      if (!resp.preview) previewEl.placeholder = 'No readable text found.';
      previewEl.style.direction = (resp.lang === 'he' || resp.lang === 'mixed') ? 'rtl' : 'ltr';

      if (resp.lang) {
        const labels = { en: '🇬🇧 English', he: '🇮🇱 Hebrew', mixed: '🌐 Mixed' };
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

      setStatus('Ready', '');
    });
  });
}

function updateEstTime() {
  if (!pageStats) return;
  const rate = parseFloat(rateInput.value);
  const mins = (pageStats.chars / 4.5) / (130 * rate);
  statTime.textContent = mins < 1 ? '<1 min' : `${Math.round(mins)} min`;
}

function fmtNum(n) {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

// ── Reconcile state on popup open ─────────────────────────────────────────────
// Ask the content script whether it is currently speaking so the popup buttons
// reflect the real state even if the popup was closed and reopened mid-read.
function syncPlayingState() {
  withTab((tab) => {
    if (!tab) return;
    chrome.tabs.sendMessage(tab.id, { action: 'getState' }, (resp) => {
      if (chrome.runtime.lastError || !resp) return;
      if (resp.speaking) {
        setPlaying(true);
        setStatus('Reading…', 'active');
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

// ── Transport ─────────────────────────────────────────────────────────────────
btnRead.addEventListener('click', () => {
  withTab((tab) => {
    chrome.tabs.sendMessage(tab.id, { action: 'read', opts: getOpts() }, (resp) => {
      if (chrome.runtime.lastError) {
        setStatus('Cannot connect — reload the page and try again.', 'error');
        return;
      }
      if (resp?.status === 'started') {
        setPlaying(true);
        setStatus('Reading…', 'active');
      } else if (resp?.status === 'no_text') {
        setStatus('No readable text found on this page.', 'error');
      }
    });
  });
});

btnStop.addEventListener('click', () => {
  withTab((tab) => {
    chrome.tabs.sendMessage(tab.id, { action: 'stop' }, (resp) => {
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

// ── Messages from content script ─────────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.action === 'progress') {
    const { index, total } = msg;
    statCurrent.textContent = `${index + 1} / ${total}`;
    const pct = total > 1 ? (index / (total - 1)) * 100 : 100;
    progressBar.style.width = pct.toFixed(1) + '%';
  }
  if (msg.action === 'done') {
    setPlaying(false);
    statCurrent.textContent = '✓';
    progressBar.style.width = '100%';
    setStatus('Done.', '');
  }
});

// ── Helpers ───────────────────────────────────────────────────────────────────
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
  return { rate: parseFloat(rateInput.value), pitch: parseFloat(pitchInput.value), voice: voiceSel.value };
}

function withTab(cb) {
  chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => { if (tab) cb(tab); });
}
