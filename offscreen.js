let activeAudio = null;
let activeUrl = '';

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.action === 'offscreenPlayAudio') {
    playAudio(msg.requestId, msg.audioUrl)
      .then(() => sendResponse({ status: 'ok' }))
      .catch((err) => sendResponse({ status: 'error', error: err.message }));
    return true;
  }

  if (msg.action === 'offscreenStopAudio') {
    stopAudio();
    sendResponse({ status: 'stopped' });
    return true;
  }
});

async function playAudio(requestId, audioUrl) {
  stopAudio();

  activeUrl = audioUrl;
  activeAudio = new Audio(activeUrl);
  activeAudio.onended = () => {
    stopAudio();
    chrome.runtime.sendMessage({ action: 'offscreenAudioDone', requestId });
  };
  activeAudio.onerror = () => {
    const mediaError = activeAudio?.error;
    const error = mediaError
      ? `Audio decode failed. MediaError code: ${mediaError.code}`
      : 'ElevenLabs audio playback failed.';
    stopAudio();
    chrome.runtime.sendMessage({ action: 'offscreenAudioError', requestId, error });
  };
  await activeAudio.play();
}

function stopAudio() {
  if (activeAudio) {
    activeAudio.onended = null;
    activeAudio.onerror = null;
    activeAudio.pause();
    activeAudio.src = '';
    activeAudio = null;
  }
  if (activeUrl && activeUrl.startsWith('blob:')) {
    URL.revokeObjectURL(activeUrl);
  }
  activeUrl = '';
}
