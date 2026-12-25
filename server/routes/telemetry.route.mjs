// Settings → OpenTelemetry (ADR-0354).
//   GET  /api/telemetry        where telemetry goes and how sending is going
//   PUT  /api/telemetry        { enabled, endpoint, headers: [{ name, value? }], includeContent }
//   POST /api/telemetry/test   the same body: one test record per signal, nothing saved
// Writes are the owner's: the MCP allowlist in owner-gate.mjs doesn't have them.
export const name = "telemetry";

export async function handle(req, res, url, ctx) {
  const test = url.pathname === "/api/telemetry/test";
  if (url.pathname !== "/api/telemetry" && !test) return false;
  try {
    let data;
    if (!test && req.method === "GET") data = ctx.telemetrySettings.view();
    else if (!test && req.method === "PUT") data = await ctx.telemetrySettings.save(await ctx.readBody(req));
    else if (test && req.method === "POST") data = await ctx.telemetrySettings.test(await ctx.readBody(req));
    else return false;
    ctx.json(res, 200, { success: true, data });
  } catch (error) {
    ctx.json(res, error.status || 500, { success: false, error: error.message });
  }
  return true;
}
