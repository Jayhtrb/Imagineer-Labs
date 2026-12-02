/** Unauthenticated liveness probe for load balancers and uptime checks. */
export async function GET() {
  return Response.json({ ok: true, time: new Date().toISOString() });
}
