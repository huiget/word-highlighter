// COCA Word Highlighter - Popup Script

document.addEventListener('DOMContentLoaded', async () => {
    const toggleEnabled = document.getElementById('toggle-enabled');
    const toggleTooltip = document.getElementById('toggle-tooltip');
    const thresholdMinNumber = document.getElementById('threshold-min-number');
    const thresholdMinRange = document.getElementById('threshold-min-range');
    const enableMax = document.getElementById('enable-max');
    const thresholdMaxNumber = document.getElementById('threshold-max-number');
    const thresholdMaxRange = document.getElementById('threshold-max-range');
    const btnRefresh = document.getElementById('btn-refresh');
    const statusBar = document.getElementById('status-bar');

    // Load saved settings
    const settings = await chrome.storage.sync.get([
        'enabled', 'thresholdMin', 'thresholdMax', 'showTooltip'
    ]);
    const enabled = settings.enabled !== undefined ? settings.enabled : true;
    const thresholdMin = settings.thresholdMin !== undefined ? settings.thresholdMin : 6000;
    const thresholdMax = settings.thresholdMax !== undefined ? settings.thresholdMax : 0;
    const showTooltip = settings.showTooltip !== undefined ? settings.showTooltip : false;

    // Initialize UI
    toggleEnabled.checked = enabled;
    toggleTooltip.checked = showTooltip;
    thresholdMinNumber.value = thresholdMin;
    thresholdMinRange.value = thresholdMin;

    if (thresholdMax > 0) {
        enableMax.checked = true;
        thresholdMaxNumber.value = thresholdMax;
        thresholdMaxRange.value = thresholdMax;
        thresholdMaxNumber.disabled = false;
        thresholdMaxRange.disabled = false;
    } else {
        enableMax.checked = false;
        thresholdMaxNumber.disabled = true;
        thresholdMaxRange.disabled = true;
    }

    updateStatus(enabled);

    // ---- Toggle enabled ----
    toggleEnabled.addEventListener('change', async () => {
        const newEnabled = toggleEnabled.checked;
        await chrome.storage.sync.set({ enabled: newEnabled });
        updateStatus(newEnabled);

        try {
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            if (tab?.id) {
                await chrome.tabs.sendMessage(tab.id, {
                    type: 'toggleHighlight',
                    enabled: newEnabled
                });
            }
        } catch (e) { /* Tab might not have content script */ }
    });

    // ---- Toggle tooltip ----
    toggleTooltip.addEventListener('change', async () => {
        const newVal = toggleTooltip.checked;
        await chrome.storage.sync.set({ showTooltip: newVal });
        await notifySettings({ showTooltip: newVal });
    });

    // ---- Threshold min ----
    thresholdMinNumber.addEventListener('change', async () => {
        let value = clamp(parseInt(thresholdMinNumber.value), 1, 60000);
        thresholdMinNumber.value = value;
        thresholdMinRange.value = value;
        await chrome.storage.sync.set({ thresholdMin: value });
        await notifySettings({ thresholdMin: value });
    });

    thresholdMinRange.addEventListener('input', () => {
        thresholdMinNumber.value = thresholdMinRange.value;
    });

    thresholdMinRange.addEventListener('change', async () => {
        const value = parseInt(thresholdMinRange.value);
        thresholdMinNumber.value = value;
        await chrome.storage.sync.set({ thresholdMin: value });
        await notifySettings({ thresholdMin: value });
    });

    // ---- Enable max checkbox ----
    enableMax.addEventListener('change', async () => {
        const checked = enableMax.checked;
        thresholdMaxNumber.disabled = !checked;
        thresholdMaxRange.disabled = !checked;

        const maxVal = checked ? parseInt(thresholdMaxNumber.value) : 0;
        await chrome.storage.sync.set({ thresholdMax: maxVal });
        await notifySettings({ thresholdMax: maxVal });
    });

    // ---- Threshold max ----
    thresholdMaxNumber.addEventListener('change', async () => {
        if (!enableMax.checked) return;
        let value = clamp(parseInt(thresholdMaxNumber.value), 1, 60000);
        thresholdMaxNumber.value = value;
        thresholdMaxRange.value = value;
        await chrome.storage.sync.set({ thresholdMax: value });
        await notifySettings({ thresholdMax: value });
    });

    thresholdMaxRange.addEventListener('input', () => {
        thresholdMaxNumber.value = thresholdMaxRange.value;
    });

    thresholdMaxRange.addEventListener('change', async () => {
        if (!enableMax.checked) return;
        const value = parseInt(thresholdMaxRange.value);
        thresholdMaxNumber.value = value;
        await chrome.storage.sync.set({ thresholdMax: value });
        await notifySettings({ thresholdMax: value });
    });

    // ---- Refresh button ----
    btnRefresh.addEventListener('click', async () => {
        try {
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            if (tab?.id) {
                await chrome.tabs.reload(tab.id);
                window.close();
            }
        } catch (e) {
            statusBar.textContent = '刷新失败';
        }
    });

    // ---- Helpers ----
    function clamp(val, min, max) {
        if (isNaN(val)) return min;
        return Math.max(min, Math.min(max, val));
    }

    async function notifySettings(partial) {
        try {
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            if (tab?.id) {
                // Always send the full current state
                const msg = {
                    type: 'updateSettings',
                    thresholdMin: parseInt(thresholdMinNumber.value),
                    thresholdMax: enableMax.checked ? parseInt(thresholdMaxNumber.value) : 0,
                    showTooltip: toggleTooltip.checked,
                    ...partial
                };
                await chrome.tabs.sendMessage(tab.id, msg);
            }
        } catch (e) { /* Tab might not have content script */ }
    }

    function updateStatus(isEnabled) {
        if (isEnabled) {
            const min = thresholdMinNumber.value;
            const maxEnabled = enableMax.checked;
            const max = maxEnabled ? thresholdMaxNumber.value : '∞';
            statusBar.textContent = `已启用 · 范围: ${min} - ${max}`;
            statusBar.className = 'status-bar active';
        } else {
            statusBar.textContent = '已禁用';
            statusBar.className = 'status-bar';
        }
    }
});
