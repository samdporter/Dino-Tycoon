import { createLobby, LobbyError } from "../_shared/lobby.mjs";

function key(name: string, legacy: string) {
  const value = Deno.env.get(name);
  return (value ? JSON.parse(value).default : undefined) || Deno.env.get(legacy);
}
const lobby = createLobby({
  url: Deno.env.get("SUPABASE_URL"),
  publishableKey: key("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY"),
  secretKey: key("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY"),
});

async function body(req: Request) {
  if (!/^application\/json(?:;|$)/i.test(req.headers.get("content-type") || "")) {
    throw new LobbyError(415, "JSON required");
  }
  const reader = req.body?.getReader();
  if (!reader) throw new LobbyError(400, "JSON object required");
  const decoder = new TextDecoder();
  let text = "", size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 8192) {
      await reader.cancel();
      throw new LobbyError(413, "Request too large");
    }
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new LobbyError(400, "Invalid JSON object");
  }
}

// Gateway JWT checking is disabled for signing-key compatibility.
// Every world operation verifies the user's access token via Auth in createLobby.
Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  const allowed = new Set(["https://samdporter.github.io", "http://localhost:8000", "http://127.0.0.1:8000"]);
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Vary": "Origin",
  });
  const send = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers });
  if (origin) {
    if (!allowed.has(origin)) return send(403, { error: "Origin not allowed" });
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "authorization, apikey, content-type, x-client-info");
  }
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  const route = new URL(req.url).pathname.replace(/^.*\/dino-lobby(?=\/|$)/, "");
  if (req.method === "GET" && route === "/health") return send(200, { ok: true });
  if (!((req.method === "GET" && route === "/worlds") ||
    (req.method === "POST" && ["/worlds", "/worlds/join"].includes(route)))) {
    return send(404, { error: "Not found" });
  }
  try {
    const token = /^Bearer ([^\s]+)$/i.exec(req.headers.get("authorization") || "")?.[1];
    if (!token) throw new LobbyError(401, "Sign in first");
    if (req.method === "GET") return send(200, await lobby.list(token));
    const input = await body(req);
    if (route === "/worlds") return send(201, await lobby.create(token, input));
    return send(200, await lobby.join(token, input));
  } catch (error) {
    if (error instanceof LobbyError) return send(error.status, { error: error.message });
    return send(500, { error: "Unexpected server error" });
  }
});
