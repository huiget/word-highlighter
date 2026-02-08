// COCA Word Highlighter - Content Script
// Uses Compromise.js (loaded as nlp global) for lemmatization

(function () {
    'use strict';

    // ==================== Configuration ====================
    const DEFAULT_THRESHOLD_MIN = 6000;
    const DEFAULT_THRESHOLD_MAX = 0; // 0 means no upper bound
    const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'CODE', 'PRE', 'TEXTAREA', 'INPUT', 'SELECT', 'BUTTON', 'SVG', 'MATH', 'NOSCRIPT', 'IFRAME']);
    const PROCESSED_ATTR = 'data-coca-processed';
    const BATCH_SIZE = 20; // Process N text nodes per batch
    const BATCH_DELAY = 10; // ms between batches
    const MUTATION_DEBOUNCE = 500; // ms debounce for MutationObserver

    // ==================== State ====================
    let cocaRanks = null; // word -> rank
    let thresholdMin = DEFAULT_THRESHOLD_MIN;
    let thresholdMax = DEFAULT_THRESHOLD_MAX;
    let showTooltip = false; // tooltip off by default
    let enabled = true;
    let lemmaCache = new Map(); // cache lemma results
    let processing = false;
    let mutationObserver = null;

    // ==================== Irregular Adjective/Adverb Map ====================
    const IRREGULAR_ADJ_ADV = {
        'better': 'good', 'best': 'good',
        'worse': 'bad', 'worst': 'bad',
        'more': 'much', 'most': 'much',
        'less': 'little', 'least': 'little',
        'further': 'far', 'furthest': 'far', 'farther': 'far', 'farthest': 'far',
        'elder': 'old', 'eldest': 'old', 'older': 'old', 'oldest': 'old',
        'later': 'late', 'latest': 'late', 'latter': 'late',
    };

    // ==================== Lemmatization (ported from epub-reader.html) ====================

    /**
     * Get lemmas from text using Compromise.js with sentence context.
     * Returns Map<lowerWord, {lemma, pos}>
     */
    function getLemmasFromText(text) {
        const lemmaMap = new Map();
        if (!text || text.trim().length === 0) return lemmaMap;

        try {
            const doc = nlp(text);
            const terms = doc.terms().json();

            for (const term of terms) {
                const originalWord = term.text;
                if (!originalWord || originalWord.length < 2) continue;
                if (!/^[a-zA-Z]+$/.test(originalWord)) continue;

                const lowerWord = originalWord.toLowerCase();
                if (lemmaMap.has(lowerWord)) continue;

                // Check cache first
                if (lemmaCache.has(lowerWord)) {
                    lemmaMap.set(lowerWord, lemmaCache.get(lowerWord));
                    continue;
                }

                let lemma = lowerWord;
                let pos = 'Unknown';
                const tags = term.terms?.[0]?.tags || [];

                if (tags.includes('Verb')) {
                    pos = 'Verb';
                    const sentenceDoc = nlp('I ' + originalWord);
                    sentenceDoc.match(originalWord).tag('Verb');
                    const verbs = sentenceDoc.verbs();
                    if (verbs.length) {
                        verbs.toInfinitive();
                        const result = sentenceDoc.text().toLowerCase().trim();
                        const infinitive = result.startsWith('i ') ? result.slice(2).trim() : result;
                        if (infinitive && infinitive.length > 0 && /^[a-z]+$/.test(infinitive)) {
                            lemma = infinitive;
                        }
                    }
                } else if (tags.includes('Noun')) {
                    pos = 'Noun';
                    const wordDoc = nlp(originalWord);
                    const nouns = wordDoc.nouns();
                    if (nouns.length) {
                        nouns.toSingular();
                        const singular = wordDoc.text().toLowerCase().trim();
                        if (singular && singular.length > 0 && /^[a-z]+$/.test(singular)) {
                            lemma = singular;
                        }
                    }
                } else if (tags.includes('Adjective')) {
                    pos = 'Adjective';
                    lemma = getAdjectiveAdverbLemma(lowerWord);
                } else if (tags.includes('Adverb')) {
                    pos = 'Adverb';
                    lemma = getAdjectiveAdverbLemma(lowerWord);
                } else {
                    pos = tags.length > 0 ? tags[0] : 'Unknown';
                }

                const entry = { lemma, pos };
                lemmaMap.set(lowerWord, entry);
                lemmaCache.set(lowerWord, entry);
            }
        } catch (e) {
            console.warn('[COCA Highlighter] getLemmasFromText error:', e);
        }

        return lemmaMap;
    }

    /**
     * Get adjective/adverb base form.
     * Handles irregular forms and regular comparative/superlative patterns.
     */
    function getAdjectiveAdverbLemma(word) {
        if (!word) return word;
        const lower = word.toLowerCase();

        // 1. Check irregular forms
        if (IRREGULAR_ADJ_ADV[lower]) {
            return IRREGULAR_ADJ_ADV[lower];
        }

        // 2. Regular comparative/superlative patterns
        // -iest -> -y (happiest -> happy)
        if (lower.endsWith('iest') && lower.length > 5) {
            return lower.slice(0, -4) + 'y';
        }
        // -ier -> -y (happier -> happy)
        if (lower.endsWith('ier') && lower.length > 4) {
            return lower.slice(0, -3) + 'y';
        }
        // Doubled consonant + est (biggest -> big)
        if (lower.endsWith('est') && lower.length > 5) {
            const base = lower.slice(0, -3);
            if (base.length >= 2 && base[base.length - 1] === base[base.length - 2]) {
                return base.slice(0, -1);
            }
        }
        // Doubled consonant + er (bigger -> big)
        if (lower.endsWith('er') && lower.length > 4) {
            const base = lower.slice(0, -2);
            if (base.length >= 2 && base[base.length - 1] === base[base.length - 2]) {
                return base.slice(0, -1);
            }
        }
        // -est (tallest -> tall)
        if (lower.endsWith('est') && lower.length > 4) {
            const base = lower.slice(0, -3);
            if (/[aeiou][^aeiou]$/.test(base) || /[^aeiou]{2}$/.test(base)) {
                return base;
            }
        }
        // -er (taller -> tall)
        if (lower.endsWith('er') && lower.length > 3) {
            const base = lower.slice(0, -2);
            if (/[aeiou][^aeiou]$/.test(base) || /[^aeiou]{2}$/.test(base)) {
                return base;
            }
        }

        return lower;
    }

    /**
     * Single-word lemma fallback using Compromise.js.
     */
    function getLemma(word) {
        if (!word || word.length < 2) return word;

        const lower = word.toLowerCase();
        if (lemmaCache.has(lower)) {
            return lemmaCache.get(lower).lemma;
        }

        try {
            const doc = nlp(word);

            // Try verb infinitive
            const verbs = doc.verbs();
            if (verbs.length) {
                const infinitive = verbs.toInfinitive().out('text');
                if (infinitive && infinitive.length > 0) {
                    const result = infinitive.toLowerCase();
                    lemmaCache.set(lower, { lemma: result, pos: 'Verb' });
                    return result;
                }
            }

            // Try noun singular
            const nouns = doc.nouns();
            if (nouns.length) {
                const singular = nouns.toSingular().out('text');
                if (singular && singular.length > 0) {
                    const result = singular.toLowerCase();
                    lemmaCache.set(lower, { lemma: result, pos: 'Noun' });
                    return result;
                }
            }

            lemmaCache.set(lower, { lemma: lower, pos: 'Unknown' });
            return lower;
        } catch (e) {
            return lower;
        }
    }

    // ==================== DOM Processing ====================

    /**
     * Check if a node should be skipped (inside script, style, etc.)
     */
    function shouldSkipNode(node) {
        let el = node.parentElement;
        while (el) {
            if (SKIP_TAGS.has(el.tagName)) return true;
            if (el.classList && el.classList.contains('coca-word')) return true;
            if (el.hasAttribute && el.hasAttribute(PROCESSED_ATTR)) return true;
            if (el.isContentEditable) return true;
            el = el.parentElement;
        }
        return false;
    }

    /**
     * Collect all text nodes under element that need processing.
     */
    function collectTextNodes(root) {
        const textNodes = [];
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
            acceptNode: function (node) {
                if (!node.textContent || node.textContent.trim().length === 0) return NodeFilter.FILTER_REJECT;
                if (shouldSkipNode(node)) return NodeFilter.FILTER_REJECT;
                // Check if parent already processed
                if (node.parentElement && node.parentElement.hasAttribute(PROCESSED_ATTR)) return NodeFilter.FILTER_REJECT;
                return NodeFilter.FILTER_ACCEPT;
            }
        });

        while (walker.nextNode()) {
            textNodes.push(walker.currentNode);
        }
        return textNodes;
    }

    /**
     * Process a single text node: find words, lemmatize, check COCA rank, annotate.
     */
    function processTextNode(node) {
        const text = node.textContent;
        if (!text || text.trim().length === 0) return;

        // Extract English words
        const wordMatches = [...text.matchAll(/[a-zA-Z]+(?:-[a-zA-Z]+)*/g)];
        if (wordMatches.length === 0) return;

        // Get lemmas with sentence context
        const lemmaMap = getLemmasFromText(text);

        // Collect words that need annotation
        const annotations = new Map();
        for (const match of wordMatches) {
            const word = match[0];
            if (word.length < 2) continue;

            const lowerWord = word.toLowerCase();
            const lemmaInfo = lemmaMap.get(lowerWord);
            const lemma = lemmaInfo?.lemma || getLemma(word);
            const rank = cocaRanks[lemma];

            // Also try the original word if lemma lookup fails
            const finalRank = rank || cocaRanks[lowerWord];

            if (finalRank && finalRank > thresholdMin && (thresholdMax === 0 || finalRank <= thresholdMax)) {
                if (!annotations.has(lowerWord)) {
                    annotations.set(lowerWord, { rank: finalRank, lemma });
                }
            }
        }

        if (annotations.size === 0) return;

        // Build regex for all words to annotate
        const wordsToMatch = Array.from(annotations.keys()).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        const regex = new RegExp(`\\b(${wordsToMatch.join('|')})\\b`, 'gi');

        // Create document fragment with annotated words
        const fragment = document.createDocumentFragment();
        let lastIndex = 0;
        let match;

        while ((match = regex.exec(text)) !== null) {
            // Add text before match
            if (match.index > lastIndex) {
                fragment.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
            }

            const word = match[1];
            const info = annotations.get(word.toLowerCase());
            if (info) {
                const span = document.createElement('span');
                span.className = 'coca-word';
                span.setAttribute(PROCESSED_ATTR, '1');
                span.textContent = word;

                if (showTooltip) {
                    const tooltip = document.createElement('span');
                    tooltip.className = 'coca-tooltip';
                    tooltip.textContent = `${info.lemma} [COCA: ${info.rank}]`;
                    span.appendChild(tooltip);
                }

                fragment.appendChild(span);
            } else {
                fragment.appendChild(document.createTextNode(word));
            }

            lastIndex = regex.lastIndex;
        }

        // Add remaining text
        if (lastIndex < text.length) {
            fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
        }

        // Replace original text node
        if (lastIndex > 0) {
            node.parentNode.replaceChild(fragment, node);
        }
    }

    /**
     * Process text nodes in batches to avoid blocking UI.
     */
    function processInBatches(textNodes) {
        return new Promise((resolve) => {
            let index = 0;

            function processBatch() {
                const end = Math.min(index + BATCH_SIZE, textNodes.length);
                for (let i = index; i < end; i++) {
                    try {
                        // Check if the node is still in the DOM
                        if (textNodes[i].parentNode) {
                            processTextNode(textNodes[i]);
                        }
                    } catch (e) {
                        // Skip nodes that cause errors
                    }
                }
                index = end;

                if (index < textNodes.length) {
                    setTimeout(processBatch, BATCH_DELAY);
                } else {
                    resolve();
                }
            }

            processBatch();
        });
    }

    /**
     * Process all text in the document body.
     */
    async function processPage() {
        if (!cocaRanks || !enabled || processing) return;
        processing = true;

        try {
            const textNodes = collectTextNodes(document.body);
            if (textNodes.length > 0) {
                console.log(`[COCA Highlighter] Processing ${textNodes.length} text nodes...`);
                await processInBatches(textNodes);
                console.log('[COCA Highlighter] Done processing.');
            }
        } catch (e) {
            console.error('[COCA Highlighter] processPage error:', e);
        } finally {
            processing = false;
        }
    }

    /**
     * Process a specific element (for MutationObserver).
     */
    async function processElement(element) {
        if (!cocaRanks || !enabled || !element || element.nodeType !== Node.ELEMENT_NODE) return;
        if (SKIP_TAGS.has(element.tagName)) return;
        if (element.hasAttribute(PROCESSED_ATTR)) return;

        const textNodes = collectTextNodes(element);
        if (textNodes.length > 0) {
            await processInBatches(textNodes);
        }
    }

    // ==================== Clear Annotations ====================

    function clearAnnotations() {
        const annotated = document.querySelectorAll('.coca-word');
        annotated.forEach(span => {
            const text = span.childNodes[0]?.textContent || span.textContent;
            const textNode = document.createTextNode(text);
            span.parentNode.replaceChild(textNode, span);
        });
    }

    // ==================== MutationObserver ====================

    let mutationTimer = null;
    let pendingMutations = [];

    function setupMutationObserver() {
        if (mutationObserver) {
            mutationObserver.disconnect();
        }

        mutationObserver = new MutationObserver((mutations) => {
            if (!enabled || !cocaRanks) return;

            for (const mutation of mutations) {
                for (const node of mutation.addedNodes) {
                    if (node.nodeType === Node.ELEMENT_NODE && !SKIP_TAGS.has(node.tagName)) {
                        pendingMutations.push(node);
                    }
                }
            }

            // Debounce processing
            if (mutationTimer) clearTimeout(mutationTimer);
            mutationTimer = setTimeout(async () => {
                const nodes = [...pendingMutations];
                pendingMutations = [];

                for (const node of nodes) {
                    if (node.isConnected) {
                        await processElement(node);
                    }
                }
            }, MUTATION_DEBOUNCE);
        });

        mutationObserver.observe(document.body, {
            childList: true,
            subtree: true
        });
    }

    // ==================== Message Handling ====================

    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        if (message.type === 'toggleHighlight') {
            enabled = message.enabled;
            if (enabled) {
                processPage();
                setupMutationObserver();
            } else {
                clearAnnotations();
                if (mutationObserver) mutationObserver.disconnect();
            }
            sendResponse({ success: true });
        }

        if (message.type === 'updateSettings') {
            const needReprocess =
                message.thresholdMin !== thresholdMin ||
                message.thresholdMax !== thresholdMax ||
                message.showTooltip !== showTooltip;

            if (message.thresholdMin !== undefined) thresholdMin = message.thresholdMin;
            if (message.thresholdMax !== undefined) thresholdMax = message.thresholdMax;
            if (message.showTooltip !== undefined) showTooltip = message.showTooltip;

            if (needReprocess) {
                clearAnnotations();
                if (enabled) {
                    document.querySelectorAll(`[${PROCESSED_ATTR}]`).forEach(el => el.removeAttribute(PROCESSED_ATTR));
                    processPage();
                }
            }
            sendResponse({ success: true });
        }

        if (message.type === 'getStatus') {
            sendResponse({ enabled, thresholdMin, thresholdMax, showTooltip, loaded: !!cocaRanks });
        }
    });

    // ==================== Initialization ====================

    async function init() {
        // Load settings
        try {
            const settings = await chrome.storage.sync.get(['enabled', 'thresholdMin', 'thresholdMax', 'showTooltip']);
            if (settings.enabled !== undefined) enabled = settings.enabled;
            if (settings.thresholdMin !== undefined) thresholdMin = settings.thresholdMin;
            if (settings.thresholdMax !== undefined) thresholdMax = settings.thresholdMax;
            if (settings.showTooltip !== undefined) showTooltip = settings.showTooltip;
        } catch (e) {
            // Use defaults
        }

        if (!enabled) {
            console.log('[COCA Highlighter] Disabled, skipping.');
            return;
        }

        // Load COCA data from background
        try {
            const response = await chrome.runtime.sendMessage({ type: 'getCOCAData' });
            if (response && response.cocaRanks) {
                cocaRanks = response.cocaRanks;
                console.log(`[COCA Highlighter] Loaded ${response.totalWords} COCA words, range: ${thresholdMin}-${thresholdMax || '∞'}`);
            } else {
                console.warn('[COCA Highlighter] No COCA data received. Extension may need reloading.');
                return;
            }
        } catch (e) {
            console.error('[COCA Highlighter] Failed to load COCA data:', e);
            return;
        }

        // Process the page
        await processPage();

        // Watch for dynamic content
        setupMutationObserver();
    }

    // Start when DOM is ready
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
