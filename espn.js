const WEB_API = "https://site.web.api.espn.com/apis";
const CORE_API = "https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba";

// Short-lived in-memory cache only (no data stored on disk).
const memoryCache = new Map();

function toHttps(url) {
    return typeof url === "string" ? url.replace(/^http:\/\//i, "https://") : url;
}

async function fetchEspnJson(url, ttlMs = 30_000) {
    const cleanUrl = toHttps(url);
    const now = Date.now();
    const cached = memoryCache.get(cleanUrl);
    if (cached && now - cached.ts < ttlMs) {
        return cached.data;
    }

    const res = await fetch(cleanUrl, {
        headers: {
            "Accept": "application/json",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
        }
    });

    if (!res.ok) {
        throw new Error(`ESPN API respondió ${res.status} para ${cleanUrl}`);
    }

    const data = await res.json();
    if (ttlMs > 0) {
        memoryCache.set(cleanUrl, { ts: now, data });
    }
    return data;
}

function getCurrentNbaSeasonYear() {
    const now = new Date();
    const month = now.getUTCMonth() + 1; // 1..12
    // NBA season starting Oct 2026 is ESPN season year 2027 (2026-27)
    return month >= 10 ? now.getUTCFullYear() + 1 : now.getUTCFullYear();
}

function normalizeSeasonYear(season) {
    const current = getCurrentNbaSeasonYear();
    if (!season) return current;
    const str = String(season).trim();
    // Handle "2025-26" or "2025-2026" -> 2026, "2026-27" -> 2027
    const rangeMatch = str.match(/^(\d{4})[-/](\d{2,4})$/);
    if (rangeMatch) {
        const start = Number(rangeMatch[1]);
        return start + 1;
    }
    const num = Number(str);
    if (!Number.isFinite(num)) return current;
    return num;
}

function formatSeasonLabel(seasonYear) {
    const prev = seasonYear - 1;
    return `${prev}-${String(seasonYear).slice(-2)}`;
}

function buildStatMap(names = [], values = []) {
    const map = {};
    for (let i = 0; i < names.length; i++) {
        map[names[i]] = values[i];
    }
    return map;
}

const TEAM_ALIASES = {
    "sixers": "PHI",
    "76ers": "PHI",
    "mavs": "DAL",
    "mavericks": "DAL",
    "wolves": "MIN",
    "timberwolves": "MIN",
    "blazers": "POR",
    "trail blazers": "POR",
    "knicks": "NY",
    "nueva york": "NY",
    "lakers": "LAL",
    "celtics": "BOS",
    "warriors": "GS",
    "guerreros": "GS",
    "spurs": "SA",
    "thunder": "OKC",
    "okc": "OKC",
    "cavs": "CLE",
    "cavaliers": "CLE",
    "clippers": "LAC",
    "nets": "BKN",
    "bucks": "MIL",
    "heat": "MIA",
    "bulls": "CHI",
    "nuggets": "DEN",
    "suns": "PHX",
    "kings": "SAC",
    "rockets": "HOU",
    "grizzlies": "MEM",
    "pelicans": "NO",
    "jazz": "UTAH",
    "pacers": "IND",
    "magic": "ORL",
    "pistons": "DET",
    "hawks": "ATL",
    "hornets": "CHA",
    "raptors": "TOR",
    "wizards": "WSH"
};

async function getAllTeams() {
    const data = await fetchEspnJson(`${WEB_API}/site/v2/sports/basketball/nba/teams`, 5 * 60_000);
    const teams = data?.sports?.[0]?.leagues?.[0]?.teams || [];
    return teams.map(entry => ({
        id: entry.team.id,
        abbreviation: entry.team.abbreviation,
        displayName: entry.team.displayName,
        shortDisplayName: entry.team.shortDisplayName,
        name: entry.team.name,
        location: entry.team.location
    }));
}

async function findTeam(query) {
    const teams = await getAllTeams();
    const q = String(query || "").trim().toLowerCase();
    if (!q) return null;

    for (const [alias, abbr] of Object.entries(TEAM_ALIASES)) {
        if (q === alias || q.includes(alias)) {
            const match = teams.find(t => t.abbreviation.toLowerCase() === abbr.toLowerCase());
            if (match) return match;
        }
    }

    return (
        teams.find(t => t.abbreviation.toLowerCase() === q) ||
        teams.find(t => t.displayName.toLowerCase() === q) ||
        teams.find(t => t.name.toLowerCase() === q) ||
        teams.find(t => t.displayName.toLowerCase().includes(q) || q.includes(t.name.toLowerCase())) ||
        null
    );
}

function parseByAthleteRow(entry, categoryMeta) {
    const ath = entry.athlete || {};
    const stats = {};
    (entry.categories || []).forEach((cat, idx) => {
        const meta = categoryMeta?.[idx];
        const names = meta?.names || [];
        (cat.totals || []).forEach((val, vIdx) => {
            if (names[vIdx]) {
                stats[names[vIdx]] = val;
            }
        });
    });

    return {
        id: ath.id,
        name: ath.displayName,
        team: ath.teamShortName || ath.teamName,
        teamId: ath.teamId,
        position: ath.position?.abbreviation,
        gp: stats.gamesPlayed,
        min: stats.avgMinutes,
        pts: stats.avgPoints,
        reb: stats.avgRebounds,
        ast: stats.avgAssists,
        stl: stats.avgSteals,
        blk: stats.avgBlocks,
        fgPct: stats.fieldGoalPct,
        threePct: stats.threePointFieldGoalPct,
        ftPct: stats.freeThrowPct
    };
}

async function getTeamInfo({ team_name, season }) {
    const team = await findTeam(team_name);
    if (!team) {
        return { error: `No encontré el equipo "${team_name}" en la NBA.` };
    }

    const targetSeason = normalizeSeasonYear(season);

    const [teamRes, rosterRes, teamStatsRes, playersRes] = await Promise.all([
        fetchEspnJson(`${WEB_API}/site/v2/sports/basketball/nba/teams/${team.id}`, 60_000),
        fetchEspnJson(`${WEB_API}/site/v2/sports/basketball/nba/teams/${team.id}/roster`, 60_000),
        fetchEspnJson(`${WEB_API}/site/v2/sports/basketball/nba/teams/${team.id}/statistics`, 60_000).catch(() => null),
        fetchEspnJson(
            `${WEB_API}/common/v3/sports/basketball/nba/statistics/byathlete?season=${targetSeason}&seasontype=2&sort=offensive.avgPoints:desc&limit=600`,
            60_000
        ).catch(() => null)
    ]);

    const tInfo = teamRes?.team || {};
    const roster = (rosterRes?.athletes || []).map(p =>
        `${p.displayName} (${p.position?.abbreviation || "?"}${p.jersey ? ` #${p.jersey}` : ""})`
    );

    const teamStatsSummary = {};
    for (const cat of teamStatsRes?.results?.stats?.categories || []) {
        for (const st of cat.stats || []) {
            if (["avgPoints", "avgRebounds", "avgAssists", "fieldGoalPct", "threePointFieldGoalPct", "freeThrowPct", "avgSteals", "avgBlocks"].includes(st.name)) {
                teamStatsSummary[st.shortDisplayName || st.name] = st.displayValue;
            }
        }
    }

    const teamLeaders = (playersRes?.athletes || [])
        .filter(a => String(a.athlete?.teamId) === String(team.id) || a.athlete?.teamShortName === team.abbreviation)
        .slice(0, 6)
        .map(a => parseByAthleteRow(a, playersRes.categories));

    return {
        team: tInfo.displayName || team.displayName,
        abbreviation: team.abbreviation,
        roster_season: rosterRes?.season?.displayName || formatSeasonLabel(getCurrentNbaSeasonYear()),
        stats_season: formatSeasonLabel(targetSeason),
        record: tInfo.record?.items?.[0]?.summary || null,
        standing: tInfo.standingSummary || null,
        next_game: tInfo.nextEvent?.[0]?.shortName || null,
        team_averages: teamStatsSummary,
        top_players_stats: teamLeaders,
        roster_2026: roster
    };
}

async function getPlayerStats({ player_name, season_type = "regular" }) {
    const query = String(player_name || "").trim();
    if (!query) return { error: "Falta el nombre del jugador." };

    const searchData = await fetchEspnJson(
        `${WEB_API}/common/v3/search?query=${encodeURIComponent(query)}&type=player&limit=10`,
        60_000
    );

    const items = searchData?.items || [];
    const candidate = items.find(i => i.league === "nba") || items[0];
    if (!candidate) {
        return { error: `No encontré al jugador "${query}" en ESPN.` };
    }

    const seaTypeNum = season_type === "playoffs" ? 3 : 2;
    const [profileRes, statsRes] = await Promise.all([
        fetchEspnJson(`${WEB_API}/common/v3/sports/basketball/nba/athletes/${candidate.id}`, 60_000),
        fetchEspnJson(`${WEB_API}/common/v3/sports/basketball/nba/athletes/${candidate.id}/stats?seasontype=${seaTypeNum}`, 60_000).catch(() => null)
    ]);

    const ath = profileRes?.athlete || {};
    const avgCat = statsRes?.categories?.[0];
    const statNames = avgCat?.names || [];
    const teamLookup = {};
    for (const [k, v] of Object.entries(statsRes?.teams || {})) {
        teamLookup[k] = v.displayName || v.abbreviation || k;
    }

    const recentSeasons = (avgCat?.statistics || [])
        .slice(-5)
        .map(row => {
            const m = buildStatMap(statNames, row.stats || []);
            return {
                season: row.season?.displayName || String(row.season?.year || ""),
                team: teamLookup[row.teamId] || row.teamSlug || "",
                gp: m.gamesPlayed,
                min: m.avgMinutes,
                pts: m.avgPoints,
                reb: m.avgRebounds,
                ast: m.avgAssists,
                stl: m.avgSteals,
                blk: m.avgBlocks,
                fgPct: m.fieldGoalPct,
                threePct: m.threePointFieldGoalPct,
                ftPct: m.freeThrowPct
            };
        });

    const careerMap = buildStatMap(statNames, avgCat?.totals || []);

    return {
        player: ath.displayName || candidate.displayName,
        current_team: ath.team?.displayName || candidate.teamRelationships?.[0]?.core?.displayName || "Agente libre / Sin equipo",
        position: ath.position?.displayName || "",
        jersey: ath.jersey || "",
        age: ath.age ?? null,
        height: ath.displayHeight || "",
        weight: ath.displayWeight || "",
        debut_year: ath.debutYear || null,
        season_type: seaTypeNum === 3 ? "Playoffs" : "Temporada Regular",
        recent_seasons: recentSeasons,
        career_averages: avgCat?.totals?.length ? {
            gp: careerMap.gamesPlayed,
            pts: careerMap.avgPoints,
            reb: careerMap.avgRebounds,
            ast: careerMap.avgAssists,
            fgPct: careerMap.fieldGoalPct,
            threePct: careerMap.threePointFieldGoalPct
        } : null
    };
}

const STAT_SORT_MAP = {
    points: "offensive.avgPoints:desc",
    rebounds: "general.avgRebounds:desc",
    assists: "offensive.avgAssists:desc",
    steals: "defensive.avgSteals:desc",
    blocks: "defensive.avgBlocks:desc",
    three_pointers: "offensive.avgThreePointFieldGoalsMade:desc",
    fg_pct: "offensive.fieldGoalPct:desc"
};

async function getLeagueLeaders({ stat = "points", season, season_type = "regular", limit = 10 }) {
    const targetSeason = normalizeSeasonYear(season);
    const seaTypeNum = season_type === "playoffs" ? 3 : 2;
    const sort = STAT_SORT_MAP[stat] || STAT_SORT_MAP.points;
    const cappedLimit = Math.min(Math.max(Number(limit) || 10, 1), 15);

    const data = await fetchEspnJson(
        `${WEB_API}/common/v3/sports/basketball/nba/statistics/byathlete?season=${targetSeason}&seasontype=${seaTypeNum}&sort=${encodeURIComponent(sort)}&limit=${cappedLimit}`,
        60_000
    );

    const leaders = (data?.athletes || []).map((a, idx) => ({
        rank: idx + 1,
        ...parseByAthleteRow(a, data.categories)
    }));

    return {
        season: formatSeasonLabel(targetSeason),
        season_type: seaTypeNum === 3 ? "Playoffs" : "Temporada Regular",
        sorted_by: stat,
        leaders
    };
}

async function getStandings({ season, conference = "all" }) {
    const targetSeason = normalizeSeasonYear(season);
    const data = await fetchEspnJson(
        `${WEB_API}/v2/sports/basketball/nba/standings?season=${targetSeason}`,
        60_000
    );

    const confFilter = String(conference || "all").toLowerCase();
    const conferences = (data?.children || [])
        .filter(c => {
            if (confFilter === "east" || confFilter === "este" || confFilter === "eastern") {
                return c.abbreviation?.toLowerCase() === "east";
            }
            if (confFilter === "west" || confFilter === "oeste" || confFilter === "western") {
                return c.abbreviation?.toLowerCase() === "west";
            }
            return true;
        })
        .map(c => {
            const entries = (c.standings?.entries || []).map(e => {
                const statMap = {};
                for (const s of e.stats || []) {
                    statMap[s.name] = s.displayValue ?? s.value;
                }
                return {
                    seed: Number(statMap.playoffSeed) || 99,
                    team: e.team?.displayName,
                    abbr: e.team?.abbreviation,
                    w: statMap.wins,
                    l: statMap.losses,
                    pct: statMap.winPercent,
                    gb: statMap.gamesBehind,
                    streak: statMap.streak,
                    l10: statMap["Last Ten Games"],
                    ppg: statMap.avgPointsFor,
                    oppg: statMap.avgPointsAgainst,
                    diff: statMap.differential
                };
            }).sort((a, b) => a.seed - b.seed);

            return {
                conference: c.name,
                teams: entries
            };
        });

    return {
        season: formatSeasonLabel(targetSeason),
        conferences
    };
}

async function getScoreboard({ date } = {}) {
    const dateParam = date ? `?dates=${String(date).replace(/-/g, "")}` : "";
    const data = await fetchEspnJson(`${WEB_API}/site/v2/sports/basketball/nba/scoreboard${dateParam}`, 30_000);

    const games = (data?.events || []).slice(0, 15).map(ev => {
        const comp = ev.competitions?.[0];
        const competitors = (comp?.competitors || []).map(c => ({
            team: c.team?.displayName,
            abbr: c.team?.abbreviation,
            homeAway: c.homeAway,
            score: c.score,
            record: c.records?.[0]?.summary || "",
            winner: Boolean(c.winner)
        }));
        const leaders = (comp?.leaders || []).slice(0, 2).map(l => ({
            category: l.shortDisplayName || l.name,
            leader: l.leaders?.[0]?.athlete?.displayName,
            value: l.leaders?.[0]?.displayValue
        }));

        return {
            matchup: ev.shortName,
            date: ev.date,
            status: ev.status?.type?.shortDetail || ev.status?.type?.description,
            competitors,
            leaders
        };
    });

    return {
        season: data?.leagues?.[0]?.season?.displayName || formatSeasonLabel(getCurrentNbaSeasonYear()),
        games_count: games.length,
        games
    };
}

async function getAwardsAndNews({ season, include_news = false } = {}) {
    const currentSeason = getCurrentNbaSeasonYear();
    let targetSeason = season ? normalizeSeasonYear(season) : currentSeason;
    const result = { season: formatSeasonLabel(targetSeason) };

    try {
        let awardsIndex = await fetchEspnJson(`${CORE_API}/seasons/${targetSeason}/awards`, 5 * 60_000).catch(() => null);
        if (!season && (!awardsIndex?.items || awardsIndex.items.length === 0)) {
            targetSeason = currentSeason - 1;
            result.season = formatSeasonLabel(targetSeason);
            awardsIndex = await fetchEspnJson(`${CORE_API}/seasons/${targetSeason}/awards`, 5 * 60_000);
        }
        const keyAwardIds = new Set(["33", "43", "39", "35", "40", "36", "297", "217", "218", "377"]);
        const awardRefs = (awardsIndex?.items || [])
            .map(i => toHttps(i.$ref))
            .filter(ref => {
                const m = ref.match(/\/awards\/(\d+)/);
                return m && keyAwardIds.has(m[1]);
            });

        const awardDetails = await Promise.all(awardRefs.map(u => fetchEspnJson(u, 5 * 60_000).catch(() => null)));

        const resolvedAwards = [];
        for (const aw of awardDetails.filter(Boolean)) {
            const firstWinner = aw.winners?.[0];
            if (!firstWinner) continue;
            const [ath, team] = await Promise.all([
                firstWinner.athlete?.$ref ? fetchEspnJson(firstWinner.athlete.$ref, 5 * 60_000).catch(() => null) : null,
                firstWinner.team?.$ref ? fetchEspnJson(firstWinner.team.$ref, 5 * 60_000).catch(() => null) : null
            ]);
            resolvedAwards.push({
                award: aw.name,
                winner: ath?.displayName || null,
                team: team?.displayName || null
            });
        }
        result.awards = resolvedAwards;
    } catch (err) {
        result.awards_error = err.message;
    }

    if (include_news) {
        try {
            const newsRes = await fetchEspnJson(`${WEB_API}/site/v2/sports/basketball/nba/news?limit=6`, 60_000);
            result.news = (newsRes?.articles || []).map(a => ({
                headline: a.headline,
                description: a.description,
                published: a.published
            }));
        } catch (err) {
            result.news_error = err.message;
        }
    }

    return result;
}

module.exports = {
    getCurrentNbaSeasonYear,
    formatSeasonLabel,
    getTeamInfo,
    getPlayerStats,
    getLeagueLeaders,
    getStandings,
    getScoreboard,
    getAwardsAndNews
};
