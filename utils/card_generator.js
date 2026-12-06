import {createCanvas, loadImage} from "canvas";
import logger from "./logger.js";

// Cache for loaded images to reduce API calls and improve performance
const imageCache = new Map();
const CACHE_MAX_SIZE = 200;
const CACHE_TTL = 3600000; // 1 hour

// Icône SVG op.gg convertie en Data URL (aucune requête réseau requise)
const GOLD_ICON_SVG = `data:image/svg+xml;base64,${Buffer.from(`
<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="none" viewBox="0 0 16 16">
  <path fill="#EAB308" fill-rule="evenodd" d="M14 7.299c0 .917-.965 1.758-2.4 2.213V10.9c0 1.368-2.148 2.568-4.8 2.568S2 12.267 2 10.899V8.835c0-.917.965-1.759 2.4-2.214V5.235c0-1.368 2.148-2.568 4.8-2.568s4.8 1.2 4.8 2.568zM9.2 9.867c-1.783 0-3.339-.543-4.167-1.314a4.8 4.8 0 0 0-1.113.534v1.56a4.8 4.8 0 0 0 2.88.768 4.8 4.8 0 0 0 2.88-.768v-.794a9 9 0 0 1-.48.014" clip-rule="evenodd"/>
</svg>
`).toString('base64')}`;

function cleanImageCache() {
    if (imageCache.size > CACHE_MAX_SIZE) {
        const entriesToDelete = imageCache.size - CACHE_MAX_SIZE;
        const keys = Array.from(imageCache.keys());
        for (let i = 0; i < entriesToDelete; i++) {
            imageCache.delete(keys[i]);
        }
        logger.debug(`Cleaned ${entriesToDelete} entries from image cache`);
    }
}

// Height of the active-traits row drawn above each comp
const TRAIT_ROW_HEIGHT = 40;

// Trait style (Riot): 1 bronze, 2 silver, 3 gold / unique, 4 prismatic
const TRAIT_STYLE_COLORS = {
    1: "#B8875E",
    2: "#A9BCC2",
    3: "#E8B830",
    4: "#C9A2F5"
};

// Unit border by cost (rarity 0 = 1 cost ... 4 = 5 cost; Riot sometimes sends 6 for 5 cost)
const COST_COLORS = ["#9E9E9E", "#1EB45F", "#2F8BEB", "#B43CE6", "#F0B428"];

function costColor(rarity) {
    const cost = rarity === 6 ? 5 : (rarity ?? 0) + 1;
    return COST_COLORS[Math.min(Math.max(cost, 1), 5) - 1];
}

// Card accent by result: gold for 1st, green for a win (top 4 solo / top 2 Double Up), red otherwise
function resultColor(placement, mode, win) {
    if (placement === 1) return "#F0B428";
    const won = typeof win === "boolean" ? win : placement <= (mode === "doubleup" ? 2 : 4);
    return won ? "#2ECC71" : "#E74C3C";
}

// Riot round index -> stage label: 1-1..1-4, then 7 rounds per stage (round 28 -> 5-3)
function formatStage(round) {
    if (!round) return null;
    if (round <= 4) return `1-${round}`;
    return `${Math.floor((round - 5) / 7) + 2}-${((round - 5) % 7) + 1}`;
}

function formatDuration(seconds) {
    if (!seconds) return null;
    const total = Math.round(seconds);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

// Grey hexagon with a dash, in place of a rank emblem
function drawUnrankedBadge(ctx, cx, cy, r) {
    const hexagon = (radius) => {
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
            const a = Math.PI / 6 + i * Math.PI / 3;
            ctx.lineTo(cx + radius * Math.cos(a), cy + radius * Math.sin(a));
        }
        ctx.closePath();
    };

    hexagon(r);
    ctx.fillStyle = "#1f1f1f";
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#6b6b6b";
    ctx.stroke();

    hexagon(r - 7);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "#3d3d3d";
    ctx.stroke();

    ctx.fillStyle = "#8a8a8a";
    ctx.fillRect(cx - 11, cy - 2, 22, 4);
}

function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}

// Last set whose rank icons and items are on op.gg, used when the current set has none yet
const FALLBACK_ASSET_SET = 18;

// Set 19+ units whose op.gg tile name is not the plain lowercase name
// Keyed by full id (da_akali_truedamage19) or by cleaned name (baronnashor)
const OPGG_CHAMP_NAMES = {
    da_akali_truedamage19: 'akali-true-damage',
    akalikda: 'akali-kda',
    baronnashor: 'baron-nashor',
    drmundo: 'dr-mundo',
    twistedfate: 'twisted-fate',
    nunu: 'nunu-willump',
    leesin: 'lee-sin',
    missfortune: 'miss-fortune',
    renataglasc: 'renata-glasc'
};

// Try each URL in order and return the first image that loads, else a placeholder
async function loadFirstImage(urls, fallbackColor = '#333') {
    const unique = [...new Set(urls)];
    for (let i = 0; i < unique.length - 1; i++) {
        const cached = imageCache.get(unique[i]);
        if (cached && Date.now() - cached.timestamp < CACHE_TTL) return cached.image;
        try {
            const image = await loadImage(unique[i]);
            imageCache.set(unique[i], {image, timestamp: Date.now()});
            cleanImageCache();
            return image;
        } catch {
            logger.debug(`Image not found, trying fallback: ${unique[i]}`);
        }
    }
    return loadImageWithCache(unique[unique.length - 1], fallbackColor);
}

async function loadImageWithCache(url, fallbackColor = '#333') {
    try {
        // Check cache first
        if (imageCache.has(url)) {
            const cached = imageCache.get(url);
            if (Date.now() - cached.timestamp < CACHE_TTL) {
                return cached.image;
            } else {
                imageCache.delete(url);
            }
        }

        const image = await loadImage(url);

        // Store in cache
        imageCache.set(url, {
            image,
            timestamp: Date.now()
        });

        cleanImageCache();

        return image;
    } catch (err) {
        logger.warn(`Failed to load image: ${url}`, {
            error: err.message
        });

        // Return a placeholder colored rectangle
        const canvas = createCanvas(60, 60);
        const ctx = canvas.getContext('2d');

        ctx.fillStyle = fallbackColor;
        ctx.fillRect(0, 0, 60, 60);

        return canvas;
    }
}

export async function generateMatchCard(
    user,
    data,
    rank,
    lpChange,
    placement,
    teammate = null,
    mode = "solo",
    set
) {
    if (!user || !data || (!rank && mode !== "other")) {
        logger.error("generateMatchCard called with invalid parameters", {
            hasUser: !!user,
            hasData: !!data,
            hasRank: !!rank
        });

        throw new Error("Invalid parameters for match card generation");
    }

    const startTime = Date.now();

    try {
        const champSize = 60;
        const padding = 15;
        const cols = 10;

        // Validate units array
        const userUnits = Array.isArray(data.units) ? data.units : [];
        const teammateUnits = teammate?.data?.units && Array.isArray(teammate.data.units)
            ? teammate.data.units
            : [];

        const rowsUser = Math.ceil(userUnits.length / cols);
        const rowsTeammate = teammate ? Math.ceil(teammateUnits.length / cols) : 0;

        const width = cols * (champSize + padding) + padding;
        const height = 250 + TRAIT_ROW_HEIGHT + rowsUser * (champSize + padding)
            + (teammate ? 110 + TRAIT_ROW_HEIGHT + rowsTeammate * (champSize + padding) : 0);

        const canvas = createCanvas(width, height);
        const ctx = canvas.getContext("2d");

        // Background
        ctx.fillStyle = "#0e0e0e";
        ctx.fillRect(0, 0, width, height);

        // Result accent: left bar coloured by placement
        if (placement !== null && placement !== undefined) {
            ctx.fillStyle = resultColor(placement, mode, data.win);
            ctx.fillRect(0, 0, 6, height);
        }

        // Header
        let gameMode;
        if (mode === "solo")
            gameMode = "Solo Match";
        else if (mode === "doubleup")
            gameMode = "Double Up Match";
        else
            gameMode = "Classic Match";

        ctx.fillStyle = "white";
        ctx.font = "bold 28px Arial";
        ctx.textAlign = "left";
        ctx.fillText(
            gameMode,
            30,
            40
        );

        // Calcul des coûts
        const userCompCost = calculateCompCost(userUnits);

        // Main player info
        await drawPlayerHeader(
            ctx,
            user,
            rank,
            lpChange,
            placement,
            80,
            mode,
            set,
            userCompCost,
            data
        );

        // Main player traits and comp
        const userTraitsY = mode === "other" ? 140 : 180;
        await drawTraits(ctx, data.traits, padding, userTraitsY, width - padding, set);
        await drawComp(
            ctx,
            userUnits,
            champSize,
            padding,
            cols,
            userTraitsY + TRAIT_ROW_HEIGHT,
            set
        );

        // Teammate (if exists)
        if (teammate) {
            const teammateOffsetY = 250 + TRAIT_ROW_HEIGHT + rowsUser * (champSize + padding);
            const teammateCompCost = calculateCompCost(teammateUnits);

            await drawPlayerHeader(
                ctx,
                teammate,
                teammate.rank,
                teammate.lpChange,
                null,
                teammateOffsetY,
                mode,
                set,
                teammateCompCost,
                teammate.data
            );

            await drawTraits(ctx, teammate.data?.traits, padding, teammateOffsetY + 80, width - padding, set);
            await drawComp(
                ctx,
                teammateUnits,
                champSize,
                padding,
                cols,
                teammateOffsetY + 80 + TRAIT_ROW_HEIGHT,
                set
            );
        }

        const duration = Date.now() - startTime;

        logger.debug(`Generated ${mode} match card in ${duration}ms`, {
            username: user.username,
            placement,
            unitsCount: userUnits.length,
            teammateUnitsCount: teammateUnits.length
        });

        return canvas.toBuffer("image/png");
    } catch (err) {
        logger.error("Failed to generate match card", {
            error: err.message,
            stack: err.stack,
            username: user?.username,
            mode
        });

        throw err;
    }
}

async function drawPlayerHeader(ctx, user, rank, lpChange, placement, offsetY, mode, set, compCost = 0, stats = null) {
    try {
        const x = mode === "other" ? 30 : 140;

        // Validate rank object
        const safeRank = {
            tier: rank?.tier || "UNRANKED",
            division: rank?.division || "",
            lp: rank?.lp || 0
        };

        // Username
        ctx.fillStyle = "white";
        ctx.font = "bold 24px Arial";
        ctx.textAlign = "left";

        const username = user.username || "Unknown Player";
        ctx.fillText(username, x, offsetY);

        // Rank info
        if (mode !== "other") {
            ctx.font = "20px Arial";
            ctx.fillStyle = "#ccc";

            const unranked = safeRank.tier === "UNRANKED";

            ctx.fillText(
                unranked
                    ? "Unranked"
                    : `${safeRank.tier} ${safeRank.division} ${safeRank.lp} LP${lpChange || ""}`,
                140,
                offsetY + 30
            );

            // Rank icon (op.gg has none for unranked: draw a badge instead)
            if (unranked) {
                drawUnrankedBadge(ctx, 75, offsetY + 5, 34);
            } else {
                const tierLower = safeRank.tier.toLowerCase();
                const tierCaps = tierLower.charAt(0).toUpperCase() + tierLower.slice(1);
                const icon = await loadFirstImage([set, FALLBACK_ASSET_SET].map(
                    (s) => `https://c-tft-api.op.gg/img/set/${s}/tft-regalia/TFT_Regalia_${tierCaps}.png`
                ), '#1a1a1a');

                ctx.drawImage(icon, 30, offsetY - 40, 90, 90);
            }
        }

        // --- AFFICHAGE PLACEMENT ET COÛT EN GOLD ---
        const infoY = offsetY + (mode === 'other' ? 30 : 60);

        // 1. Placement (s'il existe)
        let currentX = x;
        if (placement !== null && placement !== undefined) {
            ctx.font = "20px Arial";
            ctx.fillStyle = resultColor(placement, mode, stats?.win);
            const placementText = `Placement: #${placement}`;
            ctx.fillText(placementText, currentX, infoY);

            // On décale le X pour afficher les golds juste à côté s'il y a un placement
            currentX += ctx.measureText(placementText).width + 25;
        }

        // 2. Icône et valeur des Golds (CommunityDragon CDN asset officiel TFT)
        // Chargement immédiat sans appel réseau
        const goldIcon = await loadImageWithCache(GOLD_ICON_SVG, '#FFD700');
        const iconSize = 20;

        // Affichage de l'icône SVG et du texte
        ctx.drawImage(goldIcon, currentX, infoY - 16, iconSize, iconSize);

        ctx.font = "bold 20px Arial";
        ctx.fillStyle = "#FFD700";
        const costText = `${compCost}g`;
        ctx.fillText(costText, currentX + iconSize + 6, infoY);
        currentX += iconSize + 6 + ctx.measureText(costText).width + 25;

        // 3. End-of-game stats: level, round reached, time
        const statParts = [
            stats?.level ? `Lvl ${stats.level}` : null,
            formatStage(stats?.last_round) && `Round ${formatStage(stats.last_round)}`,
            formatDuration(stats?.time_eliminated)
        ].filter(Boolean);
        if (statParts.length) {
            ctx.font = "18px Arial";
            ctx.fillStyle = "#9a9a9a";
            ctx.fillText(statParts.join("  ·  "), currentX, infoY);
        }

    } catch (err) {
        logger.error("Error drawing player header", {
            error: err.message,
            username: user?.username
        });
        // Continue despite error - partial render is better than failure
    }
}

function calculateCompCost(units) {
    if (!Array.isArray(units)) return 0;

    return units.reduce((total, unit) => {
        if (!unit) return total;

        const rarity = (unit.rarity !== undefined && unit.rarity !== null) ? unit.rarity : 0;
        const unitCost = rarity + 1; // Rareté 0 = 1 gold, Rareté 1 = 2 gold, etc.
        const tier = unit.tier || 1;

        let multiplier = 1;
        if (tier === 1) multiplier = 1;
        else if (tier === 2) multiplier = 3;
        else if (tier === 3) multiplier = 9;
        else if (tier === 24) multiplier = 27; // Pour les unités spéciales à 4 étoiles / 24

        return total + (unitCost * multiplier);
    }, 0);
}

async function drawComp(ctx, units, champSize, padding, cols, offsetY, set) {
    if (!Array.isArray(units) || units.length === 0) {
        logger.debug("No units to draw");
        return;
    }

    // Copie et tri du tableau selon la rareté (rarity) du champion
    // Ordre croissant : (a.rarity || 0) - (b.rarity || 0)  [Ex: Rareté 0 -> 5]
    // (Pour un ordre décroissant, inversez : b.rarity - a.rarity)
    const sortedUnits = [...units].sort((a, b) => {
        const rarityA = a?.rarity ?? 0;
        const rarityB = b?.rarity ?? 0;
        return rarityA - rarityB; 
    });

    const drawPromises = sortedUnits.map(async (unit, i) => {
        try {
            if (!unit || !unit.character_id) {
                logger.warn(`Invalid unit at index ${i}`, {unit});
                return;
            }

            const x = padding + (i % cols) * (champSize + padding);
            const y = offsetY + Math.floor(i / cols) * (champSize + padding);

            let champId = unit.character_id.toLowerCase().slice(3);
            if (set === 18) {
                champId = champId
                    .replace(new RegExp(`^18_`), '')
                    .replace(new RegExp(`_[a-zA-Z]+$`), '')
                    .replace(new RegExp(`18$`), '');
                champId = '18_' + champId;
            }
            if (champId === 'tft17_rhaast')
                champId = 'tft17_kayn_slay';
            if (champId === '18_gnarsmall')
                champId = '18_gnar';
            if (champId === '18_crimsonraptor')
                champId = '18_raptor';
            let champUrl = `https://c-tft-api.op.gg/img/set/${set}/tft-champion/tiles/tft${champId}.tft_set${set}.jpg`;
            // Set 19+: op.gg tiles/<name>.jpg, e.g. DA_Nasus19 -> nasus, DA_19_Ahri -> ahri,
            // DA_Seraphine19_Indie -> seraphine, special names in OPGG_CHAMP_NAMES.
            if (set >= 19) {
                const rawId = unit.character_id.toLowerCase().replace(/^tft\d+_/, '');
                const cleaned = rawId
                    .replace(/^da_/, '')
                    .split('_')
                    .find((part) => !/^\d+$/.test(part))
                    ?.replace(/\d+$/, '');
                const baseName = OPGG_CHAMP_NAMES[rawId] ?? OPGG_CHAMP_NAMES[cleaned] ?? cleaned;
                champUrl = `https://c-tft-api.op.gg/img/set/${set}/tft-champion/tiles/${baseName}.jpg`;
            }
            if (champId === 'tft17_pve_elderdragon')
                champUrl = 'https://c-tft-api.op.gg/img/set/17/tft-champion/skills/TFT17_PVE_ElderDragon.png';
            if (champId === 'tft17_diana')
                champUrl = 'https://c-tft-api.op.gg/img/set/17/tft-champion/tiles/tft17_diana_teamplanner_splash.tft_set17.png';

            // Draw champion
            const img = await loadImageWithCache(champUrl, '#2a2a2a');
            ctx.drawImage(img, x, y, champSize, champSize);

            // Cost border
            ctx.strokeStyle = costColor(unit.rarity);
            ctx.lineWidth = 3;
            ctx.strokeRect(x + 1.5, y + 1.5, champSize - 3, champSize - 3);

            // Draw stars
            const tier = Math.min(Math.max(unit.tier || 1, 1), 3);
            ctx.fillStyle = "#FFD700";
            ctx.font = "bold 16px Arial";
            ctx.textAlign = "center";
            ctx.fillText("★".repeat(tier), x + champSize / 2, y + champSize - 5);

            // Draw items
            if (Array.isArray(unit.itemNames)) {
                const itemPromises = unit.itemNames.slice(0, 3).map(async (item, j) => {
                    if (!item) return;

                    try {
                        const itemImg = await loadFirstImage([set, FALLBACK_ASSET_SET].map(
                            (s) => `https://c-tft-api.op.gg/img/set/${s}/tft-item/${item}.png`
                        ), '#444');
                        ctx.drawImage(itemImg, x + j * 20, y + champSize, 20, 20);
                    } catch (itemErr) {
                        logger.debug(`Failed to load item: ${item}`);
                        throw itemErr;
                    }
                });

                await Promise.all(itemPromises);
            }
        } catch (unitErr) {
            logger.warn(`Error drawing unit at index ${i}`, {
                error: unitErr.message,
                characterId: unit?.character_id
            });
            // Continue with next unit
        }
    });

    await Promise.allSettled(drawPromises);
}

// Load a trait icon, or null if op.gg has none (misses are cached too, to avoid refetching)
async function loadTraitIcon(url) {
    const cached = imageCache.get(url);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL) return cached.image;
    let image = null;
    try {
        image = await loadImage(url);
    } catch {
        logger.debug(`Trait icon not found: ${url}`);
    }
    imageCache.set(url, {image, timestamp: Date.now()});
    cleanImageCache();
    return image;
}

// DA_18_Summoner -> Summoner, DA_FloraFatalis18 -> Flora Fatalis, DA_AluneUniqueTrait18 -> Alune
function traitDisplayName(name) {
    return name
        .replace(/^(tft\d+_)?(da_)?(\d+_)?/i, "")
        .replace(/_?(Unique|Superstar)?Trait/i, "")
        .replace(/_?\d+$/, "")
        .replace(/_/g, " ")
        .replace(/([a-z])([A-Z])/g, "$1 $2");
}

// Active traits as coloured pills (icon + unit count), best tier first, on one row
async function drawTraits(ctx, traits, startX, y, maxX, set) {
    if (!Array.isArray(traits)) return;

    const active = traits
        .filter((t) => t && t.tier_current > 0 && t.style > 0)
        .sort((a, b) => (b.style - a.style) || (b.num_units - a.num_units));

    const pillHeight = 28;
    const iconSize = 20;
    let x = startX;

    ctx.font = "bold 15px Arial";
    ctx.textAlign = "left";

    for (const trait of active) {
        const icon = await loadTraitIcon(`https://c-tft-api.op.gg/img/set/${set}/tft-trait/${trait.name}.png`);
        // No icon on op.gg (e.g. set 18): show the trait name instead, DA_18_Summoner -> Summoner
        const label = icon
            ? String(trait.num_units)
            : `${traitDisplayName(trait.name)} ${trait.num_units}`;
        const contentWidth = (icon ? iconSize + 4 : 0) + ctx.measureText(label).width;
        const pillWidth = 6 + contentWidth + 8;
        if (x + pillWidth > maxX) break;

        try {
            roundRect(ctx, x, y, pillWidth, pillHeight, 6);
            ctx.fillStyle = TRAIT_STYLE_COLORS[trait.style] || TRAIT_STYLE_COLORS[1];
            ctx.fill();

            let textX = x + 6;
            if (icon) {
                // Trait icons are white: tint them dark so they read on the coloured pill
                const tinted = createCanvas(iconSize, iconSize);
                const tctx = tinted.getContext("2d");
                tctx.drawImage(icon, 0, 0, iconSize, iconSize);
                tctx.globalCompositeOperation = "source-in";
                tctx.fillStyle = "#151515";
                tctx.fillRect(0, 0, iconSize, iconSize);
                ctx.drawImage(tinted, x + 6, y + (pillHeight - iconSize) / 2);
                textX += iconSize + 4;
            }

            ctx.fillStyle = "#151515";
            ctx.fillText(label, textX, y + 19);
        } catch (err) {
            logger.debug(`Failed to draw trait: ${trait.name}`, {error: err.message});
        }

        x += pillWidth + 6;
    }
}

// Clear cache on demand (useful for testing or memory management)
export function clearImageCache() {
    imageCache.clear();
    logger.info("Image cache cleared");
}

export function getImageCacheStats() {
    return {
        size: imageCache.size,
        maxSize: CACHE_MAX_SIZE,
        ttl: CACHE_TTL
    };
}
