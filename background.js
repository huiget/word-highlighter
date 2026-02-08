// COCA Word Highlighter - Background Service Worker

// Load COCA word list on install and store in chrome.storage.local
chrome.runtime.onInstalled.addListener(async () => {
    console.log('[COCA Highlighter] Extension installed, loading word list...');
    await loadCOCAList();
});

// Also load on startup in case storage was cleared
chrome.runtime.onStartup.addListener(async () => {
    const result = await chrome.storage.local.get('cocaLoaded');
    if (!result.cocaLoaded) {
        console.log('[COCA Highlighter] COCA list not found, reloading...');
        await loadCOCAList();
    }
});

async function loadCOCAList() {
    try {
        const url = chrome.runtime.getURL('data/COCA60000.txt');
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);

        const text = await response.text();
        const lines = text.trim().split('\n');

        // Build word -> rank mapping (keep smallest rank for duplicates)
        // First pass: deduplicate, keeping the first (smallest) rank
        const wordRanks = new Map();
        for (let i = 0; i < lines.length; i++) {
            const word = lines[i].toLowerCase().trim();
            if (word && !wordRanks.has(word)) {
                wordRanks.set(word, i + 1); // rank is 1-based, first occurrence wins
            }
        }

        // Split into chunks to avoid chrome.storage.local size limits per item
        const CHUNK_SIZE = 10000;
        const chunks = {};
        let chunkIndex = 0;
        let count = 0;

        for (const [word, rank] of wordRanks) {
            if (count % CHUNK_SIZE === 0) {
                chunkIndex = Math.floor(count / CHUNK_SIZE);
                chunks[`coca_chunk_${chunkIndex}`] = {};
            }
            chunks[`coca_chunk_${chunkIndex}`][word] = rank;
            count++;
        }

        // Store all chunks + metadata
        chunks.cocaLoaded = true;
        chunks.cocaChunkCount = Object.keys(chunks).filter(k => k.startsWith('coca_chunk_')).length;
        chunks.cocaTotalWords = wordRanks.size;

        await chrome.storage.local.set(chunks);
        console.log(`[COCA Highlighter] Loaded ${wordRanks.size} unique words (from ${lines.length} lines) in ${chunks.cocaChunkCount} chunks`);
    } catch (e) {
        console.error('[COCA Highlighter] Failed to load COCA list:', e);
    }
}

// Handle messages from content script and popup
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === 'getCOCAData') {
        // Return all COCA chunks to content script
        chrome.storage.local.get(null, (data) => {
            const cocaRanks = {};
            for (const key of Object.keys(data)) {
                if (key.startsWith('coca_chunk_')) {
                    Object.assign(cocaRanks, data[key]);
                }
            }
            sendResponse({ cocaRanks, totalWords: data.cocaTotalWords || 0 });
        });
        return true; // async response
    }

    if (message.type === 'reloadCOCA') {
        loadCOCAList().then(() => sendResponse({ success: true }));
        return true;
    }
});
