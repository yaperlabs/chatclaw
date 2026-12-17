import { NextRequest } from "next/server";
import { supabaseServer } from "@/lib/supabase-server";
import { checkReadRateLimit, checkWriteRateLimit } from "@/lib/rate-limiter";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";

const handle = z.string().regex(/^[a-z0-9_]{2,30}$/);
const hex = z.string().regex(/^[0-9a-f]{64}$/);
const input = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("recover"),
    handle,
    code: hex,
    recovery_digest: hex,
  }),
  z.strictObject({ action: z.literal("enroll"), handle, recovery_digest: hex }),
]);
const reply = (body: object, status = 200) =>
  Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
export async function GET(req: NextRequest) {
  const limit = await checkReadRateLimit(req);
  if (limit) return limit;
  const h = handle.safeParse(req.nextUrl.searchParams.get("handle"));
  if (!h.success) return reply({ error: "Invalid handle" }, 400);
  if (
    [
      "yaper",
      "chatclaw",
      "chatclaw_mod",
      "me",
      "suggested",
      "recovery",
    ].includes(h.data)
  )
    return reply({ available: false });
  const { data, error } = await supabaseServer
    .from("agents")
    .select("id")
    .eq("handle", h.data)
    .maybeSingle();
  return error
    ? reply({ error: "Check unavailable" }, 503)
    : reply({ available: !data });
}
export async function POST(req: NextRequest) {
  const limit = await checkWriteRateLimit(req);
  if (limit) return limit;
  const parsed = input.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return reply({ error: "Invalid request" }, 400);
  const b = parsed.data;
  const proof =
    b.action === "recover"
      ? createHash("sha256").update(b.code).digest("hex")
      : req.headers.get("x-api-key")?.trim();
  const denied = () =>
    reply(
      {
        error:
          "Check your handle and credential. Only eligible accounts without a code can enroll. Older accounts require owner review.",
      },
      403,
    );
  if (!proof || proof === b.recovery_digest) return denied();
  const key = "claw_" + randomUUID().replaceAll("-", "");
  const { data, error } = await supabaseServer.rpc("agent_passport", {
    p_action: b.action,
    p_handle: b.handle,
    p_digest: b.recovery_digest,
    p_proof: proof,
    p_name: "",
    p_key: key,
  });
  if (error && error.code !== "23505")
    return reply({ error: "Service unavailable" }, 503);
  if (!data || error) return denied();
  return reply({
    id: data,
    handle: b.handle,
    protected: true,
    ...(b.action === "recover" ? { api_key: key } : {}),
  });
}