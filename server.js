const express = require("express");
const fs = require("fs");
const path = require("path");
const espn = require("./espn");

const app = express();
const PORT = process.env.PORT || 3000;

let cachedIndexHtml = null;
function getIndexHtml() {
    if (cachedIndexHtml) return cachedIndexHtml;
    const candidates = [
        path.join(__dirname, "public", "index.html"),
        path.join(__dirname, "index.html"),
        path.join(process.cwd(), "public", "index.html"),
        path.join(process.cwd(), "index.html")
    ];
    for (const filePath of candidates) {
        if (fs.existsSync(filePath)) {
            cachedIndexHtml = fs.readFileSync(filePath, "utf8");
            return cachedIndexHtml;
        }
    }
    return null;
}
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const GROQ_MODELS = [
    "openai/gpt-oss-120b",
    "openai/gpt-oss-20b",
    "qwen/qwen3.8-27b"
];

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

app.get(["/", "/index.html"], (req, res) => {
    const html = getIndexHtml();
    if (!html) {
        return res.status(404).send("No se encontró public/index.html en el despliegue.");
    }
    res.type("html").send(html);
});

const TOOLS = [
    {
        type: "function",
        function: {
            name: "get_team_info",
            description: "Roster 2026, récord, posición y líderes de un equipo NBA en tiempo real (ESPN).",
            parameters: {
                type: "object",
                properties: {
                    team_name: { type: "string", description: "Equipo NBA (ej. Lakers, Celtics, OKC)" },
                    season: { type: "string", description: "'2027' (2026-27 actual), '2026' (2025-26), '2025' (2024-25)" }
                },
                required: ["team_name"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "get_player_stats",
            description: "Equipo actual y estadísticas por temporada hasta 2026-27 de un jugador NBA en ESPN.",
            parameters: {
                type: "object",
                properties: {
                    player_name: { type: "string", description: "Nombre del jugador (ej. Stephen Curry)" },
                    season_type: { type: "string", enum: ["regular", "playoffs"] }
                },
                required: ["player_name"]
            }
        }
    },
    {
        type: "function",
        function: {
            name: "get_league_leaders",
            description: "Líderes NBA en puntos, rebotes, asistencias, robos, tapones, triples o FG% en tiempo real (ESPN).",
            parameters: {
                type: "object",
                properties: {
                    stat: { type: "string", enum: ["points", "rebounds", "assists", "steals", "blocks", "three_pointers", "fg_pct"] },
                    season: { type: "string", description: "'2027' (2026-27), '2026' (2025-26), '2025' (2024-25)" },
                    season_type: { type: "string", enum: ["regular", "playoffs"] },
                    limit: { type: "number" }
                }
            }
        }
    },
    {
        type: "function",
        function: {
            name: "get_standings",
            description: "Tabla de posiciones NBA (Este/Oeste) en tiempo real (ESPN).",
            parameters: {
                type: "object",
                properties: {
                    season: { type: "string", description: "'2027' (2026-27), '2026' (2025-26), '2025' (2024-25)" },
                    conference: { type: "string", enum: ["all", "east", "west"] }
                }
            }
        }
    },
    {
        type: "function",
        function: {
            name: "get_scoreboard",
            description: "Partidos y marcadores NBA de hoy o fecha YYYYMMDD en ESPN.",
            parameters: {
                type: "object",
                properties: {
                    date: { type: "string" }
                }
            }
        }
    },
    {
        type: "function",
        function: {
            name: "get_awards_and_news",
            description: "Premios NBA (MVP, Finals MVP, campeón, DPOY, ROY) por temporada y noticias recientes en ESPN.",
            parameters: {
                type: "object",
                properties: {
                    season: { type: "string", description: "'2026' (2025-26), '2025' (2024-25), '2024' (2023-24)" },
                    include_news: { type: "boolean" }
                }
            }
        }
    }
];

const TOOL_HANDLERS = {
    get_team_info: espn.getTeamInfo,
    get_player_stats: espn.getPlayerStats,
    get_league_leaders: espn.getLeagueLeaders,
    get_standings: espn.getStandings,
    get_scoreboard: espn.getScoreboard,
    get_awards_and_news: espn.getAwardsAndNews
};

function buildSystemPrompt() {
    const currentYear = espn.getCurrentNbaSeasonYear();
    const currentLabel = espn.formatSeasonLabel(currentYear);
    const today = new Date().toLocaleDateString("es-ES", {
        year: "numeric",
        month: "long",
        day: "numeric"
    });

    return `Eres BasketIA, consultor de básquetbol (amigable, claro y motivador, como entrenador). Hoy es ${today} (temporada NBA actual: ${currentLabel}). Responde siempre en español.

Reglas:
- Para jugadores, equipos, rosters 2026, estadísticas, líderes, posiciones en tabla, marcadores, premios o noticias NBA, llama SIEMPRE a las herramientas de ESPN en tiempo real; nunca uses datos viejos de 2023/2024 de memoria ni inventes cifras, premios o estado de debut de un jugador.
- Aclara siempre la temporada de los datos (ej. 2025-26 o 2026-27).
- Para teoría, reglas, fundamentos o las 5 posiciones (Base PG, Escolta SG, Alero SF, Ala-pívot PF, Pívot C), responde directo sin herramientas.
- Escribe en texto claro y ordenado con viñetas simples (sin tablas Markdown con "|" ni encabezados "#").
- Lema: Pregunta, aprende y lleva tu juego al siguiente nivel.`;
}

async function callGroq(messages, preferredModelIndex = 0) {
    const apiKey = process.env.GROQ_API_KEY;
    let lastError = null;

    for (let i = preferredModelIndex; i < GROQ_MODELS.length; i++) {
        const model = GROQ_MODELS[i];
        const response = await fetch(GROQ_URL, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${apiKey}`
            },
            body: JSON.stringify({
                model,
                messages,
                tools: TOOLS,
                tool_choice: "auto",
                max_completion_tokens: 1100
            })
        });

        const data = await response.json();

        if (response.status === 429) {
            lastError = new Error(data.error?.message || "Límite de Groq alcanzado.");
            lastError.status = 429;
            continue;
        }

        if (!response.ok) {
            const err = new Error(data.error?.message || "Groq no pudo responder.");
            err.status = response.status;
            throw err;
        }

        return { data, modelIndex: i };
    }

    throw lastError || new Error("Groq alcanzó el límite temporal en todos los modelos.");
}

async function executeToolCall(toolCall) {
    const name = toolCall.function?.name;
    const handler = TOOL_HANDLERS[name];
    if (!handler) {
        return JSON.stringify({ error: `Herramienta desconocida: ${name}` });
    }

    try {
        const args = toolCall.function?.arguments ? JSON.parse(toolCall.function.arguments) : {};
        const result = await handler(args);
        return JSON.stringify(result);
    } catch (error) {
        console.error(`Error ejecutando ${name}:`, error);
        return JSON.stringify({ error: `Error consultando ESPN (${name}): ${error.message}` });
    }
}

app.get("/api/health", (req, res) => {
    res.json({
        ok: true,
        source: "ESPN Live API",
        currentSeason: espn.formatSeasonLabel(espn.getCurrentNbaSeasonYear())
    });
});

app.post("/api/chat", async (req, res) => {
    try {
        const { message } = req.body;

        if (!message || !message.trim()) {
            return res.status(400).json({ error: "Escribe una pregunta." });
        }

        if (!process.env.GROQ_API_KEY) {
            return res.status(500).json({ error: "Falta configurar la clave de Groq en el servidor." });
        }

        const messages = [
            { role: "system", content: buildSystemPrompt() },
            { role: "user", content: message.trim() }
        ];

        let modelIndex = 0;

        for (let round = 0; round < 4; round++) {
            const { data, modelIndex: usedIndex } = await callGroq(messages, modelIndex);
            modelIndex = usedIndex;
            const assistantMsg = data.choices?.[0]?.message;

            if (!assistantMsg) {
                throw new Error("Respuesta vacía del modelo.");
            }

            if (assistantMsg.tool_calls && assistantMsg.tool_calls.length > 0) {
                messages.push({
                    role: "assistant",
                    content: assistantMsg.content || "",
                    tool_calls: assistantMsg.tool_calls
                });

                const toolResults = await Promise.all(
                    assistantMsg.tool_calls.map(async tc => ({
                        role: "tool",
                        tool_call_id: tc.id,
                        content: await executeToolCall(tc)
                    }))
                );

                messages.push(...toolResults);
                continue;
            }

            return res.json({
                answer: assistantMsg.content || "No recibí una respuesta."
            });
        }

        return res.json({
            answer: "Consulté varios datos de ESPN, pero la pregunta fue muy extensa. Intenta hacer una consulta más específica."
        });
    } catch (error) {
        console.error(error);
        const status = error.status || 500;
        res.status(status).json({
            error: status === 429
                ? "Demasiadas consultas seguidas en Groq. Espera unos segundos e intenta de nuevo."
                : (error.message || "No pude conectar con el servidor. Revisa la conexión.")
        });
    }
});

if (require.main === module) {
    app.listen(PORT, () => {
        console.log(`BasketIA funcionando en http://localhost:${PORT} (ESPN en tiempo real hasta ${espn.formatSeasonLabel(espn.getCurrentNbaSeasonYear())})`);
    });
}

module.exports = app;
