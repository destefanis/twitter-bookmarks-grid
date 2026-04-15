// Heuristic auto-tagger for bookmarks-data.json
// Re-runnable: reads bookmarks-data.json, writes bm.tags in place.
// Edit TAG_RULES below to adjust the vocabulary.

const fs = require("fs");
const path = require("path");

const DATA_PATH = path.join(__dirname, "bookmarks-data.json");

// Single source of truth for the vocabulary.
// Each tag maps to one regex alternation. Word boundaries are required —
// bare "ai" must not match "said", bare "ui" must not match "build".
const TAG_RULES = {
  ai: /\b(ai|llm|llms|gpt|claude|anthropic|openai|agent|agents|agentic|rag|diffusion|midjourney|neural|transformer|transformers|ml)\b/i,
  code: /\b(rust|python|react|svelte|nextjs|next\.js|typescript|javascript|swift|ios|android|github|git|cli|terminal|vim|neovim|docker|kubernetes|linux|api|apis|npm|node|nodejs)\b/i,
  design: /\b(figma|typography|typeface|typefaces|font|fonts|glyph|glyphs|color|colour|colors|colours|ux|ui|brand|branding|logo|logos|poster|posters|layout|layouts|grid|grids|zine|zines|magazine|magazines|bauhaus|swiss)\b/i,
  "3d": /\b(3d|blender|render|renders|rendering|houdini|cinema\s*4d|c4d|unreal|unity|shader|shaders|webgl|three\.?js)\b/i,
  crypto: /\b(crypto|bitcoin|btc|ethereum|eth|solana|defi|nft|nfts|dao|token|tokens|web3)\b/i,
  hardware: /\b(raspberry|arduino|esp32|chip|chips|gpu|gpus|keyboard|keyboards|mechanical|nixie|crt|crts|oscilloscope|drone|drones|robot|robots|robotics)\b/i,
  games: /\b(game|games|gaming|unity|unreal)\b/i,
  art: /\b(art|anime|manga|pixel|retro|vintage)\b/i,
  photo: /\b(photo|photos|photograph|photographs|photography|camera|cameras|lens|lenses|film|films)\b/i,
  music: /\b(music|synth|synths|synthesizer|audio|ambient|record|records|vinyl|album|albums)\b/i,
  reading: /\b(essay|essays|book|books|reading|poem|poems|poetry|story|stories|paper|papers|arxiv)\b/i,
  science: /\b(math|maths|physics|science|nasa|mars|space|rocket|rockets|research)\b/i,
  nature: /\b(plant|plants|garden|gardens|dog|dogs|cat|cats|bird|birds|mushroom|mushrooms|nature|hiking|forest|forests|mountain|mountains|ocean|oceans|wave|waves)\b/i,
  finance: /\b(market|markets|stock|stocks|fed|economy|finance|financial)\b/i,
  startup: /\b(startup|startups|founder|founders|vc|funding|saas)\b/i,
  tools: /\b(tool|tools|dashboard|dashboards|chart|charts|dataviz|visualization|visualisation)\b/i,
  memes: /\b(meme|memes|joke|jokes)\b/i,
  fashion: /\b(fashion|outfit|outfits|watch|watches|sneaker|sneakers)\b/i,
  food: /\b(food|recipe|recipes|cooking)\b/i,
  cars: /\b(car|cars)\b/i,
  architecture: /\b(architecture|architectural|interior|interiors)\b/i,
};

const deriveTags = (bm) => {
  const tags = new Set();
  const text = (bm.text || "").toLowerCase();

  for (const [tag, re] of Object.entries(TAG_RULES)) {
    if (re.test(text)) tags.add(tag);
  }

  // Auto-tags from media type
  if (Array.isArray(bm.images)) {
    for (const img of bm.images) {
      if (img.type === "video") tags.add("video");
      else if (img.type === "animated_gif") tags.add("gif");
    }
  }

  return [...tags];
};

const main = () => {
  const raw = fs.readFileSync(DATA_PATH, "utf8");
  const data = JSON.parse(raw);

  // Support both shapes: array or { folders, bookmarks }
  const bookmarks = Array.isArray(data) ? data : data.bookmarks || [];

  const counts = {};
  let untagged = 0;

  for (const bm of bookmarks) {
    const tags = deriveTags(bm);
    bm.tags = tags;
    if (tags.length === 0) untagged++;
    for (const t of tags) counts[t] = (counts[t] || 0) + 1;
  }

  fs.writeFileSync(DATA_PATH, JSON.stringify(data, null, 2));

  const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  const total = bookmarks.length;

  console.log(`\nTagged ${total} bookmarks (${total - untagged} matched, ${untagged} untagged)\n`);
  const pad = Math.max(...sorted.map(([t]) => t.length));
  for (const [tag, count] of sorted) {
    const pct = ((count / total) * 100).toFixed(1);
    console.log(`  ${tag.padEnd(pad)}  ${String(count).padStart(6)}  (${pct}%)`);
  }
  console.log("");
};

main();
