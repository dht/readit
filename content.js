// ── Language detection ────────────────────────────────────────────────────────
// Uses charCodeAt so no multi-byte literals appear in source.
function detectLang(text) {
  let he = 0, en = 0;
  for (let i = 0; i < text.length; i++) {
    const cp = text.charCodeAt(i);
    if ((cp >= 0x0590 && cp <= 0x05FF) || (cp >= 0xFB1D && cp <= 0xFB4E)) he++;
    else if ((cp >= 0x41 && cp <= 0x5A) || (cp >= 0x61 && cp <= 0x7A)) en++;
  }
  const total = he + en;
  if (total === 0) return 'en';
  const pct = he / total;
  if (pct > 0.6)  return 'he';
  if (pct > 0.15) return 'mixed';
  return 'en';
}

// ── Skip rules ────────────────────────────────────────────────────────────────
const SKIP_TAGS  = new Set(['SCRIPT','STYLE','NOSCRIPT','IFRAME','OBJECT','EMBED',
  'CANVAS','SVG','HEADER','FOOTER','NAV','ASIDE','FIGURE','FIGCAPTION']);
const SKIP_ROLES = new Set(['navigation','banner','contentinfo','complementary','search']);
const SKIP_CLASS = /\b(nav(bar)?|menu|sidebar|footer|header|cookie|gdpr|terms|privacy|advert|widget|breadcrumb|social|share|comment|related|recommend|subscribe|newsletter|modal|overlay|popup|alert|notification|skip-link|sr-only|visually-hidden)\b/i;
const SKIP_ID    = /\b(nav(bar)?|menu|sidebar|footer|header|cookie|gdpr|terms|ad|widget|breadcrumb|social|share|comments?|related|subscribe|newsletter)\b/i;

function shouldSkip(el) {
  if (SKIP_TAGS.has(el.tagName)) return true;
  if (SKIP_ROLES.has(el.getAttribute('role') || '')) return true;
  const cls = typeof el.className === 'string' ? el.className : '';
  if (SKIP_CLASS.test(cls)) return true;
  if (SKIP_ID.test(el.id || '')) return true;
  return false;
}

// ── Text extraction ───────────────────────────────────────────────────────────
function textOf(node) {
  const parts = [];
  function walk(n) {
    if (n.nodeType === Node.TEXT_NODE) {
      const t = n.textContent.replace(/\s+/g, ' ').trim();
      if (t) parts.push(t);
      return;
    }
    if (n.nodeType !== Node.ELEMENT_NODE) return;
    if (SKIP_TAGS.has(n.tagName)) return;
    if (n.tagName === 'A' && n.textContent.trim().length < 80
        && !n.querySelector('p,h1,h2,h3,h4,h5,h6')) return;
    for (const c of n.childNodes) walk(c);
  }
  walk(node);
  return parts.join(' ').replace(/\s{2,}/g, ' ').trim();
}

const BLOCK_TAGS = new Set(['P','LI','DD','DT','BLOCKQUOTE','TD','TH',
  'H1','H2','H3','H4','H5','H6']);

function extractParagraphs(root) {
  const results = [];
  const seen = new WeakSet();

  function walk(node) {
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (shouldSkip(node)) return;
    if (BLOCK_TAGS.has(node.tagName) && !seen.has(node)) {
      const text = textOf(node);
      if (text.length > 15) {
        seen.add(node);
        results.push({ el: node, text });
        return;
      }
    }
    for (const c of node.childNodes) walk(c);
  }

  walk(root);

  if (results.length === 0) {
    const raw = textOf(root);
    if (raw.length > 0) {
      raw.split(/\n{2,}/).forEach(chunk => {
        const t = chunk.trim();
        if (t.length > 15) results.push({ el: root, text: t });
      });
      if (results.length === 0) results.push({ el: root, text: raw });
    }
  }

  return results;
}

function findContentRoot() {
  const selectors = [
    'main', '[role="main"]', 'article',
    '.post-content', '.article-body', '.entry-content', '.content-body',
    '#content', '#main-content', '.main-content',
    '.post', '.article', '.story', '.entry',
  ];
  for (const sel of selectors) {
    try {
      const el = document.querySelector(sel);
      if (el && (el.innerText || '').length > 150) return el;
    } catch (_) {}
  }

  let best = { el: document.body, score: 0 };
  for (const el of document.querySelectorAll('div, section, article')) {
    if (shouldSkip(el)) continue;
    const total = (el.innerText || '').length;
    const linkChars = [...el.querySelectorAll('a')]
      .reduce((s, a) => s + (a.innerText || '').length, 0);
    const score = (total - linkChars) * (total > 0 ? (total - linkChars) / total : 0);
    if (score > best.score) best = { el, score };
  }
  return best.el;
}

// ── Highlight ─────────────────────────────────────────────────────────────────
const STYLE_ID = '__readit_style__';

function injectStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const s = document.createElement('style');
  s.id = STYLE_ID;
  s.textContent = [
    '.__readit_active__ {',
    '  background: rgba(233,69,96,0.18) !important;',
    '  outline: 2px solid rgba(233,69,96,0.55) !important;',
    '  border-radius: 3px !important;',
    '  scroll-margin: 100px !important;',
    '}',
  ].join('\n');
  document.head.appendChild(s);
}

let lastHighlighted = null;

function highlight(el) {
  if (lastHighlighted) lastHighlighted.classList.remove('__readit_active__');
  lastHighlighted = el;
  if (!el) return;
  el.classList.add('__readit_active__');
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function clearHighlight() {
  if (lastHighlighted) {
    lastHighlighted.classList.remove('__readit_active__');
    lastHighlighted = null;
  }
}

// ── Speech engine ─────────────────────────────────────────────────────────────
let paragraphs = [];
let cursor     = 0;
let isSpeaking = false;
let activeOpts = {};
let speechRunId = 0;
let activeElevenStream = null;

function startFrom(index, opts) {
  stopSpeaking();
  activeOpts = opts;
  isSpeaking = true;
  cursor = Math.max(0, Math.min(index, paragraphs.length - 1));
  speakCurrent();
}

function speakCurrent() {
  if (!isSpeaking || cursor >= paragraphs.length) {
    clearHighlight();
    isSpeaking = false;
    try { chrome.runtime.sendMessage({ action: 'done' }); } catch (_) {}
    return;
  }

  const { el, text } = paragraphs[cursor];
  if (el) highlight(el);
  try { chrome.runtime.sendMessage({ action: 'progress', index: cursor, total: paragraphs.length }); } catch (_) {}

  if (activeOpts.engine === 'elevenlabs') {
    speakCurrentWithElevenLabs(text);
    return;
  }

  const allVoices   = speechSynthesis.getVoices();
  const chosenVoice = allVoices.find(v => v.name === activeOpts.voice) || null;
  const chunks      = chunkText(text);
  let ci = 0;
  const generation  = cursor; // stale-generation guard

  function speakChunk() {
    if (!isSpeaking || cursor !== generation) return;
    if (ci >= chunks.length) { cursor++; speakCurrent(); return; }
    const utt   = new SpeechSynthesisUtterance(chunks[ci++]);
    utt.rate    = activeOpts.rate  || 1;
    utt.pitch   = activeOpts.pitch || 1;
    if (chosenVoice) utt.voice = chosenVoice;
    utt.onend   = speakChunk;
    utt.onerror = (e) => { if (e.error !== 'interrupted') speakChunk(); };
    speechSynthesis.speak(utt);
  }

  speakChunk();
}

function stopSpeaking() {
  isSpeaking = false;
  speechRunId++;
  speechSynthesis.cancel();
  activeElevenStream = null;
  try { chrome.runtime.sendMessage({ action: 'elevenlabsStop' }); } catch (_) {}
  clearHighlight();
}

function speakCurrentWithElevenLabs(text) {
  const chunks = chunkText(text, 4500);
  let ci = 0;
  const runId = speechRunId;
  const paragraphIndex = cursor;

  function playNextChunk() {
    if (!isSpeaking || runId !== speechRunId || cursor !== paragraphIndex) return;
    if (ci >= chunks.length) {
      cursor++;
      speakCurrent();
      return;
    }

    const requestId = `${runId}-${paragraphIndex}-${ci}`;
    startElevenLabsStream(requestId, playNextChunk);
    chrome.runtime.sendMessage({
      action: 'elevenlabsTts',
      requestId,
      apiKey: activeOpts.elevenlabsApiKey,
      voiceId: activeOpts.elevenVoiceId,
      text: chunks[ci++],
      modelId: activeOpts.elevenModelId,
      languageCode: activeOpts.elevenLanguage,
      rate: activeOpts.rate,
    }, (resp) => {
      if (!isSpeaking || runId !== speechRunId || cursor !== paragraphIndex) return;
      if (chrome.runtime.lastError || !resp || resp.status === 'error') {
        const error = resp?.error || chrome.runtime.lastError?.message || 'ElevenLabs playback failed.';
        isSpeaking = false;
        activeElevenStream = null;
        clearHighlight();
        try { chrome.runtime.sendMessage({ action: 'readitError', error }); } catch (_) {}
        return;
      }
      if (resp.status === 'aborted') activeElevenStream = null;
    });
  }

  playNextChunk();
}

function startElevenLabsStream(requestId, onDone) {
  activeElevenStream = {
    requestId,
    onDone,
  };
}

function finishElevenLabsStream(requestId) {
  if (!activeElevenStream || activeElevenStream.requestId !== requestId) return;
  const onDone = activeElevenStream.onDone;
  activeElevenStream = null;
  onDone();
}

function reportElevenLabsPlaybackError(error) {
  isSpeaking = false;
  activeElevenStream = null;
  clearHighlight();
  try { chrome.runtime.sendMessage({ action: 'readitError', error }); } catch (_) {}
}

// Split on sentence-ending punctuation that is followed by whitespace or end-of-string.
// Using a lookahead avoids eating the trailing punctuation and handles
// abbreviations / decimals better than a simple character class split.
function chunkText(text, maxLen) {
  maxLen = maxLen || 220;
  // Split on ". ", "! ", "? " or end-of-string after sentence-ending punctuation.
  const raw = text.split(/(?<=[.!?])\s+/);
  const chunks = [];
  let cur = '';
  for (const s of raw) {
    if (!s) continue;
    if (cur && (cur + ' ' + s).length > maxLen) {
      chunks.push(cur.trim());
      cur = s;
    } else {
      cur = cur ? cur + ' ' + s : s;
    }
  }
  if (cur.trim()) chunks.push(cur.trim());
  return chunks.length ? chunks : [text];
}

// ── Message listener ──────────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {

  if (msg.action === 'elevenlabsAudioDone') {
    finishElevenLabsStream(msg.requestId);
    return false;
  }

  if (msg.action === 'elevenlabsAudioError') {
    reportElevenLabsPlaybackError(msg.error || 'ElevenLabs playback failed.');
    return false;
  }

  if (msg.action === 'getState') {
    sendResponse({ speaking: isSpeaking, index: cursor, total: paragraphs.length });
    return true;
  }

  if (msg.action === 'stats') {
    const sel = window.getSelection()?.toString().trim();
    if (sel) {
      const lang    = detectLang(sel);
      const preview = sel.length > 300 ? sel.slice(0, 300) + '…' : sel;
      sendResponse({ total: 1, chars: sel.length, selectionMode: true, preview, lang });
    } else {
      const root    = findContentRoot();
      const paras   = extractParagraphs(root);
      const chars   = paras.reduce((s, p) => s + p.text.length, 0);
      const sample  = paras.slice(0, 8).map(p => p.text).join(' ');
      const lang    = detectLang(sample);
      const rawPrev = paras.slice(0, 4).map(p => p.text).join('\n\n');
      const preview = rawPrev.length > 400 ? rawPrev.slice(0, 400) + '…' : rawPrev;
      sendResponse({ total: paras.length, chars, selectionMode: false, preview, lang });
    }
    return true;
  }

  if (msg.action === 'read') {
    injectStyle();
    const sel = window.getSelection()?.toString().trim();
    if (sel) {
      paragraphs = [{ el: null, text: sel }];
    } else {
      const root = findContentRoot();
      paragraphs = extractParagraphs(root);
    }

    if (!paragraphs.length) { sendResponse({ status: 'no_text' }); return true; }
    if (msg.opts?.engine === 'elevenlabs' && !msg.opts.elevenlabsApiKey) {
      sendResponse({ status: 'missing_api_key' });
      return true;
    }
    if (msg.opts?.engine === 'elevenlabs' && !msg.opts.elevenVoiceId) {
      sendResponse({ status: 'missing_voice' });
      return true;
    }

    const go = () => startFrom(0, msg.opts);
    if (msg.opts?.engine !== 'elevenlabs' && speechSynthesis.getVoices().length === 0) {
      speechSynthesis.onvoiceschanged = () => { speechSynthesis.onvoiceschanged = null; go(); };
    } else {
      go();
    }
    sendResponse({ status: 'started' });
    return true;
  }

  if (msg.action === 'stop') {
    stopSpeaking();
    paragraphs = [];
    sendResponse({ status: 'stopped' });
    return true;
  }

  if (msg.action === 'prev') {
    if (!paragraphs.length) { sendResponse({ status: 'idle' }); return true; }
    // cursor already points at the paragraph currently being spoken.
    // Go back one from that (clamp to 0).
    startFrom(Math.max(0, cursor - 1), activeOpts);
    sendResponse({ status: 'ok' });
    return true;
  }

  if (msg.action === 'next') {
    if (!paragraphs.length) { sendResponse({ status: 'idle' }); return true; }
    startFrom(Math.min(cursor + 1, paragraphs.length - 1), activeOpts);
    sendResponse({ status: 'ok' });
    return true;
  }
});
