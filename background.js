chrome.commands.onCommand.addListener((command) => {
  if (command !== 'read-selection') return;

  chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
    if (!tab?.id) return;

    chrome.storage.local.get(['rate', 'pitch', 'voice'], (settings) => {
      const opts = {
        rate: parseFloat(settings.rate || '1'),
        pitch: parseFloat(settings.pitch || '1'),
        voice: settings.voice || '',
      };

      chrome.tabs.sendMessage(tab.id, { action: 'read', opts });
    });
  });
});
