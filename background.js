const ELEVENLABS_API = 'https://api.elevenlabs.io/v1';
const ttsControllers = new Map();
const playbackRoutes = new Map();

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === 'elevenlabsVoices') {
    fetchElevenLabsVoices(msg.apiKey)
      .then((voices) => sendResponse({ status: 'ok', voices }))
      .catch((err) => sendResponse({ status: 'error', error: err.message }));
    return true;
  }

  if (msg.action === 'elevenlabsTts') {
    const tabId = sender.tab?.id || msg.tabId || 0;
    const controller = new AbortController();
    const key = `${tabId}:${msg.requestId || 'current'}`;
    ttsControllers.set(key, controller);
    playbackRoutes.set(msg.requestId, tabId);

    generateAndPlayElevenLabsAudio(msg, controller.signal)
      .catch((err) => {
        if (err.name !== 'AbortError') {
          chrome.tabs.sendMessage(tabId, {
            action: 'elevenlabsAudioError',
            requestId: msg.requestId,
            error: err.message,
          });
        }
      })
      .finally(() => ttsControllers.delete(key));

    sendResponse({ status: 'streaming' });
    return true;
  }

  if (msg.action === 'elevenlabsStop') {
    const tabId = sender.tab?.id || msg.tabId || 0;
    for (const [key, controller] of ttsControllers) {
      if (!tabId || key.startsWith(`${tabId}:`)) {
        controller.abort();
        ttsControllers.delete(key);
      }
    }
    chrome.runtime.sendMessage({ action: 'offscreenStopAudio' });
    sendResponse({ status: 'stopped' });
    return true;
  }

  if (msg.action === 'offscreenAudioDone') {
    const tabId = playbackRoutes.get(msg.requestId);
    playbackRoutes.delete(msg.requestId);
    if (tabId) chrome.tabs.sendMessage(tabId, { action: 'elevenlabsAudioDone', requestId: msg.requestId });
    return false;
  }

  if (msg.action === 'offscreenAudioError') {
    const tabId = playbackRoutes.get(msg.requestId);
    playbackRoutes.delete(msg.requestId);
    if (tabId) {
      chrome.tabs.sendMessage(tabId, {
        action: 'elevenlabsAudioError',
        requestId: msg.requestId,
        error: msg.error || 'ElevenLabs audio playback failed.',
      });
    }
    return false;
  }
});

async function fetchElevenLabsVoices(apiKey) {
  if (!apiKey) throw new Error('Missing ElevenLabs API key.');
  const resp = await fetch(`${ELEVENLABS_API}/voices`, {
    headers: { 'xi-api-key': apiKey },
  });
  if (!resp.ok) throw new Error(await errorText(resp, 'Could not load ElevenLabs voices.'));
  const data = await resp.json();
  return (data.voices || []).map((v) => ({
    id: v.voice_id,
    name: v.name,
    category: v.category,
    labels: v.labels || {},
    languages: (v.verified_languages || [])
      .map((l) => l.language || l.language_code || l.locale)
      .filter(Boolean),
  }));
}

async function generateAndPlayElevenLabsAudio(msg, signal) {
  const audio = await fetchElevenLabsAudio(msg, signal);
  await ensureOffscreenDocument();
  const audioUrl = arrayBufferToDataUrl(audio, 'audio/mpeg');
  const resp = await chrome.runtime.sendMessage({
    action: 'offscreenPlayAudio',
    requestId: msg.requestId,
    audioUrl,
  });
  if (resp?.status === 'error') throw new Error(resp.error || 'ElevenLabs audio playback failed.');
}

async function fetchElevenLabsAudio(msg, signal) {
  const { apiKey, voiceId, text, modelId, languageCode, rate } = msg;
  if (!apiKey) throw new Error('Missing ElevenLabs API key.');
  if (!voiceId) throw new Error('Choose an ElevenLabs voice first.');
  if (!text) throw new Error('No text to read.');

  const url = `${ELEVENLABS_API}/text-to-speech/${encodeURIComponent(voiceId)}/stream?output_format=mp3_44100_128`;
  const body = {
    text,
    model_id: modelId || 'eleven_v3',
    voice_settings: {
      stability: 0.5,
      similarity_boost: 0.75,
      style: 0,
      use_speaker_boost: true,
      speed: Math.min(1.2, Math.max(0.7, Number(rate) || 1)),
    },
  };
  if (languageCode) body.language_code = languageCode;

  const resp = await fetch(url, {
    method: 'POST',
    signal,
    headers: {
      'xi-api-key': apiKey,
      'Content-Type': 'application/json',
      'Accept': 'audio/mpeg',
    },
    body: JSON.stringify(body),
  });
  if (!resp.ok) throw new Error(await errorText(resp, 'ElevenLabs could not generate audio.'));

  const chunks = [];
  const reader = resp.body.getReader();
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  const audio = await new Blob(chunks, { type: 'audio/mpeg' }).arrayBuffer();
  if (!looksLikeMp3(audio)) {
    const sample = new TextDecoder().decode(audio.slice(0, 180));
    throw new Error(`ElevenLabs returned unsupported audio data: ${sample || resp.headers.get('content-type') || 'unknown format'}`);
  }
  return audio;
}

function looksLikeMp3(audio) {
  const bytes = new Uint8Array(audio.slice(0, 4));
  const id3 = bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33;
  const frameSync = bytes[0] === 0xFF && (bytes[1] & 0xE0) === 0xE0;
  return id3 || frameSync;
}

function arrayBufferToDataUrl(buffer, mimeType) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;

  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }

  return `data:${mimeType};base64,${btoa(binary)}`;
}

async function ensureOffscreenDocument() {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['AUDIO_PLAYBACK'],
    justification: 'Play generated text-to-speech audio from the extension context.',
  });
}

async function errorText(resp, fallback) {
  try {
    const text = await resp.text();
    if (text) return `${fallback} (${resp.status}) ${text.slice(0, 180)}`;
  } catch (_) {}
  return `${fallback} (${resp.status})`;
}
