/**
 * [Step 1 — Pure Game Engine: Word Database & Custom Pairs]
 * Curated word-pair database and fair pair-selection utilities.
 *
 * Pure ES module with zero DOM or network dependencies so it can run
 * identically in the browser (Phase 1) and on a Node.js server (Phase 2).
 */

export const WORD_CATEGORIES = Object.freeze([
  'Food',
  'Tech',
  'Travel',
  'Everyday',
  'Animals',
  'Entertainment',
]);

/**
 * Built-in curated word pairs.
 * Each pair holds two closely related concepts: `wordA` and `wordB`.
 * Orientation (which becomes Civilian vs. Spy) is randomized per round.
 */
export const BUILTIN_WORD_PAIRS = Object.freeze([
  // Food
  { id: 'food-1', category: 'Food', wordA: 'Coffee', wordB: 'Tea' },
  { id: 'food-2', category: 'Food', wordA: 'Pizza', wordB: 'Burger' },
  { id: 'food-3', category: 'Food', wordA: 'Butter', wordB: 'Margarine' },
  { id: 'food-4', category: 'Food', wordA: 'Sushi', wordB: 'Sashimi' },
  { id: 'food-5', category: 'Food', wordA: 'Pancake', wordB: 'Waffle' },
  { id: 'food-6', category: 'Food', wordA: 'Ice Cream', wordB: 'Gelato' },
  { id: 'food-7', category: 'Food', wordA: 'Apple', wordB: 'Pear' },
  { id: 'food-8', category: 'Food', wordA: 'Noodles', wordB: 'Pasta' },
  { id: 'food-9', category: 'Food', wordA: 'Donut', wordB: 'Bagel' },
  { id: 'food-10', category: 'Food', wordA: 'Lemonade', wordB: 'Iced Tea' },

  // Tech
  { id: 'tech-1', category: 'Tech', wordA: 'Laptop', wordB: 'Tablet' },
  { id: 'tech-2', category: 'Tech', wordA: 'Wi-Fi', wordB: 'Bluetooth' },
  { id: 'tech-3', category: 'Tech', wordA: 'Keyboard', wordB: 'Mouse' },
  { id: 'tech-4', category: 'Tech', wordA: 'Email', wordB: 'Text Message' },
  { id: 'tech-5', category: 'Tech', wordA: 'Podcast', wordB: 'Audiobook' },
  { id: 'tech-6', category: 'Tech', wordA: 'Headphones', wordB: 'Earbuds' },
  { id: 'tech-7', category: 'Tech', wordA: 'Browser', wordB: 'Search Engine' },
  { id: 'tech-8', category: 'Tech', wordA: 'Smartwatch', wordB: 'Fitness Tracker' },
  { id: 'tech-9', category: 'Tech', wordA: 'Camera', wordB: 'Webcam' },
  { id: 'tech-10', category: 'Tech', wordA: 'USB Drive', wordB: 'SD Card' },

  // Travel
  { id: 'travel-1', category: 'Travel', wordA: 'Uber', wordB: 'Taxi' },
  { id: 'travel-2', category: 'Travel', wordA: 'Hotel', wordB: 'Airbnb' },
  { id: 'travel-3', category: 'Travel', wordA: 'Passport', wordB: 'Visa' },
  { id: 'travel-4', category: 'Travel', wordA: 'Train', wordB: 'Subway' },
  { id: 'travel-5', category: 'Travel', wordA: 'Backpack', wordB: 'Suitcase' },
  { id: 'travel-6', category: 'Travel', wordA: 'Beach', wordB: 'Pool' },
  { id: 'travel-7', category: 'Travel', wordA: 'Compass', wordB: 'GPS' },
  { id: 'travel-8', category: 'Travel', wordA: 'Airplane', wordB: 'Helicopter' },
  { id: 'travel-9', category: 'Travel', wordA: 'Camping', wordB: 'Glamping' },
  { id: 'travel-10', category: 'Travel', wordA: 'Cruise', wordB: 'Ferry' },

  // Everyday
  { id: 'everyday-1', category: 'Everyday', wordA: 'Sunglasses', wordB: 'Goggles' },
  { id: 'everyday-2', category: 'Everyday', wordA: 'Pillow', wordB: 'Cushion' },
  { id: 'everyday-3', category: 'Everyday', wordA: 'Umbrella', wordB: 'Raincoat' },
  { id: 'everyday-4', category: 'Everyday', wordA: 'Pencil', wordB: 'Pen' },
  { id: 'everyday-5', category: 'Everyday', wordA: 'Soap', wordB: 'Shampoo' },
  { id: 'everyday-6', category: 'Everyday', wordA: 'Candle', wordB: 'Flashlight' },
  { id: 'everyday-7', category: 'Everyday', wordA: 'Mirror', wordB: 'Window' },
  { id: 'everyday-8', category: 'Everyday', wordA: 'Sneakers', wordB: 'Sandals' },
  { id: 'everyday-9', category: 'Everyday', wordA: 'Notebook', wordB: 'Diary' },
  { id: 'everyday-10', category: 'Everyday', wordA: 'Wallet', wordB: 'Purse' },

  // Animals
  { id: 'animals-1', category: 'Animals', wordA: 'Dog', wordB: 'Wolf' },
  { id: 'animals-2', category: 'Animals', wordA: 'Cat', wordB: 'Tiger' },
  { id: 'animals-3', category: 'Animals', wordA: 'Dolphin', wordB: 'Whale' },
  { id: 'animals-4', category: 'Animals', wordA: 'Eagle', wordB: 'Hawk' },
  { id: 'animals-5', category: 'Animals', wordA: 'Frog', wordB: 'Toad' },
  { id: 'animals-6', category: 'Animals', wordA: 'Butterfly', wordB: 'Moth' },
  { id: 'animals-7', category: 'Animals', wordA: 'Horse', wordB: 'Zebra' },
  { id: 'animals-8', category: 'Animals', wordA: 'Crocodile', wordB: 'Alligator' },
  { id: 'animals-9', category: 'Animals', wordA: 'Penguin', wordB: 'Seagull' },
  { id: 'animals-10', category: 'Animals', wordA: 'Bee', wordB: 'Wasp' },

  // Entertainment
  { id: 'ent-1', category: 'Entertainment', wordA: 'Movie', wordB: 'TV Show' },
  { id: 'ent-2', category: 'Entertainment', wordA: 'Guitar', wordB: 'Ukulele' },
  { id: 'ent-3', category: 'Entertainment', wordA: 'Chess', wordB: 'Checkers' },
  { id: 'ent-4', category: 'Entertainment', wordA: 'Concert', wordB: 'Festival' },
  { id: 'ent-5', category: 'Entertainment', wordA: 'Novel', wordB: 'Comic Book' },
  { id: 'ent-6', category: 'Entertainment', wordA: 'Karaoke', wordB: 'Lip Sync' },
  { id: 'ent-7', category: 'Entertainment', wordA: 'Magic Trick', wordB: 'Illusion' },
  { id: 'ent-8', category: 'Entertainment', wordA: 'Monopoly', wordB: 'UNO' },
  { id: 'ent-9', category: 'Entertainment', wordA: 'Cinema', wordB: 'Theater' },
  { id: 'ent-10', category: 'Entertainment', wordA: 'Painting', wordB: 'Sketch' },
]);

/**
 * Validates a custom player-submitted word pair.
 * @param {string} wordA
 * @param {string} wordB
 * @returns {{ ok: boolean, wordA?: string, wordB?: string, error?: string }}
 */
export function validateWordPair(wordA, wordB) {
  const cleanA = String(wordA ?? '').trim();
  const cleanB = String(wordB ?? '').trim();

  if (!cleanA || !cleanB) {
    return { ok: false, error: 'Both Word A and Word B are required.' };
  }
  if (cleanA.length > 40 || cleanB.length > 40) {
    return { ok: false, error: 'Words must be 40 characters or fewer.' };
  }
  if (cleanA.toLowerCase() === cleanB.toLowerCase()) {
    return { ok: false, error: 'Civilian and Spy words must be different.' };
  }

  return { ok: true, wordA: cleanA, wordB: cleanB };
}

/**
 * Returns all candidate pairs matching the requested category filter.
 * Supports: 'all', 'built-in', 'custom', or any category in WORD_CATEGORIES (case-insensitive).
 *
 * @param {string} category
 * @param {Array<object>} customPairs
 * @returns {Array<object>}
 */
export function getPairsForCategory(category = 'all', customPairs = []) {
  const normalized = String(category ?? 'all').trim().toLowerCase();

  if (normalized === 'custom') {
    return [...customPairs];
  }
  if (normalized === 'built-in') {
    return [...BUILTIN_WORD_PAIRS];
  }
  if (normalized === 'all' || !normalized) {
    return [...BUILTIN_WORD_PAIRS, ...customPairs];
  }

  return [...BUILTIN_WORD_PAIRS, ...customPairs].filter(
    (pair) => pair.category.toLowerCase() === normalized
  );
}

/**
 * Picks an unused word pair from the selected category while avoiding repeats.
 * Automatically resets used history for that category once all pairs are exhausted.
 *
 * @param {string} category
 * @param {Array<string>} usedPairIds
 * @param {Array<object>} [customPairs=[]]
 * @param {object} [options={}]
 * @param {Function} [options.rng=Math.random]
 * @param {Array<string>} [options.activePlayerIds=[]] - Used when preferNonSubmitter is true
 * @param {boolean} [options.preferNonSubmitter=true] - Prefer custom pairs not authored by active players
 * @returns {{ ok: boolean, pair?: object, nextUsedPairIds?: Array<string>, error?: string }}
 */
export function pickWordPair(
  category = 'all',
  usedPairIds = [],
  customPairs = [],
  options = {}
) {
  const {
    rng = Math.random,
    activePlayerIds = [],
    preferNonSubmitter = true,
  } = options;

  const pool = getPairsForCategory(category, customPairs);
  if (pool.length === 0) {
    return {
      ok: false,
      error:
        String(category).toLowerCase() === 'custom'
          ? 'No custom word pairs added yet. Add at least one pair or switch category.'
          : `No word pairs found for category "${category}".`,
    };
  }

  const usedSet = new Set(usedPairIds);
  let available = pool.filter((pair) => !usedSet.has(pair.id));
  let baseUsedIds = [...usedPairIds];

  // Reset history only for pairs belonging to this category once exhausted
  if (available.length === 0) {
    const poolIds = new Set(pool.map((p) => p.id));
    baseUsedIds = baseUsedIds.filter((id) => !poolIds.has(id));
    available = [...pool];
  }

  // If custom pairs are mixed in and preferNonSubmitter is enabled, prefer pairs
  // that were not submitted by someone playing in this round (when alternatives exist).
  let candidatePool = available;
  if (preferNonSubmitter && activePlayerIds.length > 0) {
    const activeSet = new Set(activePlayerIds);
    const nonSpoilerCandidates = available.filter(
      (pair) => !pair.submittedBy || !activeSet.has(pair.submittedBy)
    );
    if (nonSpoilerCandidates.length > 0) {
      candidatePool = nonSpoilerCandidates;
    }
  }

  const index = Math.floor(rng() * candidatePool.length);
  const chosen = candidatePool[index];

  return {
    ok: true,
    pair: chosen,
    nextUsedPairIds: [...baseUsedIds, chosen.id],
  };
}
