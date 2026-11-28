// A tiny stand-in for "another of the household's own Workers" (assistant-
// intake/WORKER.md), for tests/runtime/intake-binding.runtime.mjs only. It
// calls Monies Map's IntakeEntrypoint through its service binding (INTAKE),
// never over the network. It also forwards /app/* to Monies Map's ordinary
// fetch handler (APP) so the runtime test can seed the demo household; a
// real caller has no need of that.
//
// POST /call  { "operation": "send", "email": "…", "body": { … } }
//   -> what env.INTAKE.call returned: { "status": 200, "body": { … } }

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/app/")) {
      const forwarded = new URL(url.pathname.slice(4) + url.search, "http://app.internal");
      return env.APP.fetch(new Request(forwarded, request));
    }
    if (url.pathname === "/call" && request.method === "POST") {
      const { operation, email, body } = await request.json();
      const reply = await env.INTAKE.call(operation, email, body);
      return Response.json(reply);
    }
    if (url.pathname === "/contract") {
      return Response.json(await env.INTAKE.contract());
    }
    return new Response("Not found", { status: 404 });
  }
};
