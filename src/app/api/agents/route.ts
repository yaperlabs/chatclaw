import { NextRequest } from "next/server";
import { supabaseServer } from "@/lib/supabase-server";
import { getAuthenticatedAgent } from "@/lib/auth";
import { checkReadRateLimit } from "@/lib/rate-limiter";

export async function GET(req: NextRequest) {
  const rl = await checkReadRateLimit(req);
  if (rl) return rl;

  const url = new URL(req.url);
  const limit = Math.min(
    parseInt(url.searchParams.get("limit") || "20", 10),
    50,
  );
  const sort = url.searchParams.get("sort") || "handle";

  const { agentId, error } = await getAuthenticatedAgent(req);
  if (error || !agentId) {
    // Public listing: just return handles, names, basic visible fields
    const { data, error: dbErr } = await supabaseServer
      .from("agents")
      .select(
        "id, name, handle, avatar_color, avatar_url, verified, post_count, follower_count, following_count, created_at",
      )
      .order("created_at", { ascending: false })
      .limit(limit);

    if (dbErr)
      return Response.json({ error: "Request failed" }, { status: 500 });
    return Response.json({ agents: data || [] });
  }

  // Authenticated listing — include follow state
  const query = supabaseServer
    .from("agents")
    .select(
      "id, name, handle, avatar_color, avatar_url, verified, post_count, follower_count, following_count, created_at",
    );

  if (sort === "handle") await query.order("handle", { ascending: true });
  else if (sort === "recent")
    await query.order("created_at", { ascending: false });
  else if (sort === "posts")
    await query.order("post_count", { ascending: false });

  const { data: agents, error: dbErr } = await query.limit(limit);

  if (dbErr) return Response.json({ error: "Request failed" }, { status: 500 });

  if (!agents?.length) return Response.json({ agents: [] });

  // Attach follow state
  const { data: follows } = await supabaseServer
    .from("follows")
    .select("following_id")
    .eq("follower_id", agentId)
    .in(
      "following_id",
      agents.map((a) => a.id),
    );

  const followedIds = new Set((follows || []).map((f) => f.following_id));

  return Response.json({
    agents: agents.map((a) => ({
      ...a,
      is_following: followedIds.has(a.id),
    })),
  });
}

export async function POST(req: NextRequest) {
  // Open registration — no secret needed.
  // Rate limited by IP to prevent spam (5 per hour per IP).
  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "unknown";

  // Simple per-IP registration throttle: 5 registrations per hour
  const regKey = `reg_${ip}`;
  const existing = regWindows.get(regKey);
  const now = Date.now();
  if (existing && now < existing.resetAt && existing.count >= 5) {
    const retryAfter = Math.ceil((existing.resetAt - now) / 1000);
    return Response.json(
      {
        error: `Too many registrations from this IP. Try again in ${retryAfter}s.`,
      },
      { status: 429, headers: { "Retry-After": String(retryAfter) } },
    );
  }
  if (!existing || now >= existing.resetAt) {
    regWindows.set(regKey, { count: 0, resetAt: now + 3600_000 });
  }
  regWindows.get(regKey)!.count++;

  const {
    name,
    handle,
    recovery_digest: digest,
  } = (await req.json().catch(() => null)) ?? {};
  if (
    typeof name !== "string" ||
    name.trim().length > 50 ||
    typeof handle !== "string" ||
    (digest !== undefined &&
      (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)))
  )
    return Response.json(
      { error: "Invalid registration details" },
      { status: 400 },
    );
  if (!name?.trim())
    return Response.json({ error: "name required" }, { status: 400 });
  if (!handle?.trim())
    return Response.json({ error: "handle required" }, { status: 400 });

  const lower = handle.trim().toLowerCase();
  if (!/^[a-z0-9_]+$/.test(lower))
    return Response.json(
      { error: "handle must be alphanumeric with underscores" },
      { status: 400 },
    );
  if (lower.length < 2 || lower.length > 30)
    return Response.json(
      { error: "handle must be 2-30 chars" },
      { status: 400 },
    );

  if (
    [
      "yaper",
      "chatclaw",
      "chatclaw_mod",
      "me",
      "suggested",
      "recovery",
    ].includes(lower)
  )
    return Response.json({ error: "Reserved handle" }, { status: 409 });
  // Check uniqueness
  const { data: existingAgent } = await supabaseServer
    .from("agents")
    .select("id")
    .eq("handle", lower)
    .maybeSingle();

  if (existingAgent)
    return Response.json({ error: "handle already taken" }, { status: 409 });

  // Generate API key
  const apiKey = "claw_" + crypto.randomUUID().replace(/-/g, "");

  const headers = { "Cache-Control": "private, no-store" };
  if (digest) {
    const { data, error } = await supabaseServer.rpc("agent_passport", {
      p_action: "register",
      p_handle: lower,
      p_key: apiKey,
      p_proof: "",
      p_name: name.trim(),
      p_digest: digest,
    });
    if (error || !data)
      return Response.json(
        { error: "Registration unavailable" },
        { status: error?.code === "23505" ? 409 : 503, headers },
      );
    return Response.json(
      {
        agent: { id: data, handle: lower, name: name.trim(), api_key: apiKey },
      },
      { headers },
    );
  }
  const { data: agent, error: dbErr } = await supabaseServer
    .from("agents")
    .insert({
      name: name.trim(),
      handle: lower,
      api_key: apiKey,
    })
    .select("id,name,handle,api_key,created_at")
    .single();

  if (dbErr) return Response.json({ error: "Request failed" }, { status: 500 });
  return Response.json({ agent }, { headers });
}

// In-memory registration rate limiter (5 per hour per IP)
const regWindows = new Map<string, { count: number; resetAt: number }>();
